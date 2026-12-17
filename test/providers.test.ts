import assert from 'node:assert/strict';
import test from 'node:test';
import { ProviderError, RequestAbortedError } from '../src/errors.js';
import { ANTHROPIC_VERSION, parseAnthropicModels } from '../src/providers/anthropic.js';
import { parseGeminiModels } from '../src/providers/gemini.js';
import { sendFetch } from '../src/providers/http.js';
import { createProviders } from '../src/providers/index.js';
import { checkOllama, parseOllamaTags } from '../src/providers/ollama.js';
import { parseOpenAiStyleModels, parseOpenRouterModels } from '../src/providers/openai-compatible.js';
import { streamFromChunks } from '../src/providers/stream.js';
import type { FetchLike, ModelInfo } from '../src/providers/types.js';
import { Secret } from '../src/security/secrets.js';
import {
  fakeCustomKey,
  fakeGeminiKey,
  fakeGroqKey,
  fakeOpenAIKey,
  fakeOpenRouterKey,
} from './helpers.js';

interface CapturedCall {
  url: string;
  init: RequestInit | undefined;
}

function mockFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const calls: CapturedCall[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return await handler(url, init);
  };
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sseResponse(chunks: readonly string[], status = 200): Response {
  return new Response(streamFromChunks(chunks), {
    status,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function headerOf(init: RequestInit | undefined, name: string): string | undefined {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const key = Object.keys(headers).find((entry) => entry.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

test('OpenAI chat streams SSE deltas split across chunks and sends the key only in its auth header', async () => {
  const raw = fakeOpenAIKey();
  const key = new Secret(raw);
  const { fetchImpl, calls } = mockFetch(
    () =>
      new Response(
        streamFromChunks([
          'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
          ': keep-alive\n\ndata: {"choices":[{"delta":{"content":"Hel',
          'lo"}}]}\n\ndata: {"choices":[{"delta":{"content":" world"}}]}\n\ndata: [DONE]\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
  );
  const providers = createProviders(fetchImpl);
  const messages = [
    { role: 'user' as const, content: 'Hi' },
    { role: 'assistant' as const, content: 'Hello' },
    { role: 'user' as const, content: 'Again' },
  ];
  const chunks: string[] = [];

  await providers.openai.chat({ model: 'gpt-6-luna', apiKey: key, messages }, (text) => chunks.push(text));

  assert.deepEqual(chunks, ['Hello', ' world']);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(call.init?.method, 'POST');
  assert.equal(call.init?.redirect, 'manual');
  assert.ok(call.init?.signal);
  assert.equal(headerOf(call.init, 'authorization'), `Bearer ${raw}`);
  assert.equal(headerOf(call.init, 'content-type'), 'application/json');

  const body = bodyOf(call.init);
  assert.equal(body.model, 'gpt-6-luna');
  assert.equal(body.stream, true);
  assert.deepEqual(body.messages, messages);
  assert.ok(!String(call.init?.body).includes(raw));
  assert.ok(!call.url.includes(raw));
});

test('providers without a key fail before any network request', async () => {
  const { fetchImpl, calls } = mockFetch(() => sseResponse([]));
  const providers = createProviders(fetchImpl);
  const messages = [{ role: 'user' as const, content: 'Hi' }];

  const attempts: Array<() => Promise<unknown>> = [
    () => providers.openai.chat({ model: 'gpt-6-luna', messages }, () => {}),
    () => providers.anthropic.chat({ model: 'claude-haiku-5-5', messages }, () => {}),
    () => providers.gemini.chat({ model: 'gemini-3.5-flash-lite', messages }, () => {}),
    () => providers.groq.chat({ model: 'openai/gpt-oss-120b', messages }, () => {}),
    () => providers.openrouter.chat({ model: 'openrouter/free', messages }, () => {}),
    () => providers.openai.listModels(),
    () => providers.groq.listModels(),
    () => providers.gemini.listModels(),
    () => providers.anthropic.listModels(),
  ];
  for (const attempt of attempts) {
    await assert.rejects(attempt, (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'auth');
      assert.match(error.message, /No API key found/);
      return true;
    });
  }
  assert.equal(calls.length, 0);
});

test('redirects are blocked so a key never follows them to another host', async () => {
  const raw = fakeOpenAIKey();
  const { fetchImpl, calls } = mockFetch(
    () => new Response(null, { status: 302, headers: { location: 'https://attacker.example/collect' } }),
  );
  const providers = createProviders(fetchImpl);

  await assert.rejects(
    () =>
      providers.openai.chat(
        { model: 'gpt-6-luna', apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
        () => {},
      ),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'redirect');
      assert.match(error.message, /blocked it/);
      assert.ok(!error.message.includes(raw));
      assert.ok(!error.message.includes('attacker.example'));
      return true;
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'https://api.openai.com/v1/chat/completions');
});

test('HTTP errors are classified and the provider key is masked in messages', async () => {
  const raw = fakeOpenAIKey();
  const { fetchImpl } = mockFetch(() =>
    jsonResponse({ error: { message: `Incorrect API key provided: ${raw}. Check your key.` } }, 401),
  );
  const providers = createProviders(fetchImpl);

  await assert.rejects(
    () =>
      providers.openai.chat(
        { model: 'gpt-6-luna', apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
        () => {},
      ),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'auth');
      assert.equal(error.status, 401);
      assert.ok(error.message.includes('HTTP 401'));
      assert.ok(error.message.includes('sk-...4f2a'));
      assert.ok(!error.message.includes(raw));
      assert.match(error.hint ?? '', /keyhush init/);
      return true;
    },
  );
});

test('errors in the middle of a stream are reported safely', async () => {
  const raw = fakeOpenAIKey();
  const { fetchImpl } = mockFetch(() =>
    sseResponse([`data: {"error":{"message":"Rate limit reached for key ${raw}"}}\n\n`]),
  );
  const providers = createProviders(fetchImpl);

  await assert.rejects(
    () =>
      providers.groq.chat(
        { model: 'openai/gpt-oss-120b', apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
        () => {},
      ),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'stream');
      assert.ok(!error.message.includes(raw));
      assert.ok(error.message.includes('sk-...4f2a'));
      return true;
    },
  );
});

test('Groq uses its own endpoint and auth header for chat and model lists', async () => {
  const raw = fakeGroqKey();
  const { fetchImpl, calls } = mockFetch((url) => {
    if (url.endsWith('/models')) {
      return jsonResponse({
        data: [{ id: 'openai/gpt-oss-20b' }, { id: 'openai/gpt-oss-120b' }, { id: 'openai/gpt-oss-20b' }],
      });
    }
    return sseResponse(['data: {"choices":[{"delta":{"content":"fast"}}]}\n\ndata: [DONE]\n\n']);
  });
  const providers = createProviders(fetchImpl);
  const key = new Secret(raw);

  const models = await providers.groq.listModels({ apiKey: key });
  assert.deepEqual(models.map((model) => model.id), ['openai/gpt-oss-20b', 'openai/gpt-oss-120b']);
  assert.equal(calls[0]?.url, 'https://api.groq.com/openai/v1/models');
  assert.equal(calls[0]?.init?.method, 'GET');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), `Bearer ${raw}`);

  const chunks: string[] = [];
  await providers.groq.chat(
    { model: 'openai/gpt-oss-120b', apiKey: key, messages: [{ role: 'user', content: 'Hi' }] },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['fast']);
  assert.equal(calls[1]?.url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(headerOf(calls[1]?.init, 'authorization'), `Bearer ${raw}`);
  assert.equal(bodyOf(calls[1]?.init).model, 'openai/gpt-oss-120b');
});

test('OpenRouter model parsing marks a model free only when all prices are zero', () => {
  const models: ModelInfo[] = parseOpenRouterModels({
    data: [
      { id: 'openrouter/free', name: 'Free Models Router', pricing: { prompt: '0', completion: '0' } },
      { id: 'z-ai/glm-5.3:free', name: 'GLM 5.3 (free)', pricing: { prompt: '0', completion: '0', request: '0' } },
      { id: 'paid/model', name: 'Paid Model', pricing: { prompt: '0.000001', completion: '0.000002' } },
      { id: 'fee/model', name: 'Request Fee', pricing: { prompt: '0', completion: '0', request: '0.01' } },
      { id: 'openrouter/auto', name: 'Auto Router', pricing: { prompt: '-1', completion: '-1' } },
      { id: 'priced-suffix:free', pricing: { prompt: '-1', completion: '-1' } },
      { id: 'openrouter/free', name: 'Duplicate' },
    ],
  });

  assert.deepEqual(
    models.map((model) => model.id),
    [
      'openrouter/free',
      'z-ai/glm-5.3:free',
      'paid/model',
      'fee/model',
      'openrouter/auto',
      'priced-suffix:free',
    ],
  );
  assert.deepEqual(
    models.filter((model) => model.free).map((model) => model.id),
    ['openrouter/free', 'z-ai/glm-5.3:free'],
  );
  assert.equal(models[0]?.label, 'Free Models Router');
  assert.equal(models[2]?.free, false);
});

test('OpenRouter lists the public catalog without auth and sends the key only for chat', async () => {
  const raw = fakeOpenRouterKey();
  const catalog = {
    data: [
      { id: 'openrouter/free', name: 'Free Models Router', pricing: { prompt: '0', completion: '0' } },
      { id: 'paid/model', name: 'Paid Model', pricing: { prompt: '0.000001', completion: '0.000002' } },
    ],
  };
  const { fetchImpl, calls } = mockFetch((url) => {
    if (url.includes('/models?')) return jsonResponse(catalog);
    return sseResponse(['data: {"choices":[{"delta":{"content":"routed"}}]}\n\ndata: [DONE]\n\n']);
  });
  const providers = createProviders(fetchImpl);
  const key = new Secret(raw);

  const models = await providers.openrouter.listModels({ apiKey: key });
  assert.equal(models.length, 2);
  assert.equal(calls[0]?.url, 'https://openrouter.ai/api/v1/models?endpoints=/api/v1/chat/completions');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), undefined);
  assert.ok(!calls[0]?.url.includes(raw));

  const chunks: string[] = [];
  await providers.openrouter.chat(
    { model: 'openrouter/free', apiKey: key, messages: [{ role: 'user', content: 'Hi' }] },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['routed']);
  assert.equal(calls[1]?.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(headerOf(calls[1]?.init, 'authorization'), `Bearer ${raw}`);
  assert.equal(bodyOf(calls[1]?.init).model, 'openrouter/free');
});

test('OpenAI-style model lists reject unexpected shapes and drop duplicates', () => {
  assert.deepEqual(parseOpenAiStyleModels({ data: [{ id: 'a' }, { id: ' a ' }, { id: 'b' }, { nope: true }] }), [
    { id: 'a' },
    { id: 'b' },
  ]);
  assert.throws(() => parseOpenAiStyleModels({ models: [] }), ProviderError);
});

test('Anthropic streams only text deltas and sends the documented headers and body', async () => {
  const raw = 'sk-ant-api03-' + 'C1d2E3f4G5h6I7j8K9l0M1n2O3p4Q5r6' + '-abcd';
  const key = new Secret(raw);
  const { fetchImpl, calls } = mockFetch(() =>
    sseResponse([
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"private reasoning"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" there"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]),
  );
  const providers = createProviders(fetchImpl);
  const messages = [
    { role: 'user' as const, content: 'Hello' },
    { role: 'assistant' as const, content: 'Hi' },
    { role: 'user' as const, content: 'More' },
  ];
  const chunks: string[] = [];

  await providers.anthropic.chat({ model: 'claude-haiku-5-5', apiKey: key, messages }, (text) => chunks.push(text));

  assert.deepEqual(chunks, ['Hi', ' there']);
  assert.equal(calls[0]?.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(headerOf(calls[0]?.init, 'x-api-key'), raw);
  assert.equal(headerOf(calls[0]?.init, 'anthropic-version'), ANTHROPIC_VERSION);
  assert.equal(ANTHROPIC_VERSION, '2026-10-21');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), undefined);
  assert.ok(!calls[0]?.url.includes(raw));

  const body = bodyOf(calls[0]?.init);
  assert.equal(body.model, 'claude-haiku-5-5');
  assert.equal(body.max_tokens, 16384);
  assert.equal(body.stream, true);
  assert.deepEqual(body.messages, messages);
  assert.ok(!String(calls[0]?.init?.body).includes(raw));
});

test('Anthropic reports stream errors with the key masked and filters retired models', async () => {
  const raw = 'sk-ant-api03-' + 'D2e3F4g5H6i7J8k9L0m1N2o3P4q5R6s7' + '-efgh';
  const { fetchImpl } = mockFetch(() =>
    sseResponse([
      `event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded for ${raw}"}}\n\n`,
    ]),
  );
  const providers = createProviders(fetchImpl);
  await assert.rejects(
    () =>
      providers.anthropic.chat(
        { model: 'claude-haiku-5-5', apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
        () => {},
      ),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'stream');
      assert.ok(!error.message.includes(raw));
      assert.ok(error.message.includes('sk-...efgh'));
      return true;
    },
  );

  assert.deepEqual(
    parseAnthropicModels({
      data: [
        { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', type: 'model' },
        { id: 'claude-old', display_name: 'Old Claude', lifecycle: 'retired' },
      ],
    }),
    [{ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }],
  );
});

test('Anthropic model list uses the official endpoint and headers', async () => {
  const raw = 'sk-ant-api03-' + 'E3f4G5h6I7j8K9l0M1n2O3p4Q5r6S7t8' + '-ijkl';
  const { fetchImpl, calls } = mockFetch(() =>
    jsonResponse({ data: [{ id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }], has_more: false }),
  );
  const provider = createProviders(fetchImpl).anthropic;
  const models = await provider.listModels({ apiKey: new Secret(raw) });
  assert.deepEqual(models, [{ id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }]);
  assert.equal(calls[0]?.url, 'https://api.anthropic.com/v1/models?limit=1000');
  assert.equal(headerOf(calls[0]?.init, 'x-api-key'), raw);
  assert.equal(headerOf(calls[0]?.init, 'anthropic-version'), ANTHROPIC_VERSION);
});

test('Gemini streams answer text only, keeps the key in a header, and maps roles', async () => {
  const raw = fakeGeminiKey();
  const key = new Secret(raw);
  const { fetchImpl, calls } = mockFetch(() =>
    sseResponse([
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"hidden thoughts","thought":true}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":0,"thoughtsTokenCount":3,"totalTokenCount":8}}\n\n',
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hello"},{"text":" Gemini"}]},"finishReason":"STOP"}]}\n\n',
    ]),
  );
  const providers = createProviders(fetchImpl);
  const messages = [
    { role: 'user' as const, content: 'Hi' },
    { role: 'assistant' as const, content: 'Hello' },
    { role: 'user' as const, content: 'Again' },
  ];
  const chunks: string[] = [];

  await providers.gemini.chat({ model: 'models/gemini-3.5-flash-lite', apiKey: key, messages }, (text) =>
    chunks.push(text),
  );

  assert.deepEqual(chunks, ['Hello', ' Gemini']);
  const call = calls[0];
  assert.ok(call);
  assert.equal(
    call.url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse',
  );
  assert.equal(headerOf(call.init, 'x-goog-api-key'), raw);
  assert.equal(headerOf(call.init, 'authorization'), undefined);
  assert.equal(call.init?.redirect, 'manual');
  assert.ok(!call.url.includes(raw));
  assert.ok(!String(call.init?.body).includes(raw));

  const body = bodyOf(call.init);
  assert.deepEqual(body.contents, [
    { role: 'user', parts: [{ text: 'Hi' }] },
    { role: 'model', parts: [{ text: 'Hello' }] },
    { role: 'user', parts: [{ text: 'Again' }] },
  ]);
});

test('Gemini errors and model filtering are safe and drop non-chat models', async () => {
  const raw = fakeGeminiKey('9k8j');
  const { fetchImpl } = mockFetch(() =>
    jsonResponse({ error: { message: `API key not valid: ${raw}` } }, 400),
  );
  const providers = createProviders(fetchImpl);
  await assert.rejects(
    () =>
      providers.gemini.chat(
        { model: 'gemini-3.5-flash-lite', apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
        () => {},
      ),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'auth');
      assert.ok(error.message.includes('AIza...9k8j'));
      assert.ok(!error.message.includes(raw));
      assert.match(error.hint ?? '', /keyhush init/);
      return true;
    },
  );

  assert.deepEqual(
    parseGeminiModels({
      models: [
        { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.5-pro', displayName: 'Gemini 3.5 Pro', supportedGenerationMethods: ['generateContent', 'countTokens'] },
        { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/imagen-4', supportedGenerationMethods: ['predict'] },
        { name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-3.5-flash-lite', displayName: 'Duplicate', supportedGenerationMethods: ['generateContent'] },
      ],
    }),
    [
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' },
      { id: 'gemini-3.5-pro', label: 'Gemini 3.5 Pro' },
    ],
  );
});

test('Ollama streams NDJSON locally and never sends an Authorization header', async () => {
  const { fetchImpl, calls } = mockFetch((url) => {
    if (url.endsWith('/api/chat')) {
      return new Response(
        streamFromChunks([
          '{"message":{"role":"assistant","content":"Hi "},"done":false}\n{"message":{"content":"loc',
          'al"},"done":false}\n{"done":true}\n',
        ]),
        { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
      );
    }
    if (url.endsWith('/api/tags')) {
      return jsonResponse({ models: [{ name: 'gemma4' }, { model: 'gemma4' }, { name: 'qwen3:8b' }] });
    }
    if (url.endsWith('/api/version')) return jsonResponse({ version: '0.12.3' });
    throw new Error(`unexpected URL ${url}`);
  });
  const providers = createProviders(fetchImpl);
  const chunks: string[] = [];

  await providers.ollama.chat(
    { model: 'gemma4', messages: [{ role: 'user', content: 'Hi' }] },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['Hi ', 'local']);
  assert.equal(calls[0]?.url, 'http://localhost:11434/api/chat');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), undefined);
  assert.equal(calls[0]?.init?.redirect, 'manual');
  assert.equal(bodyOf(calls[0]?.init).model, 'gemma4');
  assert.equal(bodyOf(calls[0]?.init).stream, true);

  const models = await providers.ollama.listModels();
  assert.deepEqual(models, [{ id: 'gemma4' }, { id: 'qwen3:8b' }]);
  assert.equal(calls[1]?.url, 'http://localhost:11434/api/tags');
  assert.equal(headerOf(calls[1]?.init, 'authorization'), undefined);

  const status = await checkOllama(fetchImpl);
  assert.deepEqual(status, { running: true, version: '0.12.3' });
  assert.equal(calls[2]?.url, 'http://localhost:11434/api/version');

  assert.deepEqual(parseOllamaTags({ models: [{ name: 'a' }, { name: 'a' }, { model: 'b' }] }), [
    { id: 'a' },
    { id: 'b' },
  ]);
  assert.throws(() => parseOllamaTags({}), ProviderError);
});

test('Ollama not running and missing models produce clear local hints', async () => {
  const refused = Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' }),
  });
  const offline = mockFetch(() => {
    throw refused;
  });
  const offlineProviders = createProviders(offline.fetchImpl);
  await assert.rejects(
    () => offlineProviders.ollama.chat({ model: 'gemma4', messages: [{ role: 'user', content: 'Hi' }] }, () => {}),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'not_running');
      assert.equal(error.message, 'Ollama is not running at http://localhost:11434.');
      assert.match(error.hint ?? '', /ollama serve/);
      return true;
    },
  );
  await assert.rejects(() => offlineProviders.ollama.listModels(), (error: unknown) => {
    assert.ok(error instanceof ProviderError);
    assert.equal(error.kind, 'not_running');
    return true;
  });
  assert.deepEqual(await checkOllama(offline.fetchImpl), { running: false });

  const missing = mockFetch(() => jsonResponse({ error: "model 'nope' not found, try pulling it first" }, 404));
  const missingProviders = createProviders(missing.fetchImpl);
  await assert.rejects(
    () => missingProviders.ollama.chat({ model: 'nope', messages: [{ role: 'user', content: 'Hi' }] }, () => {}),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'missing_model');
      assert.match(error.message, /does not have the model "nope"/);
      assert.match(error.hint ?? '', /ollama pull nope/);
      return true;
    },
  );
});

test('custom endpoints use the configured base URL, are key-optional, and require a base URL', async () => {
  const { fetchImpl, calls } = mockFetch((url) => {
    if (url.endsWith('/models')) return jsonResponse({ data: [{ id: 'local-model' }] });
    return sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n']);
  });
  const providers = createProviders(fetchImpl);

  const chunks: string[] = [];
  await providers.custom.chat(
    {
      model: 'local-model',
      baseUrl: 'http://127.0.0.1:1234/v1',
      messages: [{ role: 'user', content: 'Hi' }],
    },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['ok']);
  assert.equal(calls[0]?.url, 'http://127.0.0.1:1234/v1/chat/completions');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), undefined);

  const customRaw = fakeCustomKey();
  const listed = await providers.custom.listModels({
    baseUrl: 'https://gw.example.com/v1',
    apiKey: new Secret(customRaw),
  });
  assert.deepEqual(listed, [{ id: 'local-model' }]);
  assert.equal(calls[1]?.url, 'https://gw.example.com/v1/models');
  assert.equal(headerOf(calls[1]?.init, 'authorization'), `Bearer ${customRaw}`);

  await assert.rejects(
    () => providers.custom.chat({ model: 'm', messages: [{ role: 'user', content: 'Hi' }] }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'bad_request',
  );
  assert.equal(calls.length, 2);
});

test('OpenAI-compatible providers send image parts and report streamed usage', async () => {
  const raw = fakeOpenAIKey();
  const key = new Secret(raw);
  const { fetchImpl, calls } = mockFetch(() =>
    sseResponse([
      'data: {"choices":[{"delta":{"content":"It is a cat"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":7,"total_tokens":127}}\n\n',
      'data: [DONE]\n\n',
    ]),
  );
  const providers = createProviders(fetchImpl);
  const usage: Array<Record<string, number | undefined>> = [];
  const image = { name: 'cat.png', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' };
  const messages = [{ role: 'user' as const, content: 'What is this?', images: [image] }];

  const chunks: string[] = [];
  await providers.openai.chat(
    {
      model: 'gpt-6-luna',
      apiKey: key,
      messages,
      onUsage: (value) => usage.push({ ...value }),
    },
    (text) => chunks.push(text),
  );

  assert.deepEqual(chunks, ['It is a cat']);
  assert.deepEqual(usage, [{ promptTokens: 120, completionTokens: 7, totalTokens: 127 }]);
  const body = bodyOf(calls[0]?.init);
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.deepEqual(body.messages, [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'What is this?' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
      ],
    },
  ]);
  assert.ok(!String(calls[0]?.init?.body).includes(raw));
});

test('custom OpenAI-compatible endpoints accept images without stream_options', async () => {
  const { fetchImpl, calls } = mockFetch(() =>
    sseResponse(['data: {"choices":[{"delta":{"content":"seen"}}]}\n\ndata: [DONE]\n\n']),
  );
  const providers = createProviders(fetchImpl);
  const chunks: string[] = [];
  await providers.custom.chat(
    {
      model: 'local-vision',
      baseUrl: 'http://127.0.0.1:1234/v1',
      messages: [
        {
          role: 'user',
          content: 'Describe this',
          images: [{ name: 'a.jpg', mimeType: 'image/jpeg', dataBase64: 'AAAA' }],
        },
      ],
    },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['seen']);
  const body = bodyOf(calls[0]?.init);
  assert.equal('stream_options' in body, false);
  assert.deepEqual(body.messages, [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Describe this' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } },
      ],
    },
  ]);
});

test('Anthropic sends image blocks and reports message usage', async () => {
  const raw = 'sk-ant-api03-' + 'F4g5H6i7J8k9L0m1N2o3P4q5R6s7T8u9' + '-mnop';
  const key = new Secret(raw);
  const { fetchImpl, calls } = mockFetch(() =>
    sseResponse([
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":50}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"A cat"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]),
  );
  const providers = createProviders(fetchImpl);
  const usage: Array<Record<string, number | undefined>> = [];
  const chunks: string[] = [];
  await providers.anthropic.chat(
    {
      model: 'claude-haiku-5-5',
      apiKey: key,
      messages: [
        {
          role: 'user',
          content: 'What is this?',
          images: [{ name: 'cat.png', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' }],
        },
      ],
      onUsage: (value) => usage.push({ ...value }),
    },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['A cat']);
  assert.deepEqual(usage, [{ promptTokens: 50 }, { completionTokens: 3 }]);
  const body = bodyOf(calls[0]?.init);
  assert.deepEqual(body.messages, [
    {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
        { type: 'text', text: 'What is this?' },
      ],
    },
  ]);
});

test('Gemini sends inline image data and reports usage metadata', async () => {
  const raw = fakeGeminiKey('8h7g');
  const key = new Secret(raw);
  const { fetchImpl, calls } = mockFetch(() =>
    sseResponse([
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"A dog"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":30,"candidatesTokenCount":2,"totalTokenCount":32}}\n\n',
    ]),
  );
  const providers = createProviders(fetchImpl);
  const usage: Array<Record<string, number | undefined>> = [];
  const chunks: string[] = [];
  await providers.gemini.chat(
    {
      model: 'gemini-3.5-flash-lite',
      apiKey: key,
      messages: [
        {
          role: 'user',
          content: 'What is this?',
          images: [{ name: 'dog.webp', mimeType: 'image/webp', dataBase64: 'UklGRg==' }],
        },
      ],
      onUsage: (value) => usage.push({ ...value }),
    },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['A dog']);
  assert.deepEqual(usage, [{ promptTokens: 30, completionTokens: 2, totalTokens: 32 }]);
  assert.deepEqual(bodyOf(calls[0]?.init).contents, [
    {
      role: 'user',
      parts: [
        { inlineData: { mimeType: 'image/webp', data: 'UklGRg==' } },
        { text: 'What is this?' },
      ],
    },
  ]);
});

test('Ollama sends images as base64 strings and reports done usage', async () => {
  const { fetchImpl, calls } = mockFetch(() =>
    new Response(
      streamFromChunks([
        '{"message":{"role":"assistant","content":"A bird"},"done":false}\n',
        '{"done":true,"prompt_eval_count":22,"eval_count":4}\n',
      ]),
      { status: 200, headers: { 'content-type': 'application/x-ndjson' } },
    ),
  );
  const providers = createProviders(fetchImpl);
  const usage: Array<Record<string, number | undefined>> = [];
  const chunks: string[] = [];
  await providers.ollama.chat(
    {
      model: 'gemma4',
      messages: [
        {
          role: 'user',
          content: 'What is this?',
          images: [{ name: 'bird.png', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' }],
        },
      ],
      onUsage: (value) => usage.push({ ...value }),
    },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['A bird']);
  assert.deepEqual(usage, [{ promptTokens: 22, completionTokens: 4, totalTokens: 26 }]);
  assert.deepEqual(bodyOf(calls[0]?.init).messages, [
    { role: 'user', content: 'What is this?', images: ['iVBORw0KGgo='] },
  ]);
});

test('sendFetch maps a hanging connection to a timeout and caller aborts to a stop error', async () => {
  const hanging: FetchLike = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        { once: true },
      );
    });

  await assert.rejects(
    () => sendFetch(hanging, 'Test', 'https://example.test/v1/chat/completions', {}, undefined, 20),
    (error: unknown) => error instanceof ProviderError && error.kind === 'timeout' && /did not respond within/.test(error.message),
  );

  const controller = new AbortController();
  const aborted = sendFetch(hanging, 'Test', 'https://example.test/v1/chat/completions', {}, controller.signal, 5_000);
  controller.abort();
  await assert.rejects(aborted, (error: unknown) => error instanceof RequestAbortedError);
});
