import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { ProviderError } from '../src/errors.js';
import { PROVIDER_IDS } from '../src/providers/catalog.js';
import type {
  ModelInfo,
  ModelListRequest,
  Provider,
  ProviderId,
  Providers,
} from '../src/providers/types.js';
import { maskKey, Secret } from '../src/security/secrets.js';
import { SlidingWindowRateLimiter } from '../src/serve/rate-limit.js';
import { startServeServer } from '../src/serve/server.js';
import { fakeGroqKey, fakeOpenAIKey, fakeOpenRouterKey } from './helpers.js';

type KeyMap = Partial<Record<ProviderId, string>>;

interface FakeBehavior {
  listModels?: (request: ModelListRequest | undefined, id: ProviderId) => Promise<ModelInfo[]> | ModelInfo[];
}

interface HarnessOptions {
  config?: Config;
  keys?: KeyMap;
  behavior?: FakeBehavior;
  now?: () => number;
  code?: string;
  sessionTtlMs?: number;
  pairingRateLimitMax?: number;
  pairingRateLimitWindowMs?: number;
}

function keyStoreFor(keys: KeyMap): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

function fakeProviders(behavior: FakeBehavior = {}) {
  const modelCalls: Array<{ id: ProviderId; hasKey: boolean; baseUrl?: string }> = [];
  const build = (id: ProviderId): Provider => ({
    id,
    async chat() {
      // Chat is covered by test/serve.test.ts. This harness only lists models.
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
  return { providers, modelCalls };
}

async function startHarness(t: TestContext, options: HarnessOptions = {}) {
  const { providers, modelCalls } = fakeProviders(options.behavior);
  const logs: string[] = [];
  const handle = await startServeServer({
    config: options.config ?? withProvider(createDefaultConfig(), 'openai'),
    keys: keyStoreFor(options.keys ?? {}),
    providers,
    saveConfig: async () => undefined,
    checkOllama: async () => ({ running: false }),
    host: '127.0.0.1',
    port: 0,
    log: (line) => {
      logs.push(line);
    },
    ...(options.now ? { now: options.now } : {}),
    ...(options.code !== undefined ? { code: options.code } : {}),
    ...(options.sessionTtlMs !== undefined ? { sessionTtlMs: options.sessionTtlMs } : {}),
    ...(options.pairingRateLimitMax !== undefined ? { pairingRateLimitMax: options.pairingRateLimitMax } : {}),
    ...(options.pairingRateLimitWindowMs !== undefined ? { pairingRateLimitWindowMs: options.pairingRateLimitWindowMs } : {}),
  });
  t.after(async () => {
    await handle.close();
  });
  return { handle, base: `http://127.0.0.1:${handle.port}`, logs, modelCalls };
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
  const cookie = setCookie.split(';')[0] ?? '';
  const token = cookie.slice('keyhush_session='.length);
  return { cookie, token, setCookie, body: res.json };
}

function assertNoSecrets(text: string, secrets: readonly string[]): void {
  for (const secret of secrets) {
    assert.ok(!text.includes(secret), 'response leaked secret material');
    assert.ok(!text.includes(maskKey(secret)), 'response leaked a masked key');
  }
}

test('pairing rate limiter is per key, sliding, and does not extend on blocked retries', () => {
  let now = 1_000;
  const limiter = new SlidingWindowRateLimiter({ max: 2, windowMs: 1_000, now: () => now });
  assert.deepEqual(limiter.check('ip-a'), { allowed: true, remaining: 1 });
  assert.deepEqual(limiter.check('ip-a'), { allowed: true, remaining: 0 });
  const blocked = limiter.check('ip-a');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 1);

  // Retrying while blocked does not push the window out.
  now = 1_500;
  const stillBlocked = limiter.check('ip-a');
  assert.equal(stillBlocked.allowed, false);
  assert.equal(stillBlocked.retryAfterSeconds, 1);

  assert.deepEqual(limiter.check('ip-b'), { allowed: true, remaining: 1 });
  now = 2_000;
  assert.deepEqual(limiter.check('ip-a'), { allowed: true, remaining: 1 });

  now = 10_000;
  limiter.prune();
  assert.equal(limiter.size(), 0);
});

test('/api/providers lists safe provider state without keys or tokens', async (t) => {
  const raw = fakeOpenAIKey();
  const h = await startHarness(t, {
    config: withProvider(createDefaultConfig(), 'openai'),
    keys: { openai: raw },
    code: '123456',
  });

  const unauth = await http(h.base, '/api/providers');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.json.reason, 'session_expired');
  assert.match(unauth.json.error, /not paired/i);

  const { cookie, token } = await pairPhone(h.base, '123456');
  const providers = await http(h.base, '/api/providers', { cookie });
  assert.equal(providers.status, 200, providers.text);
  assert.equal(providers.headers.get('cache-control'), 'no-store');
  assert.equal(providers.json.provider, 'openai');
  assert.equal(providers.json.providerLabel, 'OpenAI');
  assert.equal(providers.json.model, 'gpt-6-luna');
  assert.ok(Array.isArray(providers.json.providers));
  assert.deepEqual(
    providers.json.providers.map((entry: { id: string }) => entry.id),
    [...PROVIDER_IDS],
  );

  const byId = new Map<string, Record<string, unknown>>(
    providers.json.providers.map((entry: Record<string, unknown>) => [String(entry.id), entry]),
  );
  const openai = byId.get('openai');
  assert.equal(openai?.label, 'OpenAI');
  assert.equal(openai?.model, 'gpt-6-luna');
  assert.equal(openai?.requiresKey, true);
  assert.equal(openai?.keyOptional, false);
  assert.equal(openai?.hasKey, true);
  assert.equal(openai?.ready, true);
  assert.equal(openai?.active, true);
  assert.equal(typeof openai?.access, 'string');

  const groq = byId.get('groq');
  assert.equal(groq?.hasKey, false);
  assert.equal(groq?.ready, false);
  assert.equal(groq?.active, false);

  const ollama = byId.get('ollama');
  assert.equal(ollama?.requiresKey, false);
  assert.equal(ollama?.hasKey, false);
  assert.equal(ollama?.ready, false);

  const custom = byId.get('custom');
  assert.equal(custom?.keyOptional, true);
  assert.equal(custom?.hasKey, false);
  assert.equal(custom?.ready, false);

  assertNoSecrets(providers.text, [raw, token]);
  assertNoSecrets(h.logs.join('\n'), [raw, token]);
});

test('/api/models lists models safely, filters OpenRouter free models, and redacts errors', async (t) => {
  const openai = fakeOpenAIKey();
  const groq = fakeGroqKey();
  const openrouter = fakeOpenRouterKey();
  const h = await startHarness(t, {
    config: withProvider(createDefaultConfig(), 'openai'),
    keys: { openai, groq, openrouter },
    code: '123456',
    behavior: {
      listModels: async (_request, id) => {
        if (id === 'openai') return [{ id: 'zeta-model' }, { id: 'alpha-model', label: 'Alpha Model' }];
        if (id === 'groq') return [{ id: 'openai/gpt-oss-120b', label: 'GPT OSS 120B' }];
        if (id === 'openrouter') {
          return [
            { id: 'paid/one', free: false },
            { id: 'zeta:free', free: true },
            { id: 'alpha:free', label: 'Alpha Free', free: true },
          ];
        }
        return [];
      },
    },
  });

  const unauth = await http(h.base, '/api/models');
  assert.equal(unauth.status, 401);
  assert.equal(unauth.json.reason, 'session_expired');

  const { cookie, token } = await pairPhone(h.base, '123456');

  const active = await http(h.base, '/api/models', { cookie });
  assert.equal(active.status, 200, active.text);
  assert.equal(active.json.provider, 'openai');
  assert.equal(active.json.providerLabel, 'OpenAI');
  assert.equal(active.json.active, true);
  assert.equal(active.json.current, 'gpt-6-luna');
  assert.equal(active.json.all, false);
  assert.equal(active.json.total, 2);
  assert.equal(active.json.truncated, false);
  assert.deepEqual(
    active.json.models.map((model: { id: string }) => model.id),
    ['alpha-model', 'zeta-model'],
  );
  assert.equal(active.json.models[0].label, 'Alpha Model');
  assert.ok(h.modelCalls.some((call) => call.id === 'openai' && call.hasKey));

  const groqModels = await http(h.base, '/api/models?provider=groq', { cookie });
  assert.equal(groqModels.status, 200, groqModels.text);
  assert.equal(groqModels.json.provider, 'groq');
  assert.equal(groqModels.json.providerLabel, 'Groq');
  assert.equal(groqModels.json.active, false);
  assert.equal(groqModels.json.current, 'openai/gpt-oss-120b');
  assert.deepEqual(groqModels.json.models, [{ id: 'openai/gpt-oss-120b', label: 'GPT OSS 120B' }]);

  const unknown = await http(h.base, '/api/models?provider=mystery', { cookie });
  assert.equal(unknown.status, 400);
  assert.match(unknown.json.error, /Unknown provider/i);

  const missingKey = await http(h.base, '/api/models?provider=anthropic', { cookie });
  assert.equal(missingKey.status, 400);
  assert.match(missingKey.json.error, /No API key found for Anthropic on your PC/);
  assert.match(missingKey.json.hint, /keyhush init/i);

  const free = await http(h.base, '/api/models?provider=openrouter', { cookie });
  assert.equal(free.status, 200, free.text);
  assert.equal(free.json.provider, 'openrouter');
  assert.equal(free.json.all, false);
  assert.equal(free.json.total, 2);
  assert.deepEqual(
    free.json.models.map((model: { id: string }) => model.id),
    ['alpha:free', 'zeta:free'],
  );
  assert.ok(free.json.models.every((model: { free?: boolean }) => model.free === true));

  const all = await http(h.base, '/api/models?provider=openrouter&all=1', { cookie });
  assert.equal(all.status, 200, all.text);
  assert.equal(all.json.all, true);
  assert.equal(all.json.total, 3);
  assert.deepEqual(
    all.json.models.map((model: { id: string }) => model.id),
    ['alpha:free', 'zeta:free', 'paid/one'],
  );
  assert.equal(all.json.models[2].free, false);

  for (const res of [active, groqModels, free, all]) {
    assertNoSecrets(res.text, [openai, groq, openrouter, token]);
  }
  assertNoSecrets(h.logs.join('\n'), [openai, groq, openrouter, token]);
});

test('/api/models limits long lists and redacts keys from provider errors', async (t) => {
  const raw = fakeOpenAIKey();
  const many = Array.from({ length: 65 }, (_value, index) => ({ id: `model-${String(index).padStart(3, '0')}` }));
  const h = await startHarness(t, {
    config: withProvider(createDefaultConfig(), 'openai'),
    keys: { openai: raw, groq: raw },
    code: '123456',
    behavior: {
      listModels: async (_request, id) => {
        if (id === 'openai') return many;
        throw new ProviderError(`Model list failed with key ${raw}`, { kind: 'auth', hint: `Use a new key instead of ${raw}.` });
      },
    },
  });
  const { cookie, token } = await pairPhone(h.base, '123456');

  const limited = await http(h.base, '/api/models', { cookie });
  assert.equal(limited.status, 200, limited.text);
  assert.equal(limited.json.total, 65);
  assert.equal(limited.json.truncated, true);
  assert.equal(limited.json.models.length, 60);
  assert.equal(limited.json.models[0].id, 'model-000');
  assert.equal(limited.json.models[59].id, 'model-059');
  assertNoSecrets(limited.text, [raw, token]);

  const failed = await http(h.base, '/api/models?provider=groq', { cookie });
  assert.equal(failed.status, 502, failed.text);
  assert.match(failed.json.error, /\[hidden\]/);
  assert.match(failed.json.hint, /\[hidden\]/);
  assertNoSecrets(failed.text, [raw, token]);
  assertNoSecrets(h.logs.join('\n'), [raw, token]);
});

test('pairing attempts are rate limited before the code check and recover after the window', async (t) => {
  let now = 1_000_000;
  const code = '246810';
  const h = await startHarness(t, {
    keys: { openai: fakeOpenAIKey() },
    code,
    now: () => now,
    pairingRateLimitMax: 2,
    pairingRateLimitWindowMs: 60_000,
  });

  const first = await http(h.base, '/api/pair', { body: { code: '000000' } });
  assert.equal(first.status, 401);
  assert.equal(first.json.attemptsLeft, 4);

  const second = await http(h.base, '/api/pair', { body: { code: '000000' } });
  assert.equal(second.status, 401);
  assert.equal(second.json.attemptsLeft, 3);

  const limited = await http(h.base, '/api/pair', { body: { code } });
  assert.equal(limited.status, 429);
  assert.equal(limited.json.ok, false);
  assert.equal(limited.json.reason, 'rate_limited');
  assert.match(limited.json.error, /Too many pairing attempts/);
  const retryAfter = Number(limited.headers.get('retry-after'));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `bad Retry-After: ${retryAfter}`);
  assert.equal(limited.json.retryAfterSeconds, retryAfter);
  assert.equal(limited.setCookie, null);
  assert.equal(h.handle.manager.sessionCount(), 0);
  assert.ok(h.logs.some((line) => /Pairing rate limited\./.test(line)));
  assert.ok(!h.logs.join('\n').includes(code));

  now += 60_000;
  const paired = await pairPhone(h.base, code);
  assert.match(paired.setCookie, /HttpOnly/i);
  assert.equal(h.handle.manager.sessionCount(), 1);
  assert.ok(!h.logs.join('\n').includes(paired.token));
});

test('PWA and phone assets use correct content types and cache headers, with HEAD support', async (t) => {
  const h = await startHarness(t);

  const html = await http(h.base, '/');
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type') ?? '', /text\/html/);
  assert.equal(html.headers.get('cache-control'), 'no-cache');
  assert.match(html.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.match(html.headers.get('content-security-policy') ?? '', /worker-src 'self'/);
  assert.match(html.headers.get('content-security-policy') ?? '', /manifest-src 'self'/);
  assert.match(html.headers.get('x-content-type-options') ?? '', /nosniff/);

  const expectations: Array<{ path: string; type: RegExp; cache: string }> = [
    { path: '/app.css', type: /text\/css/, cache: 'no-cache' },
    { path: '/app.js', type: /javascript/, cache: 'no-cache' },
    { path: '/keys.js', type: /javascript/, cache: 'no-cache' },
    { path: '/markdown.js', type: /javascript/, cache: 'no-cache' },
    { path: '/sw.js', type: /javascript/, cache: 'no-cache' },
    { path: '/manifest.webmanifest', type: /application\/manifest\+json/, cache: 'public, max-age=3600' },
    { path: '/hush.png', type: /image\/png/, cache: 'public, max-age=86400' },
    { path: '/icon-192.png', type: /image\/png/, cache: 'public, max-age=86400' },
    { path: '/icon-512.png', type: /image\/png/, cache: 'public, max-age=86400' },
    { path: '/apple-touch-icon.png', type: /image\/png/, cache: 'public, max-age=86400' },
  ];

  for (const item of expectations) {
    const res = await http(h.base, item.path);
    assert.equal(res.status, 200, `${item.path} should exist`);
    assert.match(res.headers.get('content-type') ?? '', item.type, item.path);
    assert.equal(res.headers.get('cache-control'), item.cache, item.path);
    assert.ok(Number(res.headers.get('content-length')) > 0, item.path);
    assert.match(res.headers.get('x-content-type-options') ?? '', /nosniff/, item.path);
  }

  const manifest = await http(h.base, '/manifest.webmanifest');
  const parsed = JSON.parse(manifest.text) as { name?: string; icons?: unknown[] };
  assert.match(parsed.name ?? '', /keyhush/i);
  assert.ok(Array.isArray(parsed.icons) && parsed.icons.length >= 2);

  for (const assetPath of ['/manifest.webmanifest', '/sw.js', '/app.js', '/icon-192.png']) {
    const head = await http(h.base, assetPath, { method: 'HEAD' });
    assert.equal(head.status, 200, assetPath);
    assert.equal(head.text, '', assetPath);
    assert.ok(Number(head.headers.get('content-length')) > 0, assetPath);
    assert.ok(head.headers.get('content-type'), assetPath);
  }

  const api = await http(h.base, '/api/session');
  assert.equal(api.headers.get('cache-control'), 'no-store');
});

test('expired sessions get a clean 401 with re-pair reason on protected routes', async (t) => {
  let now = 50_000;
  const raw = fakeOpenAIKey();
  const h = await startHarness(t, {
    keys: { openai: raw },
    now: () => now,
    code: '135790',
    sessionTtlMs: 60_000,
  });
  const { cookie, token } = await pairPhone(h.base, '135790');

  now += 60_000;
  const checks = [
    await http(h.base, '/api/chat', { body: { message: 'Hello' }, cookie }),
    await http(h.base, '/api/providers', { cookie }),
    await http(h.base, '/api/models', { cookie }),
  ];
  for (const res of checks) {
    assert.equal(res.status, 401, res.text);
    assert.equal(res.json.reason, 'session_expired');
    assert.match(res.json.error, /not paired/i);
    assert.match(res.setCookie ?? '', /Max-Age=0/);
    assertNoSecrets(res.text, [raw, token]);
  }
  assert.equal(h.handle.manager.sessionCount(), 0);

  const session = await http(h.base, '/api/session', { cookie });
  assert.equal(session.status, 200);
  assert.deepEqual(session.json, { paired: false });
  assert.match(session.setCookie ?? '', /Max-Age=0/);
});
