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
import { startServeServer, type ServeServerHandle } from '../src/serve/server.js';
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
}

function keyStoreFor(keys: KeyMap): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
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
  const handle = await startServeServer({
    config: options.config ?? withProvider(createDefaultConfig(), 'openai'),
    keys: keyStoreFor(options.keys ?? {}),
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
  });
  t.after(async () => {
    await handle.close();
  });
  return {
    handle,
    base: `http://127.0.0.1:${handle.port}`,
    saved,
    logs,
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

test('serves the phone page, refuses unpaired chat and commands, and pairs once', async (t) => {
  const h = await startHarness(t, { keys: { openai: fakeOpenAIKey() }, code: '123456' });

  const page = await http(h.base, '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.ok(!/<form\b/i.test(page.text));
  assert.ok(!/https?:\/\//.test(page.text));
  assert.ok(page.text.includes('/hush.jpg'));

  const css = await http(h.base, '/app.css');
  const js = await http(h.base, '/app.js');
  const img = await http(h.base, '/hush.jpg');
  assert.equal(css.status, 200);
  assert.equal(js.status, 200);
  assert.equal(img.status, 200);
  assert.match(js.headers.get('content-type') ?? '', /javascript/);
  assert.match(img.headers.get('content-type') ?? '', /image\/jpeg/);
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

  const reused = await http(h.base, '/api/pair', { body: { code: '123456' } });
  assert.equal(reused.status, 401);
  assert.equal(reused.json.reason, 'used');
  assert.equal(reused.setCookie, null);
  assert.equal(h.handle.manager.sessionCount(), 1);

  assert.ok(!h.logs.join('\n').includes('123456'));
  assert.ok(!h.logs.join('\n').includes(paired.token));
});

test('pairing expiry and lockout are enforced by the HTTP API', async (t) => {
  let now = 1_000;
  const expiring = await startHarness(t, { now: () => now, codeTtlMs: 60_000, code: '111111' });
  now += 60_000;
  const expired = await http(expiring.base, '/api/pair', { body: { code: '111111' } });
  assert.equal(expired.status, 401);
  assert.equal(expired.json.reason, 'expired');
  assert.match(expired.json.error, /expired/i);
  assert.equal(expired.setCookie, null);
  assert.equal(expiring.handle.manager.sessionCount(), 0);

  const lock = await startHarness(t, { code: '123456' });
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await http(lock.base, '/api/pair', { body: { code: '999999' } });
    assert.equal(res.status, attempt === 4 ? 429 : 401);
    assert.equal(res.setCookie, null);
  }
  const locked = await http(lock.base, '/api/pair', { body: { code: '123456' } });
  assert.equal(locked.status, 429);
  assert.equal(locked.json.reason, 'locked');
  assert.match(locked.json.error, /locked/i);
  assert.equal(locked.setCookie, null);
  assert.ok(lock.logs.some((line) => /Pairing locked/.test(line)));
  assert.equal(lock.handle.manager.sessionCount(), 0);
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
