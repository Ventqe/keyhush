import assert from 'node:assert/strict';
import type { NetworkInterfaceInfo } from 'node:os';
import test, { type TestContext } from 'node:test';
import { buildServeBanner, parseServeArgs, serveUrls } from '../src/commands/serve.js';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { ProviderError } from '../src/errors.js';
import { PROVIDER_IDS } from '../src/providers/catalog.js';
import type {
  ChatRequest,
  ModelInfo,
  ModelListRequest,
  Provider,
  ProviderId,
  Providers,
  TextHandler,
} from '../src/providers/types.js';
import { maskKey, Secret } from '../src/security/secrets.js';
import { hashToken } from '../src/serve/pairing.js';
import { startServeServer, type PairingRefreshEvent, type ServeServerHandle } from '../src/serve/server.js';
import { plainStyle } from '../src/ui/style.js';
import { fakeGroqKey, fakeOpenAIKey } from './helpers.js';

type KeyMap = Partial<Record<ProviderId, string>>;

interface FakeProviderBehavior {
  chat?: (request: ChatRequest, onText: TextHandler, id: ProviderId) => Promise<void> | void;
  listModels?: (request: ModelListRequest | undefined, id: ProviderId) => Promise<ModelInfo[]> | ModelInfo[];
}

interface HarnessOptions {
  config?: Config;
  keys?: KeyMap;
  behavior?: FakeProviderBehavior;
  now?: () => number;
  codeTtlMs?: number;
  sessionTtlMs?: number;
  code?: string;
  checkOllama?: () => Promise<{ running: boolean; version?: string }>;
  pairingLockoutMs?: number;
  pairingRetryMs?: number;
  keyLookup?: () => Promise<void>;
  onPairingRefresh?: (event: PairingRefreshEvent) => void;
}

function keyStoreFor(keys: KeyMap, keyLookup?: () => Promise<void>): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      if (keyLookup) await keyLookup();
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

function fakeProviders(behavior: FakeProviderBehavior = {}) {
  const chats: Array<{ id: ProviderId; request: ChatRequest }> = [];
  const modelCalls: Array<{ id: ProviderId; hasKey: boolean; baseUrl?: string }> = [];

  const build = (id: ProviderId): Provider => ({
    id,
    async chat(request, onText) {
      chats.push({ id, request });
      if (behavior.chat) await behavior.chat(request, onText, id);
      else onText(`reply from ${id}`);
    },
    async listModels(request) {
      modelCalls.push({
        id,
        hasKey: Boolean(request?.apiKey),
        ...(request?.baseUrl ? { baseUrl: request.baseUrl } : {}),
      });
      return behavior.listModels ? await behavior.listModels(request, id) : [];
    },
  });

  const providers = Object.fromEntries(PROVIDER_IDS.map((id) => [id, build(id)])) as unknown as Providers;
  return { providers, chats, modelCalls };
}

async function startHarness(t: TestContext, options: HarnessOptions = {}) {
  const { providers, chats, modelCalls } = fakeProviders(options.behavior);
  const saved: Config[] = [];
  const logs: string[] = [];
  const refreshes: PairingRefreshEvent[] = [];
  const handle = await startServeServer({
    config: options.config ?? withProvider(createDefaultConfig(), 'openai'),
    keys: keyStoreFor(options.keys ?? {}, options.keyLookup),
    providers,
    saveConfig: async (next) => {
      saved.push(next);
    },
    checkOllama: options.checkOllama ?? (async () => ({ running: false })),
    host: '127.0.0.1',
    port: 0,
    log: (line) => {
      logs.push(line);
    },
    ...(options.now ? { now: options.now } : {}),
    ...(options.codeTtlMs !== undefined ? { codeTtlMs: options.codeTtlMs } : {}),
    ...(options.sessionTtlMs !== undefined ? { sessionTtlMs: options.sessionTtlMs } : {}),
    ...(options.code !== undefined ? { code: options.code } : {}),
    ...(options.pairingLockoutMs !== undefined ? { pairingLockoutMs: options.pairingLockoutMs } : {}),
    ...(options.pairingRetryMs !== undefined ? { pairingRetryMs: options.pairingRetryMs } : {}),
    onPairingRefresh: (event) => {
      refreshes.push(event);
      options.onPairingRefresh?.(event);
    },
  });
  t.after(async () => {
    await handle.close();
  });
  return {
    handle,
    base: `http://127.0.0.1:${handle.port}`,
    saved,
    logs,
    refreshes,
    chats,
    modelCalls,
  };
}

interface HttpOptions {
  method?: string;
  body?: unknown;
  cookie?: string;
  headers?: Record<string, string>;
}

interface HttpResult {
  status: number;
  headers: Headers;
  text: string;
  // Test-only loose JSON access keeps assertions short.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: any;
  setCookie: string | null;
}

async function http(base: string, path: string, options: HttpOptions = {}): Promise<HttpResult> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (options.cookie) headers.Cookie = options.cookie;
  const method = options.method ?? (options.body !== undefined ? 'POST' : 'GET');
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(options.body !== undefined
      ? { body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body) }
      : {}),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json, setCookie: res.headers.get('set-cookie') };
}

async function pairPhone(base: string, code: string) {
  const res = await http(base, '/api/pair', { body: { code } });
  assert.equal(res.status, 200, res.text);
  const setCookie = res.setCookie ?? '';
  assert.match(setCookie, /^keyhush_session=/);
  const cookie = setCookie.split(';')[0] ?? '';
  const token = cookie.slice('keyhush_session='.length);
  return { cookie, token, setCookie, body: res.json, result: res };
}

function parseStream(text: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const block of text.split('\n\n')) {
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6))
      .join('\n');
    if (!data) continue;
    events.push(JSON.parse(data) as Record<string, unknown>);
  }
  return events;
}

test('serve args default to this PC only, --lan warns clearly, and URLs pick LAN first', () => {
  const defaults = parseServeArgs([]);
  assert.equal(defaults.ok, true);
  if (defaults.ok) {
    assert.equal(defaults.args.host, '127.0.0.1');
    assert.equal(defaults.args.port, 7575);
    assert.equal(defaults.args.lan, false);
  }

  const lan = parseServeArgs(['--lan', '--port', '9000']);
  assert.equal(lan.ok, true);
  if (lan.ok) {
    assert.equal(lan.args.host, '0.0.0.0');
    assert.equal(lan.args.port, 9000);
  }

  const host = parseServeArgs(['--host=192.168.1.50', '--port=8080']);
  assert.equal(host.ok, true);
  if (host.ok) {
    assert.equal(host.args.host, '192.168.1.50');
    assert.equal(host.args.port, 8080);
  }

  for (const bad of [
    ['--port', '0'],
    ['--port', '70000'],
    ['--port', 'abc'],
    ['--lan', '--host', '127.0.0.1'],
    ['--bogus'],
    ['--host'],
  ]) {
    assert.equal(parseServeArgs(bad).ok, false, `expected failure for ${bad.join(' ')}`);
  }

  const lanBanner = buildServeBanner({
    urls: ['http://192.168.1.20:7575/'],
    code: '123456',
    codeTtlMs: 5 * 60_000,
    providerLabel: 'OpenAI',
    model: 'gpt-6-luna',
    networkMode: true,
    style: plainStyle,
  });
  assert.match(lanBanner, /Network mode is ON/);
  assert.match(lanBanner, /not encrypted on Wi-Fi/);
  assert.match(lanBanner, /never expose this port to the internet/i);
  assert.match(lanBanner, /Pairing code: 123456/);
  assert.match(lanBanner, /192\.168\.1\.20:7575/);

  const localBanner = buildServeBanner({
    urls: ['http://127.0.0.1:7575/'],
    code: '123456',
    codeTtlMs: 5 * 60_000,
    providerLabel: 'OpenAI',
    model: 'gpt-6-luna',
    networkMode: false,
    style: plainStyle,
  });
  assert.match(localBanner, /keyhush serve --lan/);
  assert.doesNotMatch(localBanner, /Network mode is ON/);

  const iface = (address: string, internal: boolean): NetworkInterfaceInfo =>
    ({
      address,
      netmask: '255.255.255.0',
      family: 'IPv4',
      mac: '00:00:00:00:00:00',
      internal,
      cidr: `${address}/24`,
    }) as NetworkInterfaceInfo;

  const urls = serveUrls('0.0.0.0', 7575, {
    lo: [iface('127.0.0.1', true)],
    eth0: [iface('192.168.1.20', false), iface('169.254.10.20', false)],
    tailscale0: [iface('100.64.0.10', false)],
  });
  assert.deepEqual(urls, [
    'http://192.168.1.20:7575/',
    'http://100.64.0.10:7575/',
    'http://127.0.0.1:7575/',
  ]);
  assert.deepEqual(serveUrls('127.0.0.1', 7575), ['http://127.0.0.1:7575/']);
  assert.deepEqual(serveUrls('::1', 7575), ['http://[::1]:7575/']);
});

test('serves the phone page, refuses unpaired chat and commands, and pairs once per code', async (t) => {
  const h = await startHarness(t, { keys: { openai: fakeOpenAIKey() }, code: '123456' });

  const page = await http(h.base, '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.ok(!/<form\b/i.test(page.text));
  assert.ok(!/https?:\/\//.test(page.text));
  assert.ok(page.text.includes('/hush.png'));

  const css = await http(h.base, '/app.css');
  const js = await http(h.base, '/app.js');
  const img = await http(h.base, '/hush.png');
  assert.equal(css.status, 200);
  assert.equal(js.status, 200);
  assert.equal(img.status, 200);
  assert.match(js.headers.get('content-type') ?? '', /javascript/);
  assert.match(img.headers.get('content-type') ?? '', /image\/png/);
  assert.ok(!/https?:\/\//.test(css.text + js.text));
  assert.ok(!/<form\b/i.test(css.text + js.text));

  const session = await http(h.base, '/api/session');
  assert.equal(session.status, 200);
  assert.deepEqual(session.json, { paired: false });

  const chat = await http(h.base, '/api/chat', { body: { message: 'Hello' } });
  assert.equal(chat.status, 401);
  assert.match(chat.json.error, /not paired/i);

  const chatBadCookie = await http(h.base, '/api/chat', {
    body: { message: 'Hello' },
    cookie: 'keyhush_session=bogus-token-value-that-is-long-enough',
  });
  assert.equal(chatBadCookie.status, 401);

  const command = await http(h.base, '/api/command', { body: { command: '/clear' } });
  assert.equal(command.status, 401);
  const commandBadCookie = await http(h.base, '/api/command', {
    body: { command: '/clear' },
    cookie: 'keyhush_session=bogus',
  });
  assert.equal(commandBadCookie.status, 401);
  assert.equal(h.chats.length, 0);

  const form = await http(h.base, '/api/pair', {
    body: 'code=123456',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  assert.equal(form.status, 415);

  const crossOrigin = await http(h.base, '/api/pair', {
    body: { code: '123456' },
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.setCookie, null);

  const wrong = await http(h.base, '/api/pair', { body: { code: '000000' } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.json.ok, false);
  assert.equal(wrong.json.attemptsLeft, 4);
  assert.equal(wrong.setCookie, null);

  const paired = await pairPhone(h.base, '123456');
  assert.match(paired.setCookie, /HttpOnly/i);
  assert.match(paired.setCookie, /SameSite=Strict/i);
  assert.match(paired.setCookie, /Path=\//i);
  assert.ok(!JSON.stringify(paired.body).includes(paired.token));
  assert.ok(!JSON.stringify(paired.body).includes(fakeOpenAIKey()));

  const state = await http(h.base, '/api/session', { cookie: paired.cookie });
  assert.equal(state.status, 200);
  assert.equal(state.json.paired, true);
  assert.equal(state.json.provider, 'openai');
  assert.equal(state.json.providerLabel, 'OpenAI');
  assert.equal(state.json.model, 'gpt-6-luna');
  assert.ok(Array.isArray(state.json.providers));
  assert.ok(!state.text.includes(paired.token));

  const retried = await pairPhone(h.base, '123456');
  assert.notEqual(retried.token, paired.token);
  assert.equal(h.handle.manager.sessionCount(), 1);
  const oldSession = await http(h.base, '/api/session', { cookie: paired.cookie });
  assert.deepEqual(oldSession.json, { paired: false });
  const newSession = await http(h.base, '/api/session', { cookie: retried.cookie });
  assert.equal(newSession.json.paired, true);
  assert.equal(h.refreshes.length, 0);

  assert.ok(!h.logs.join('\n').includes('123456'));
  assert.ok(!h.logs.join('\n').includes(paired.token));
  assert.ok(!h.logs.join('\n').includes(retried.token));
});

test('a lost pairing response can be retried briefly by the same client, then the code is used', async (t) => {
  let now = 100_000;
  const h = await startHarness(t, {
    now: () => now,
    code: '246810',
    codeTtlMs: 600_000,
    sessionTtlMs: 600_000,
    pairingRetryMs: 5_000,
  });
  const first = await pairPhone(h.base, '246810');

  now += 5_000;
  const retried = await pairPhone(h.base, '246810');
  assert.notEqual(retried.token, first.token);
  assert.equal(h.handle.manager.sessionCount(), 1);
  const oldSession = await http(h.base, '/api/session', { cookie: first.cookie });
  assert.deepEqual(oldSession.json, { paired: false });
  const newSession = await http(h.base, '/api/session', { cookie: retried.cookie });
  assert.equal(newSession.json.paired, true);

  now += 1;
  const late = await http(h.base, '/api/pair', { body: { code: '246810' } });
  assert.equal(late.status, 401);
  assert.equal(late.json.reason, 'used');
  assert.match(late.json.error, /already used/i);
  assert.equal(late.setCookie, null);
  assert.equal(h.handle.manager.sessionCount(), 1);
  assert.ok(!h.logs.join('\n').includes('246810'));
});

test('expired pairing codes rotate to a fresh code and re-arm pairing', async (t) => {
  let now = 1_000;
  const expiring = await startHarness(t, { now: () => now, codeTtlMs: 60_000, code: '111111' });
  now += 60_000;
  const expired = await http(expiring.base, '/api/pair', { body: { code: '111111' } });
  assert.equal(expired.status, 401);
  assert.equal(expired.json.reason, 'expired');
  assert.match(expired.json.error, /expired/i);
  assert.equal(expired.setCookie, null);
  assert.equal(expiring.handle.manager.sessionCount(), 0);

  assert.equal(expiring.refreshes.length, 1);
  const refresh = expiring.refreshes[0];
  assert.ok(refresh);
  assert.equal(refresh.reason, 'expired');
  assert.match(refresh.code, /^\d{6}$/);
  assert.notEqual(refresh.code, '111111');
  assert.equal(refresh.providerLabel, 'OpenAI');
  assert.equal(refresh.model, 'gpt-6-luna');
  assert.equal(expiring.handle.pairingCode, refresh.code);
  assert.equal(expiring.handle.manager.pairingState(), 'active');
  assert.ok(!expiring.logs.join('\n').includes(refresh.code));

  await pairPhone(expiring.base, refresh.code);
  assert.equal(expiring.handle.manager.sessionCount(), 1);
});

test('expired pairing codes rotate automatically on the clock', async (t) => {
  const timed = await startHarness(t, { code: '654321', codeTtlMs: 200 });
  const start = Date.now();
  while (timed.refreshes.length === 0 && Date.now() - start < 1_500) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(timed.refreshes.length > 0, 'expected an automatic expiry rotation');
  const refresh = timed.refreshes[0];
  assert.ok(refresh);
  assert.equal(refresh.reason, 'expired');
  assert.notEqual(refresh.code, '654321');
  assert.match(refresh.code, /^\d{6}$/);
  assert.notEqual(timed.handle.manager.code, '654321');
});

test('a paired code rotates to a fresh code when its timer ends', async (t) => {
  const h = await startHarness(t, {
    code: '246135',
    codeTtlMs: 40,
    pairingRetryMs: 0,
  });
  const paired = await pairPhone(h.base, '246135');
  assert.ok(paired.cookie);
  assert.equal(h.handle.manager.pairingState(), 'used');

  const deadline = Date.now() + 1_500;
  while (h.refreshes.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const refresh = h.refreshes[0];
  assert.ok(refresh, 'expected a fresh code after the used code expiry');
  assert.equal(refresh.reason, 'expired');
  assert.match(refresh.code, /^\d{6}$/);
  assert.notEqual(refresh.code, '246135');
  assert.equal(h.handle.pairingCode, refresh.code);
  assert.equal(h.handle.manager.pairingState(), 'active');
  assert.ok(!h.logs.join('\n').includes(refresh.code));
});

test('per-client wrong-code cooldown returns 429, rotates the code, and recovers', async (t) => {
  let now = 5_000;
  const lock = await startHarness(t, {
    now: () => now,
    code: '123456',
    codeTtlMs: 600_000,
    pairingLockoutMs: 2_000,
    pairingRetryMs: 0,
  });
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await http(lock.base, '/api/pair', { body: { code: '999999' } });
    assert.equal(res.status, attempt === 4 ? 429 : 401);
    assert.equal(res.setCookie, null);
    if (attempt < 4) {
      assert.equal(res.json.reason, 'invalid');
      assert.equal(res.json.attemptsLeft, 4 - attempt);
    }
  }
  assert.equal(lock.refreshes.length, 1);
  const refresh = lock.refreshes[0];
  assert.ok(refresh);
  assert.equal(refresh.reason, 'locked');
  assert.notEqual(refresh.code, '123456');
  assert.equal(lock.handle.pairingCode, refresh.code);

  const locked = await http(lock.base, '/api/pair', { body: { code: refresh.code } });
  assert.equal(locked.status, 429);
  assert.equal(locked.json.reason, 'locked');
  assert.equal(locked.json.retryAfterSeconds, 2);
  assert.equal(locked.headers.get('retry-after'), '2');
  assert.match(locked.json.error, /locked/i);
  assert.equal(locked.setCookie, null);
  assert.ok(lock.logs.some((line) => /Pairing locked/.test(line)));
  assert.ok(!lock.logs.join('\n').includes(refresh.code));
  assert.ok(!lock.logs.join('\n').includes('123456'));
  assert.equal(lock.handle.manager.sessionCount(), 0);

  now += 2_000;
  await pairPhone(lock.base, refresh.code);
  assert.equal(lock.handle.manager.sessionCount(), 1);
});

test('unpair revokes one session and re-arms pairing with a fresh code', async (t) => {
  const h = await startHarness(t, { keys: { openai: fakeOpenAIKey() }, code: '135790' });
  const first = await pairPhone(h.base, '135790');
  const unpair = await http(h.base, '/api/unpair', { method: 'POST', cookie: first.cookie });
  assert.equal(unpair.status, 200);
  assert.equal(unpair.json.ok, true);
  assert.match(unpair.setCookie ?? '', /Max-Age=0/);
  assert.equal(h.handle.manager.sessionCount(), 0);
  const oldSession = await http(h.base, '/api/session', { cookie: first.cookie });
  assert.deepEqual(oldSession.json, { paired: false });

  assert.equal(h.refreshes.length, 1);
  const refresh = h.refreshes[0];
  assert.ok(refresh);
  assert.equal(refresh.reason, 'unpaired');
  assert.notEqual(refresh.code, '135790');
  assert.equal(h.handle.pairingCode, refresh.code);
  assert.equal(h.handle.manager.pairingState(), 'active');
  assert.ok(h.logs.includes('Phone unpaired.'));
  assert.ok(!h.logs.join('\n').includes(refresh.code));

  const oldCode = await http(h.base, '/api/pair', { body: { code: '135790' } });
  assert.equal(oldCode.status, 401);
  assert.equal(oldCode.setCookie, null);
  const second = await pairPhone(h.base, refresh.code);
  const newSession = await http(h.base, '/api/session', { cookie: second.cookie });
  assert.equal(newSession.json.paired, true);
  assert.equal(h.handle.manager.sessionCount(), 1);
});

test('streams replies, keeps per-session history, and /clear resets it', async (t) => {
  const raw = fakeOpenAIKey();
  const h = await startHarness(t, {
    keys: { openai: raw },
    code: '123456',
    behavior: {
      chat: async (_request, onText) => {
        onText('Hi');
        onText(' there');
      },
    },
  });
  const { cookie, token } = await pairPhone(h.base, '123456');

  const first = await http(h.base, '/api/chat', { body: { message: 'Hello' }, cookie });
  assert.equal(first.status, 200);
  assert.match(first.headers.get('content-type') ?? '', /text\/event-stream/);
  const events = parseStream(first.text);
  assert.equal(
    events
      .filter((event) => event.type === 'delta')
      .map((event) => String(event.text))
      .join(''),
    'Hi there',
  );
  assert.ok(events.some((event) => event.type === 'done'));
  assert.equal(h.chats.length, 1);
  assert.equal(h.chats[0]?.id, 'openai');
  assert.equal(h.chats[0]?.request.model, 'gpt-6-luna');
  assert.equal(h.chats[0]?.request.apiKey?.reveal(), raw);
  assert.deepEqual(h.chats[0]?.request.messages, [{ role: 'user', content: 'Hello' }]);
  assert.ok(!first.text.includes(raw));
  assert.ok(!first.text.includes(maskKey(raw)));
  assert.ok(!first.text.includes(token));

  const session = await http(h.base, '/api/session', { cookie });
  assert.deepEqual(session.json.history, [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi there', providerId: 'openai', model: 'gpt-6-luna' },
  ]);

  const second = await http(h.base, '/api/chat', { body: { message: 'Second' }, cookie });
  assert.equal(second.status, 200);
  assert.equal(h.chats.length, 2);
  assert.deepEqual(h.chats[1]?.request.messages, [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi there' },
    { role: 'user', content: 'Second' },
  ]);

  const clear = await http(h.base, '/api/command', { body: { command: '/clear' }, cookie });
  assert.equal(clear.status, 200);
  assert.equal(clear.json.ok, true);
  assert.equal(clear.json.cleared, true);
  const after = await http(h.base, '/api/session', { cookie });
  assert.deepEqual(after.json.history, []);

  assert.ok(h.logs.includes('Phone paired.'));
  assert.ok(!h.logs.join('\n').includes(raw));
  assert.ok(!h.logs.join('\n').includes(maskKey(raw)));
  assert.ok(!h.logs.join('\n').includes(token));
});

test('/provider, /model and /models work on the server and /status never shows a key', async (t) => {
  const openai = fakeOpenAIKey();
  const groq = fakeGroqKey();
  const h = await startHarness(t, {
    keys: { openai, groq },
    code: '123456',
    behavior: {
      listModels: async (_request, id) =>
        id === 'groq' ? [{ id: 'openai/gpt-oss-20b' }, { id: 'openai/gpt-oss-120b' }] : [],
    },
  });
  const { cookie } = await pairPhone(h.base, '123456');

  const switchProvider = await http(h.base, '/api/command', { body: { command: '/provider groq' }, cookie });
  assert.equal(switchProvider.status, 200);
  assert.equal(switchProvider.json.ok, true);
  assert.equal(switchProvider.json.provider, 'groq');
  assert.equal(switchProvider.json.providerLabel, 'Groq');
  assert.equal(switchProvider.json.model, 'openai/gpt-oss-120b');
  assert.equal(h.saved[h.saved.length - 1]?.provider, 'groq');
  assert.equal(h.saved[h.saved.length - 1]?.models.groq, 'openai/gpt-oss-120b');

  const setModel = await http(h.base, '/api/command', {
    body: { command: '/model openai/gpt-oss-20b' },
    cookie,
  });
  assert.equal(setModel.status, 200);
  assert.equal(setModel.json.ok, true);
  assert.equal(setModel.json.model, 'openai/gpt-oss-20b');
  assert.equal(h.saved[h.saved.length - 1]?.models.groq, 'openai/gpt-oss-20b');

  const models = await http(h.base, '/api/command', { body: { command: '/models' }, cookie });
  assert.equal(models.status, 200);
  assert.equal(models.json.ok, true);
  assert.match(models.json.text, /Groq models \(2\)/);
  assert.match(models.json.text, /openai\/gpt-oss-20b/);
  assert.equal(h.modelCalls[h.modelCalls.length - 1]?.hasKey, true);

  const status = await http(h.base, '/api/command', { body: { command: '/status' }, cookie });
  assert.equal(status.json.ok, true);
  assert.match(status.json.text, /provider  Groq/);
  assert.match(status.json.text, /model     openai\/gpt-oss-20b/);
  assert.match(status.json.text, /saved on this PC \(not shown\)/);
  assert.ok(!status.text.includes('gsk_'));
  assert.ok(!status.text.includes(maskKey(groq)));
  assert.ok(!status.text.includes(openai));

  const list = await http(h.base, '/api/command', { body: { command: '/provider' }, cookie });
  assert.match(list.json.text, /Providers/);
  assert.ok(!list.text.includes(maskKey(groq)));
  assert.ok(!list.text.includes(maskKey(openai)));
  assert.ok(!list.text.includes('sk-'));
  assert.ok(!list.text.includes('gsk_'));

  const unknown = await http(h.base, '/api/command', { body: { command: '/nope' }, cookie });
  assert.equal(unknown.json.ok, false);
  assert.match(unknown.json.error, /Unknown command/);

  const badProvider = await http(h.base, '/api/command', { body: { command: '/provider mystery' }, cookie });
  assert.equal(badProvider.json.ok, false);
  assert.match(badProvider.json.error, /Unknown provider/);

  for (const res of [switchProvider, setModel, models, status, list, unknown, badProvider]) {
    assert.ok(!res.text.includes(openai));
    assert.ok(!res.text.includes(groq));
    assert.ok(!res.text.includes(maskKey(openai)));
    assert.ok(!res.text.includes(maskKey(groq)));
  }
});

test('provider errors never leak the key to the phone or to server logs', async (t) => {
  const raw = fakeOpenAIKey();
  const h = await startHarness(t, {
    keys: { openai: raw },
    code: '123456',
    behavior: {
      chat: async (_request, onText) => {
        onText('partial');
        throw new ProviderError(`Bad request for key ${raw}`, {
          kind: 'auth',
          hint: `Use a new key instead of ${raw}.`,
        });
      },
      listModels: async () => {
        throw new ProviderError(`Model list failed with key ${raw}`, { kind: 'auth' });
      },
    },
  });
  const { cookie, token } = await pairPhone(h.base, '123456');

  const chat = await http(h.base, '/api/chat', { body: { message: 'Hello' }, cookie });
  assert.equal(chat.status, 200);
  const events = parseStream(chat.text);
  const errorEvent = events.find((event) => event.type === 'error');
  assert.ok(errorEvent);
  assert.equal(errorEvent.code, 'error');
  assert.match(String(errorEvent.message), /\[hidden\]/);
  assert.match(String(errorEvent.hint), /\[hidden\]/);
  assert.equal(errorEvent.discarded, true);

  for (const text of [chat.text, JSON.stringify(h.logs), h.logs.join('\n')]) {
    assert.ok(!text.includes(raw));
    assert.ok(!text.includes(maskKey(raw)));
    assert.ok(!text.includes(token));
  }

  const session = await http(h.base, '/api/session', { cookie });
  assert.deepEqual(session.json.history, []);
  assert.ok(!session.text.includes(raw));
  assert.ok(!session.text.includes(maskKey(raw)));

  const models = await http(h.base, '/api/command', { body: { command: '/models' }, cookie });
  assert.equal(models.status, 200);
  assert.equal(models.json.ok, false);
  assert.match(models.json.error, /\[hidden\]/);
  assert.ok(!models.text.includes(raw));
  assert.ok(!models.text.includes(maskKey(raw)));
  assert.ok(!JSON.stringify(h.logs).includes(raw));
  assert.ok(!JSON.stringify(h.logs).includes(maskKey(raw)));
});

test('sessions expire on the clock, unpair revokes the token, and shutdown ends all sessions', async (t) => {
  let now = 50_000;
  const h = await startHarness(t, {
    keys: { openai: fakeOpenAIKey() },
    now: () => now,
    code: '246810',
    sessionTtlMs: 60_000,
  });
  const first = await pairPhone(h.base, '246810');
  const live = await http(h.base, '/api/chat', { body: { message: 'Hello' }, cookie: first.cookie });
  assert.equal(live.status, 200);

  now += 60_000;
  const expiredSession = await http(h.base, '/api/session', { cookie: first.cookie });
  assert.equal(expiredSession.status, 200);
  assert.deepEqual(expiredSession.json, { paired: false });
  const chatsBefore = h.chats.length;
  const expiredChat = await http(h.base, '/api/chat', { body: { message: 'Too late' }, cookie: first.cookie });
  assert.equal(expiredChat.status, 401);
  assert.equal(h.chats.length, chatsBefore);
  assert.equal(h.handle.manager.sessionCount(), 0);

  const h2 = await startHarness(t, { keys: { openai: fakeOpenAIKey() }, code: '135790' });
  const second = await pairPhone(h2.base, '135790');
  assert.equal(h2.handle.manager.sessionHashes().includes(hashToken(second.token)), true);
  const unpair = await http(h2.base, '/api/unpair', { method: 'POST', cookie: second.cookie });
  assert.equal(unpair.status, 200);
  assert.equal(unpair.json.ok, true);
  assert.match(unpair.setCookie ?? '', /Max-Age=0/);
  assert.equal(h2.handle.manager.sessionHashes().length, 0);
  const afterUnpair = await http(h2.base, '/api/chat', { body: { message: 'Hello again' }, cookie: second.cookie });
  assert.equal(afterUnpair.status, 401);
  assert.equal(h2.chats.length, 0);
  assert.ok(h2.logs.includes('Phone unpaired.'));
  assert.ok(!h2.logs.join('\n').includes(second.token));

  const h3: { handle: ServeServerHandle; base: string } = await startHarness(t, {
    keys: { openai: fakeOpenAIKey() },
    code: '112233',
  });
  const third = await pairPhone(h3.base, '112233');
  assert.notEqual(h3.handle.manager.authenticate(third.token), null);
  await h3.handle.close();
  assert.equal(h3.handle.manager.sessionCount(), 0);
  assert.equal(h3.handle.manager.authenticate(third.token), null);
});

test('a second chat gets 409 while the first chat holds the lock during key lookup', async (t) => {
  let releaseKey = (): void => {};
  const keyGate = new Promise<void>((resolve) => {
    releaseKey = resolve;
  });
  let markKeyStarted = (): void => {};
  const keyStarted = new Promise<void>((resolve) => {
    markKeyStarted = resolve;
  });
  t.after(() => releaseKey());

  const h = await startHarness(t, {
    keys: { openai: fakeOpenAIKey() },
    code: '123456',
    keyLookup: async () => {
      markKeyStarted();
      await keyGate;
    },
    behavior: {
      chat: async (_request, onText) => {
        onText('one reply');
      },
    },
  });
  const { cookie } = await pairPhone(h.base, '123456');

  const firstPromise = http(h.base, '/api/chat', { body: { message: 'First' }, cookie });
  await keyStarted;

  const second = await http(h.base, '/api/chat', { body: { message: 'Second' }, cookie });
  assert.equal(second.status, 409);
  assert.equal(second.json.ok, false);
  assert.match(second.json.error, /still streaming/i);
  assert.equal(h.chats.length, 0);

  releaseKey();
  const first = await firstPromise;
  assert.equal(first.status, 200);
  assert.ok(parseStream(first.text).some((event) => event.type === 'done'));
  assert.equal(h.chats.length, 1);

  const third = await http(h.base, '/api/chat', { body: { message: 'Third' }, cookie });
  assert.equal(third.status, 200);
  assert.equal(h.chats.length, 2);
});

test('unpair during a slow key lookup cancels the chat instead of streaming', async (t) => {
  let releaseKey = (): void => {};
  const keyGate = new Promise<void>((resolve) => {
    releaseKey = resolve;
  });
  let markKeyStarted = (): void => {};
  const keyStarted = new Promise<void>((resolve) => {
    markKeyStarted = resolve;
  });
  t.after(() => releaseKey());

  const h = await startHarness(t, {
    keys: { openai: fakeOpenAIKey() },
    code: '123456',
    keyLookup: async () => {
      markKeyStarted();
      await keyGate;
    },
  });
  const { cookie } = await pairPhone(h.base, '123456');

  const chatPromise = http(h.base, '/api/chat', { body: { message: 'Slow hello' }, cookie });
  await keyStarted;
  const unpair = await http(h.base, '/api/unpair', { method: 'POST', cookie });
  assert.equal(unpair.status, 200);
  releaseKey();
  const chat = await chatPromise;
  assert.equal(chat.status, 401);
  assert.equal(chat.json.reason, 'session_expired');
  assert.equal(h.chats.length, 0);
  assert.equal(h.handle.manager.sessionCount(), 0);
});

test('unpair during a slow command cancels its result', async (t) => {
  let releaseModels = (): void => {};
  const modelsGate = new Promise<void>((resolve) => {
    releaseModels = resolve;
  });
  let markModelsStarted = (): void => {};
  const modelsStarted = new Promise<void>((resolve) => {
    markModelsStarted = resolve;
  });
  t.after(() => releaseModels());

  const h = await startHarness(t, {
    keys: { openai: fakeOpenAIKey() },
    code: '123456',
    behavior: {
      listModels: async () => {
        markModelsStarted();
        await modelsGate;
        return [{ id: 'gated-model' }];
      },
    },
  });
  const { cookie } = await pairPhone(h.base, '123456');

  const commandPromise = http(h.base, '/api/command', { body: { command: '/models' }, cookie });
  await modelsStarted;
  const unpair = await http(h.base, '/api/unpair', { method: 'POST', cookie });
  assert.equal(unpair.status, 200);
  releaseModels();
  const command = await commandPromise;
  assert.equal(command.status, 401);
  assert.equal(command.json.reason, 'session_expired');
  assert.equal(h.handle.manager.sessionCount(), 0);
});

test('commands get 409 while a chat streams and work again after it finishes', async (t) => {
  let releaseChat = (): void => {};
  const chatGate = new Promise<void>((resolve) => {
    releaseChat = resolve;
  });
  let markChatStarted = (): void => {};
  const chatStarted = new Promise<void>((resolve) => {
    markChatStarted = resolve;
  });
  t.after(() => releaseChat());

  const h = await startHarness(t, {
    keys: { openai: fakeOpenAIKey() },
    code: '123456',
    behavior: {
      chat: async (_request, onText) => {
        onText('part');
        markChatStarted();
        await chatGate;
        onText(' done');
      },
    },
  });
  const { cookie } = await pairPhone(h.base, '123456');

  const firstPromise = http(h.base, '/api/chat', { body: { message: 'Hello' }, cookie });
  await chatStarted;

  const blockedCommand = await http(h.base, '/api/command', { body: { command: '/clear' }, cookie });
  assert.equal(blockedCommand.status, 409);
  assert.equal(blockedCommand.json.ok, false);
  assert.match(blockedCommand.json.error, /still streaming/i);

  const blockedChat = await http(h.base, '/api/chat', { body: { message: 'Again' }, cookie });
  assert.equal(blockedChat.status, 409);
  assert.equal(h.chats.length, 1);

  releaseChat();
  const first = await firstPromise;
  assert.equal(first.status, 200);
  assert.ok(parseStream(first.text).some((event) => event.type === 'done'));

  const after = await http(h.base, '/api/command', { body: { command: '/status' }, cookie });
  assert.equal(after.status, 200);
  assert.equal(after.json.ok, true);
  assert.match(after.json.text, /provider  OpenAI/);
});

test('a second command gets 409 while the first command runs, and errors release the lock', async (t) => {
  let releaseModels = (): void => {};
  const modelsGate = new Promise<void>((resolve) => {
    releaseModels = resolve;
  });
  let markModelsStarted = (): void => {};
  const modelsStarted = new Promise<void>((resolve) => {
    markModelsStarted = resolve;
  });
  t.after(() => releaseModels());

  const h = await startHarness(t, {
    keys: { openai: fakeOpenAIKey() },
    code: '123456',
    behavior: {
      listModels: async () => {
        markModelsStarted();
        await modelsGate;
        return [{ id: 'gated-model' }];
      },
    },
  });
  const { cookie } = await pairPhone(h.base, '123456');

  const firstPromise = http(h.base, '/api/command', { body: { command: '/models' }, cookie });
  await modelsStarted;

  const blocked = await http(h.base, '/api/command', { body: { command: '/status' }, cookie });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.ok, false);
  assert.match(blocked.json.error, /still streaming/i);

  const blockedChat = await http(h.base, '/api/chat', { body: { message: 'Hello' }, cookie });
  assert.equal(blockedChat.status, 409);

  releaseModels();
  const first = await firstPromise;
  assert.equal(first.status, 200);
  assert.equal(first.json.ok, true);
  assert.match(first.json.text, /gated-model/);

  const invalid = await http(h.base, '/api/command', { body: { command: '' }, cookie });
  assert.equal(invalid.status, 400);
  const after = await http(h.base, '/api/command', { body: { command: '/status' }, cookie });
  assert.equal(after.status, 200);
  assert.equal(after.json.ok, true);
});
