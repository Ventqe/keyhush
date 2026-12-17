import assert from 'node:assert/strict';
import test from 'node:test';
import { ProviderError } from '../src/errors.js';
import { createProviders } from '../src/providers/index.js';
import { streamFromChunks } from '../src/providers/stream.js';
import type { FetchLike, ProviderId } from '../src/providers/types.js';
import { Secret, maskKey } from '../src/security/secrets.js';
import {
  fakeCerebrasKey,
  fakeDeepSeekKey,
  fakeMistralKey,
  fakeTogetherKey,
  fakeXaiKey,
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

function connectionRefused(port: number): TypeError {
  return Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), { code: 'ECONNREFUSED' }),
  });
}

interface CloudCase {
  id: Exclude<ProviderId, 'openai' | 'anthropic' | 'gemini' | 'groq' | 'openrouter' | 'ollama' | 'lmstudio' | 'llamacpp' | 'custom'>;
  baseUrl: string;
  defaultModel: string;
  key: string;
  streamOptions: boolean;
}

const CLOUD_PROVIDERS: readonly CloudCase[] = [
  {
    id: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    key: fakeDeepSeekKey(),
    streamOptions: true,
  },
  {
    id: 'mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    key: fakeMistralKey(),
    streamOptions: false,
  },
  {
    id: 'xai',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4.7',
    key: fakeXaiKey(),
    streamOptions: true,
  },
  {
    id: 'together',
    baseUrl: 'https://api.together.ai/v1',
    defaultModel: 'MiniMaxAI/MiniMax-M3.1-Flash',
    key: fakeTogetherKey(),
    streamOptions: false,
  },
  {
    id: 'cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'qwen-3.8-27b',
    key: fakeCerebrasKey(),
    streamOptions: true,
  },
];

test('new cloud providers stream SSE deltas with the right endpoint, auth header and body', async () => {
  for (const entry of CLOUD_PROVIDERS) {
    const { fetchImpl, calls } = mockFetch(() =>
      new Response(
        streamFromChunks([
          'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
          ': keep-alive\n\ndata: {"choices":[{"delta":{"content":"Hel',
          'lo"}}]}\n\ndata: {"choices":[{"delta":{"content":" there"}}]}\n\ndata: [DONE]\n\n',
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    const providers = createProviders(fetchImpl);
    const chunks: string[] = [];
    const messages = [
      { role: 'user' as const, content: 'Hi' },
      { role: 'assistant' as const, content: 'Hello' },
      { role: 'user' as const, content: 'Again' },
    ];

    await providers[entry.id].chat(
      { model: entry.defaultModel, apiKey: new Secret(entry.key), messages },
      (text) => chunks.push(text),
    );

    assert.deepEqual(chunks, ['Hello', ' there'], entry.id);
    assert.equal(calls.length, 1, entry.id);
    const call = calls[0];
    assert.ok(call);
    assert.equal(call.url, `${entry.baseUrl}/chat/completions`, entry.id);
    assert.equal(call.init?.method, 'POST', entry.id);
    assert.equal(call.init?.redirect, 'manual', entry.id);
    assert.ok(call.init?.signal, entry.id);
    assert.equal(headerOf(call.init, 'authorization'), `Bearer ${entry.key}`, entry.id);
    assert.equal(headerOf(call.init, 'content-type'), 'application/json', entry.id);

    const body = bodyOf(call.init);
    assert.equal(body.model, entry.defaultModel, entry.id);
    assert.equal(body.stream, true, entry.id);
    assert.deepEqual(body.messages, messages, entry.id);
    if (entry.streamOptions) {
      assert.deepEqual(body.stream_options, { include_usage: true }, entry.id);
    } else {
      assert.equal('stream_options' in body, false, entry.id);
    }
    assert.ok(!String(call.init?.body).includes(entry.key), entry.id);
    assert.ok(!call.url.includes(entry.key), entry.id);
  }
});

test('new cloud providers fail before any network request when the key is missing', async () => {
  const { fetchImpl, calls } = mockFetch(() => sseResponse([]));
  const providers = createProviders(fetchImpl);
  const messages = [{ role: 'user' as const, content: 'Hi' }];

  for (const entry of CLOUD_PROVIDERS) {
    const attempts: Array<() => Promise<unknown>> = [
      () => providers[entry.id].chat({ model: entry.defaultModel, messages }, () => {}),
      () => providers[entry.id].listModels(),
    ];
    for (const attempt of attempts) {
      await assert.rejects(
        attempt,
        (error: unknown) => {
          assert.ok(error instanceof ProviderError, entry.id);
          assert.equal(error.kind, 'auth', entry.id);
          assert.match(error.message, /No API key found/, entry.id);
          return true;
        },
        entry.id,
      );
    }
  }
  assert.equal(calls.length, 0);
});

test('new cloud providers list models from their own /models endpoint with Bearer auth', async () => {
  const { fetchImpl, calls } = mockFetch((url) => {
    if (url === 'https://api.deepseek.com/models') {
      return jsonResponse({
        object: 'list',
        data: [
          { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash' },
          { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
          { id: 'deepseek-flash', name: 'Duplicate' },
        ],
      });
    }
    if (url === 'https://api.cerebras.ai/v1/models') {
      return jsonResponse({
        object: 'list',
        data: [
          { id: 'qwen-3.8-27b' },
          { id: 'gpt-oss-120b' },
          { id: 'inkling-2-small' },
          { id: 'text-embedding-3-small' },
        ],
      });
    }
    throw new Error(`unexpected URL ${url}`);
  });
  const providers = createProviders(fetchImpl);

  const deepseek = await providers.deepseek.listModels({ apiKey: new Secret(fakeDeepSeekKey()) });
  assert.deepEqual(deepseek, [
    { id: 'deepseek-flash', label: 'DeepSeek-V4.1-Flash' },
    { id: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro' },
  ]);
  assert.equal(calls[0]?.url, 'https://api.deepseek.com/models');
  assert.equal(calls[0]?.init?.method, 'GET');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), `Bearer ${fakeDeepSeekKey()}`);

  const cerebras = await providers.cerebras.listModels({ apiKey: new Secret(fakeCerebrasKey()) });
  assert.deepEqual(
    cerebras.map((model) => model.id),
    ['qwen-3.8-27b', 'gpt-oss-120b', 'inkling-2-small'],
  );
  assert.equal(calls[1]?.url, 'https://api.cerebras.ai/v1/models');
  assert.equal(headerOf(calls[1]?.init, 'authorization'), `Bearer ${fakeCerebrasKey()}`);
});

test('Mistral model listing drops non-chat models and keeps display names and aliases', async () => {
  const raw = fakeMistralKey();
  const { fetchImpl, calls } = mockFetch(() =>
    jsonResponse({
      object: 'list',
      data: [
        {
          id: 'mistral-small-4-0-26-03',
          name: 'Mistral Small 4',
          aliases: ['mistral-small-latest', 'mistral-small-2603'],
          capabilities: { completion_chat: true },
        },
        { id: 'mistral-large-4-0', name: 'Mistral Large 4', capabilities: { completion_chat: true } },
        { id: 'mistral-embed-3', name: 'Embedding', capabilities: { completion_chat: false } },
        { id: 'ocr-4-1', name: 'OCR', capabilities: { completion_chat: false } },
        { id: 'voxtral-mini-tts-3', name: 'TTS', capabilities: { completion_chat: true } },
        { id: 'embeddings-extra', name: 'Embeddings' },
        { id: 'mistral-small-4-0-26-03', name: 'Duplicate' },
      ],
    }),
  );
  const provider = createProviders(fetchImpl).mistral;
  const models = await provider.listModels({ apiKey: new Secret(raw) });

  assert.equal(calls[0]?.url, 'https://api.mistral.ai/v1/models');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), `Bearer ${raw}`);
  assert.deepEqual(models, [
    {
      id: 'mistral-small-4-0-26-03',
      label: 'Mistral Small 4',
      aliases: ['mistral-small-latest', 'mistral-small-2603'],
    },
    { id: 'mistral-large-4-0', label: 'Mistral Large 4' },
  ]);
});

test('xAI model listing filters image models and keeps aliases', async () => {
  const raw = fakeXaiKey();
  const { fetchImpl, calls } = mockFetch(() =>
    jsonResponse({
      object: 'list',
      data: [
        { id: 'grok-4.7', aliases: ['grok-latest'], context_length: 500000 },
        { id: 'grok-4.3' },
        { id: 'grok-imagine-image-2.0' },
        { id: 'grok-imagine-video-1.5' },
        { id: 'grok-voice-1' },
        { id: 'grok-4.7', aliases: ['duplicate'] },
      ],
    }),
  );
  const provider = createProviders(fetchImpl).xai;
  const models = await provider.listModels({ apiKey: new Secret(raw) });

  assert.equal(calls[0]?.url, 'https://api.x.ai/v1/models');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), `Bearer ${raw}`);
  assert.deepEqual(models, [
    { id: 'grok-4.7', aliases: ['grok-latest'] },
    { id: 'grok-4.3' },
  ]);
});

test('Together AI model listing accepts { data } and bare arrays and drops non-chat models', async () => {
  const raw = fakeTogetherKey();
  const entries = [
    { id: 'MiniMaxAI/MiniMax-M3.1-Flash', display_name: 'MiniMax M3.1 Flash' },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash' },
    { id: 'text-embedding-3-small' },
    { id: 'black-forest-labs/FLUX.1-schnell' },
    { id: 'MiniMaxAI/MiniMax-M3.1-Flash', display_name: 'Duplicate' },
  ];
  let callCount = 0;
  const { fetchImpl, calls } = mockFetch(() => {
    callCount++;
    return callCount === 1 ? jsonResponse({ object: 'list', data: entries }) : jsonResponse(entries);
  });
  const provider = createProviders(fetchImpl).together;

  const fromObject = await provider.listModels({ apiKey: new Secret(raw) });
  assert.equal(calls[0]?.url, 'https://api.together.ai/v1/models');
  assert.equal(headerOf(calls[0]?.init, 'authorization'), `Bearer ${raw}`);
  assert.deepEqual(fromObject, [
    { id: 'MiniMaxAI/MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash' },
    { id: 'deepseek-ai/DeepSeek-V4.1-Flash' },
  ]);

  const fromArray = await provider.listModels({ apiKey: new Secret(raw) });
  assert.deepEqual(fromArray, fromObject);
  assert.equal(calls[1]?.url, 'https://api.together.ai/v1/models');
});

test('local providers chat and list models with no key and no Authorization header', async () => {
  const cases = [
    {
      id: 'lmstudio' as const,
      baseUrl: 'http://localhost:1234/v1',
      model: 'ibm/granite-4-micro',
      models: [
        { id: 'ibm/granite-4-micro' },
        { id: 'text-embedding-nomic-embed-text-v1.5' },
      ],
    },
    {
      id: 'llamacpp' as const,
      baseUrl: 'http://localhost:8080/v1',
      model: 'Qwen3-8B-Q4_K_M.gguf',
      models: [{ id: 'Qwen3-8B-Q4_K_M.gguf' }],
    },
  ];

  for (const entry of cases) {
    const { fetchImpl, calls } = mockFetch((url) => {
      if (url.endsWith('/models')) return jsonResponse({ object: 'list', data: entry.models });
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"Hi "}}]}\n\ndata: {"choices":[{"delta":{"content":"local"}}]}\n\ndata: [DONE]\n\n',
      ]);
    });
    const providers = createProviders(fetchImpl);
    const chunks: string[] = [];

    await providers[entry.id].chat(
      {
        model: entry.model,
        messages: [{ role: 'user', content: 'Hi' }],
        onUsage: () => {},
      },
      (text) => chunks.push(text),
    );
    assert.deepEqual(chunks, ['Hi ', 'local'], entry.id);
    assert.equal(calls[0]?.url, `${entry.baseUrl}/chat/completions`, entry.id);
    assert.equal(calls[0]?.init?.method, 'POST', entry.id);
    assert.equal(calls[0]?.init?.redirect, 'manual', entry.id);
    assert.equal(headerOf(calls[0]?.init, 'authorization'), undefined, entry.id);
    const body = bodyOf(calls[0]?.init);
    assert.equal(body.model, entry.model, entry.id);
    assert.equal(body.stream, true, entry.id);
    assert.equal('stream_options' in body, false, entry.id);

    const models = await providers[entry.id].listModels();
    assert.deepEqual(
      models.map((model) => model.id),
      entry.models.filter((model) => !model.id.includes('embedding')).map((model) => model.id),
      entry.id,
    );
    assert.equal(calls[1]?.url, `${entry.baseUrl}/models`, entry.id);
    assert.equal(calls[1]?.init?.method, 'GET', entry.id);
    assert.equal(headerOf(calls[1]?.init, 'authorization'), undefined, entry.id);
  }
});

test('local providers give a plain not-running error when nothing listens on their port', async () => {
  for (const entry of [
    {
      id: 'lmstudio' as const,
      port: 1234,
      url: 'http://localhost:1234/v1',
      label: 'LM Studio',
      hint: /Developer tab/,
    },
    {
      id: 'llamacpp' as const,
      port: 8080,
      url: 'http://localhost:8080/v1',
      label: 'llama.cpp',
      hint: /--port 8080/,
    },
  ]) {
    const offline = mockFetch(() => {
      throw connectionRefused(entry.port);
    });
    const providers = createProviders(offline.fetchImpl);

    await assert.rejects(
      () => providers[entry.id].chat({ model: 'local-model', messages: [{ role: 'user', content: 'Hi' }] }, () => {}),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError, entry.id);
        assert.equal(error.kind, 'not_running', entry.id);
        assert.equal(error.message, `${entry.label} is not running at ${entry.url}.`, entry.id);
        assert.match(error.hint ?? '', entry.hint, entry.id);
        return true;
      },
    );
    await assert.rejects(
      () => providers[entry.id].listModels(),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError, entry.id);
        assert.equal(error.kind, 'not_running', entry.id);
        assert.match(error.message, new RegExp(`${entry.label} is not running`), entry.id);
        return true;
      },
    );
  }
});

test('new cloud providers mask the raw key in HTTP and stream errors', async () => {
  for (const entry of CLOUD_PROVIDERS) {
    const { fetchImpl } = mockFetch(() =>
      jsonResponse({ error: { message: `Incorrect API key provided: ${entry.key}. Check your key.` } }, 401),
    );
    const providers = createProviders(fetchImpl);
    await assert.rejects(
      () =>
        providers[entry.id].chat(
          { model: entry.defaultModel, apiKey: new Secret(entry.key), messages: [{ role: 'user', content: 'Hi' }] },
          () => {},
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError, entry.id);
        assert.equal(error.kind, 'auth', entry.id);
        assert.equal(error.status, 401, entry.id);
        assert.ok(error.message.includes(maskKey(entry.key)), entry.id);
        assert.ok(!error.message.includes(entry.key), entry.id);
        assert.match(error.hint ?? '', /keyhush init/, entry.id);
        return true;
      },
    );

    const streamError = mockFetch(() =>
      sseResponse([`data: {"error":{"message":"Rate limit reached for key ${entry.key}"}}\n\n`]),
    );
    const streamProviders = createProviders(streamError.fetchImpl);
    await assert.rejects(
      () =>
        streamProviders[entry.id].chat(
          { model: entry.defaultModel, apiKey: new Secret(entry.key), messages: [{ role: 'user', content: 'Hi' }] },
          () => {},
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError, entry.id);
        assert.equal(error.kind, 'stream', entry.id);
        assert.ok(error.message.includes(maskKey(entry.key)), entry.id);
        assert.ok(!error.message.includes(entry.key), entry.id);
        return true;
      },
    );
  }
});

test('streamed usage chunks are reported for new cloud providers', async () => {
  const { fetchImpl } = mockFetch(() =>
    sseResponse([
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":18,"completion_tokens":3,"total_tokens":21}}\n\n',
      'data: [DONE]\n\n',
    ]),
  );
  const providers = createProviders(fetchImpl);
  const usage: Array<Record<string, number | undefined>> = [];
  const chunks: string[] = [];

  await providers.xai.chat(
    {
      model: 'grok-4.7',
      apiKey: new Secret(fakeXaiKey()),
      messages: [{ role: 'user', content: 'Hi' }],
      onUsage: (value) => usage.push({ ...value }),
    },
    (text) => chunks.push(text),
  );

  assert.deepEqual(chunks, ['Hi']);
  assert.deepEqual(usage, [{ promptTokens: 18, completionTokens: 3, totalTokens: 21 }]);
});
