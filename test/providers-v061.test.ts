import assert from 'node:assert/strict';
import test from 'node:test';
import { ProviderError } from '../src/errors.js';
import { parseCohereModels } from '../src/providers/cohere.js';
import { createProviders } from '../src/providers/index.js';
import { parseFireworksModels, parseQwenModels } from '../src/providers/openai-compatible.js';
import { streamFromChunks } from '../src/providers/stream.js';
import type { FetchLike, ModelInfo, ProviderId } from '../src/providers/types.js';
import { Secret, maskKey } from '../src/security/secrets.js';

type NewProviderId =
  | 'perplexity'
  | 'cohere'
  | 'qwen'
  | 'fireworks'
  | 'deepinfra'
  | 'novita'
  | 'hyperbolic'
  | 'sambanova'
  | 'nvidia'
  | 'zai'
  | 'moonshot'
  | 'minimax'
  | 'siliconflow';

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

/** Fake keys are built at runtime so no complete fake key string sits in a source file. */
function fakeKey(id: string): string {
  return ['test', id, 'A1b2C3d4E5f6G7h8I9j0K1l2', 'q7w8'].join('-');
}

interface CompatCase {
  id: Exclude<NewProviderId, 'cohere'>;
  baseUrl: string;
  defaultModel: string;
  streamOptions: boolean;
}

const COMPAT_CASES: readonly CompatCase[] = [
  {
    id: 'perplexity',
    baseUrl: 'https://api.perplexity.ai/orchestrator/v1',
    defaultModel: 'perplexity/sonar',
    streamOptions: true,
  },
  {
    id: 'qwen',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen4-max',
    streamOptions: true,
  },
  {
    id: 'fireworks',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/glm-5p3-flash',
    streamOptions: true,
  },
  {
    id: 'deepinfra',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    defaultModel: 'deepseek-ai/DeepSeek-V4-Flash-0731',
    streamOptions: true,
  },
  {
    id: 'novita',
    baseUrl: 'https://api.novita.ai/openai/v1',
    defaultModel: 'deepseek/deepseek-v4.1-flash',
    streamOptions: true,
  },
  {
    id: 'hyperbolic',
    baseUrl: 'https://api.hyperbolic.ai/inference/v1',
    defaultModel: 'glm-5.3-flash',
    streamOptions: true,
  },
  {
    id: 'sambanova',
    baseUrl: 'https://api.sambanova.ai/v1',
    defaultModel: 'MiniMax-M3.1-Flash',
    streamOptions: true,
  },
  {
    id: 'nvidia',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    streamOptions: false,
  },
  {
    id: 'zai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    defaultModel: 'glm-5.4',
    streamOptions: false,
  },
  {
    id: 'moonshot',
    baseUrl: 'https://api.moonshot.ai/v1',
    defaultModel: 'kimi-k3.1-pro',
    streamOptions: true,
  },
  {
    id: 'minimax',
    baseUrl: 'https://api.minimax.io/v1',
    defaultModel: 'MiniMax-M4',
    streamOptions: true,
  },
  {
    id: 'siliconflow',
    baseUrl: 'https://api.siliconflow.com/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V4-Flash',
    streamOptions: false,
  },
];

const COHERE_MODEL = 'command-a-plus-05-2026';

const ALL_NEW_IDS: readonly NewProviderId[] = [...COMPAT_CASES.map((entry) => entry.id), 'cohere'];

interface ModelCase {
  id: NewProviderId;
  url: string;
  response: unknown;
  expected: ModelInfo[];
}

const MODEL_CASES: readonly ModelCase[] = [
  {
    id: 'perplexity',
    url: 'https://api.perplexity.ai/orchestrator/v1/models',
    response: {
      object: 'list',
      data: [{ id: 'perplexity/sonar' }, { id: 'perplexity/hydra-1-flash' }, { id: 'perplexity/sonar' }],
    },
    expected: [{ id: 'perplexity/sonar' }, { id: 'perplexity/hydra-1-flash' }],
  },
  {
    id: 'cohere',
    url: 'https://api.cohere.com/v1/models?page_size=100&endpoint=chat',
    response: {
      models: [
        { name: 'command-a-plus-05-2026', endpoints: ['chat'], is_deprecated: false },
        { name: 'command-a-03-2025', endpoints: ['chat'] },
        { name: 'embed-v4', endpoints: ['embed'] },
        { name: 'old-chat-model', endpoints: ['chat'], is_deprecated: true },
        { name: 'command-a-03-2025', endpoints: ['chat'] },
      ],
    },
    expected: [{ id: 'command-a-plus-05-2026' }, { id: 'command-a-03-2025' }],
  },
  {
    id: 'qwen',
    url: 'https://dashscope-intl.aliyuncs.com/api/v1/models',
    response: {
      output: {
        models: [
          { model: 'qwen4-max', name: 'Qwen4 Max', inference_metadata: { response_modality: ['Text'] } },
          { model: 'qwen3.8-max', name: 'Qwen3.8 Max' },
          { model: 'wan2.6-t2v', name: 'Wan Video', inference_metadata: { response_modality: ['Video'] } },
          { model: 'qwen3-embedding-8b', name: 'Embedding', inference_metadata: { response_modality: ['Text'] } },
          { model: 'qwen4-max', name: 'Duplicate' },
        ],
      },
    },
    expected: [
      { id: 'qwen4-max', label: 'Qwen4 Max' },
      { id: 'qwen3.8-max', label: 'Qwen3.8 Max' },
    ],
  },
  {
    id: 'fireworks',
    url: 'https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless%3Dtrue&pageSize=200',
    response: {
      models: [
        { name: 'accounts/fireworks/models/glm-5p3-flash', displayName: 'GLM 5.3 Flash', supportsServerless: true },
        { name: 'accounts/fireworks/models/deepseek-v4p1-flash-1017', supportsServerless: true },
        { name: 'accounts/fireworks/models/text-embedding-3', supportsServerless: true },
        { name: 'accounts/fireworks/models/dedicated-only', supportsServerless: false },
        { name: 'accounts/fireworks/models/glm-5p3-flash', displayName: 'Duplicate', supportsServerless: true },
      ],
    },
    expected: [
      { id: 'accounts/fireworks/models/glm-5p3-flash', label: 'GLM 5.3 Flash' },
      { id: 'accounts/fireworks/models/deepseek-v4p1-flash-1017' },
    ],
  },
  {
    id: 'deepinfra',
    url: 'https://api.deepinfra.com/v1/openai/models',
    response: {
      object: 'list',
      data: [
        { id: 'deepseek-ai/DeepSeek-V4-Flash-0731' },
        { id: 'black-forest-labs/FLUX.1-schnell' },
        { id: 'deepseek-ai/DeepSeek-V4-Flash-0731' },
        { id: 'BAAI/bge-m3' },
      ],
    },
    expected: [{ id: 'deepseek-ai/DeepSeek-V4-Flash-0731' }],
  },
  {
    id: 'novita',
    url: 'https://api.novita.ai/openai/v1/models',
    response: {
      data: [
        { id: 'deepseek/deepseek-v4.1-flash', title: 'DeepSeek V4.1 Flash' },
        { id: 'stabilityai/stable-diffusion-3.5', title: 'Stable Diffusion' },
        { id: 'deepseek/deepseek-v4.1-flash', title: 'Duplicate' },
      ],
    },
    expected: [{ id: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' }],
  },
  {
    id: 'hyperbolic',
    url: 'https://api.hyperbolic.ai/inference/v1/models',
    response: {
      object: 'list',
      data: [
        { id: 'glm-5.3-flash' },
        { id: 'deepseek-v4.1-flash' },
        { id: 'glm-5.3-flash' },
        { id: 'whisper-large-v3' },
      ],
    },
    expected: [{ id: 'glm-5.3-flash' }, { id: 'deepseek-v4.1-flash' }],
  },
  {
    id: 'sambanova',
    url: 'https://api.sambanova.ai/v1/models',
    response: {
      object: 'list',
      data: [
        { id: 'MiniMax-M3.1-Flash' },
        { id: 'GLM-5.3' },
        { id: 'gpt-oss-120b' },
        { id: 'MiniMax-M3.1-Flash' },
      ],
    },
    expected: [{ id: 'MiniMax-M3.1-Flash' }, { id: 'GLM-5.3' }, { id: 'gpt-oss-120b' }],
  },
  {
    id: 'nvidia',
    url: 'https://integrate.api.nvidia.com/v1/models',
    response: {
      object: 'list',
      data: [
        { id: 'nvidia/nemotron-3-ultra-550b-a55b' },
        { id: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
        { id: 'nvidia/nv-embedqa-e5-v5' },
        { id: 'nvidia/llama-3.1-nemoguard-8b-content-safety' },
      ],
    },
    expected: [
      { id: 'nvidia/nemotron-3-ultra-550b-a55b' },
      { id: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
    ],
  },
  {
    id: 'zai',
    url: 'https://api.z.ai/api/paas/v4/models',
    response: {
      object: 'list',
      data: [{ id: 'glm-5.4' }, { id: 'glm-5.3-flash' }, { id: 'glm-5.4' }],
    },
    expected: [{ id: 'glm-5.4' }, { id: 'glm-5.3-flash' }],
  },
  {
    id: 'moonshot',
    url: 'https://api.moonshot.ai/v1/models',
    response: {
      object: 'list',
      data: [{ id: 'kimi-k3.1-pro' }, { id: 'kimi-k3' }, { id: 'moonshot-v1-embedding' }],
    },
    expected: [{ id: 'kimi-k3.1-pro' }, { id: 'kimi-k3' }],
  },
  {
    id: 'minimax',
    url: 'https://api.minimax.io/v1/models',
    response: {
      object: 'list',
      data: [{ id: 'MiniMax-M4' }, { id: 'MiniMax-M3.1-Flash' }, { id: 'MiniMax-M4' }],
    },
    expected: [{ id: 'MiniMax-M4' }, { id: 'MiniMax-M3.1-Flash' }],
  },
  {
    id: 'siliconflow',
    url: 'https://api.siliconflow.com/v1/models?sub_type=chat',
    response: {
      object: 'list',
      data: [
        { id: 'deepseek-ai/DeepSeek-V4-Flash' },
        { id: 'Qwen/Qwen3-8B' },
        { id: 'BAAI/bge-reranker' },
      ],
    },
    expected: [{ id: 'deepseek-ai/DeepSeek-V4-Flash' }, { id: 'Qwen/Qwen3-8B' }],
  },
];

test('new OpenAI-compatible cloud providers stream SSE deltas with the right endpoint, auth header and body', async () => {
  for (const entry of COMPAT_CASES) {
    const raw = fakeKey(entry.id);
    const { fetchImpl, calls } = mockFetch(() =>
      sseResponse([
        'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
        ': keep-alive\n\ndata: {"choices":[{"delta":{"content":"Hel',
        'lo"}}]}\n\ndata: {"choices":[{"delta":{"content":" there"}}]}\n\ndata: [DONE]\n\n',
      ]),
    );
    const providers = createProviders(fetchImpl);
    const chunks: string[] = [];
    const messages = [
      { role: 'user' as const, content: 'Hi' },
      { role: 'assistant' as const, content: 'Hello' },
      { role: 'user' as const, content: 'Again' },
    ];

    await providers[entry.id].chat(
      { model: entry.defaultModel, apiKey: new Secret(raw), messages },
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
    assert.equal(headerOf(call.init, 'authorization'), `Bearer ${raw}`, entry.id);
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
    assert.ok(!String(call.init?.body).includes(raw), entry.id);
    assert.ok(!call.url.includes(raw), entry.id);
  }
});

test('Cohere v2 chat adapter streams content deltas, reports usage and sends the right request', async () => {
  const raw = fakeKey('cohere');
  const { fetchImpl, calls } = mockFetch(() =>
    sseResponse([
      'event: message-start\ndata: {"type":"message-start","delta":{"message":{"role":"assistant"}}}\n\n',
      'event: content-start\ndata: {"type":"content-start","delta":{"message":{"content":{"text":"","type":"text"}}}}\n\n',
      'event: content-delta\ndata: {"type":"content-delta","delta":{"message":{"content":{"text":"Hel"}}}}\n\n',
      'event: citation-start\ndata: {"type":"citation-start","delta":{"message":{"citations":{"start":0}}}}\n\n',
      'event: content-delta\ndata: {"type":"content-delta","delta":{"message":{"content":{"text":"lo"}}}}\n\n',
      'event: content-end\ndata: {"type":"content-end"}\n\n',
      'event: message-end\ndata: {"type":"message-end","delta":{"usage":{"tokens":{"input_tokens":5,"output_tokens":2}}}}\n\n',
    ]),
  );
  const providers = createProviders(fetchImpl);
  const chunks: string[] = [];
  const usage: Array<Record<string, number | undefined>> = [];
  const messages = [{ role: 'user' as const, content: 'Hi' }];

  await providers.cohere.chat(
    {
      model: COHERE_MODEL,
      apiKey: new Secret(raw),
      messages,
      onUsage: (value) => usage.push({ ...value }),
    },
    (text) => chunks.push(text),
  );

  assert.deepEqual(chunks, ['Hel', 'lo']);
  assert.deepEqual(usage, [{ promptTokens: 5, completionTokens: 2, totalTokens: 7 }]);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, 'https://api.cohere.com/v2/chat');
  assert.equal(call.init?.method, 'POST');
  assert.equal(call.init?.redirect, 'manual');
  assert.ok(call.init?.signal);
  assert.equal(headerOf(call.init, 'authorization'), `Bearer ${raw}`);
  assert.equal(headerOf(call.init, 'content-type'), 'application/json');
  const body = bodyOf(call.init);
  assert.equal(body.model, COHERE_MODEL);
  assert.equal(body.stream, true);
  assert.deepEqual(body.messages, messages);
  assert.equal('stream_options' in body, false);
  assert.ok(!String(call.init?.body).includes(raw));
});

test('new cloud providers fail before any network request when the key is missing', async () => {
  const { fetchImpl, calls } = mockFetch(() => sseResponse([]));
  const providers = createProviders(fetchImpl);
  const messages = [{ role: 'user' as const, content: 'Hi' }];

  for (const id of ALL_NEW_IDS) {
    const model = id === 'cohere' ? COHERE_MODEL : COMPAT_CASES.find((entry) => entry.id === id)?.defaultModel ?? '';
    const attempts: Array<() => Promise<unknown>> = [
      () => providers[id].chat({ model, messages }, () => {}),
      () => providers[id].listModels(),
    ];
    for (const attempt of attempts) {
      await assert.rejects(
        attempt,
        (error: unknown) => {
          assert.ok(error instanceof ProviderError, id);
          assert.equal(error.kind, 'auth', id);
          assert.match(error.message, /No API key found/, id);
          return true;
        },
        id,
      );
    }
  }
  assert.equal(calls.length, 0);
});

test('new cloud providers mask the raw key in HTTP and stream errors', async () => {
  for (const id of ALL_NEW_IDS) {
    const raw = fakeKey(id);
    const model = id === 'cohere' ? COHERE_MODEL : COMPAT_CASES.find((entry) => entry.id === id)?.defaultModel ?? '';
    const { fetchImpl } = mockFetch(() =>
      jsonResponse({ error: { message: `Incorrect API key provided: ${raw}. Check your key.` } }, 401),
    );
    const providers = createProviders(fetchImpl);
    await assert.rejects(
      () =>
        providers[id].chat(
          { model, apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
          () => {},
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError, id);
        assert.equal(error.kind, 'auth', id);
        assert.equal(error.status, 401, id);
        assert.ok(error.message.includes(maskKey(raw)), id);
        assert.ok(!error.message.includes(raw), id);
        assert.match(error.hint ?? '', /keyhush init/, id);
        return true;
      },
      id,
    );

    const streamChunk =
      id === 'cohere'
        ? `event: error\ndata: {"type":"error","message":"Rate limit reached for key ${raw}"}\n\n`
        : `data: {"error":{"message":"Rate limit reached for key ${raw}"}}\n\n`;
    const streamError = mockFetch(() => sseResponse([streamChunk]));
    const streamProviders = createProviders(streamError.fetchImpl);
    await assert.rejects(
      () =>
        streamProviders[id].chat(
          { model, apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
          () => {},
        ),
      (error: unknown) => {
        assert.ok(error instanceof ProviderError, id);
        assert.equal(error.kind, 'stream', id);
        assert.ok(error.message.includes(maskKey(raw)), id);
        assert.ok(!error.message.includes(raw), id);
        return true;
      },
      id,
    );
  }
});

test('streamed usage chunks are reported for every new OpenAI-compatible provider', async () => {
  for (const entry of COMPAT_CASES) {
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

    await providers[entry.id].chat(
      {
        model: entry.defaultModel,
        apiKey: new Secret(fakeKey(entry.id)),
        messages: [{ role: 'user', content: 'Hi' }],
        onUsage: (value) => usage.push({ ...value }),
      },
      (text) => chunks.push(text),
    );

    assert.deepEqual(chunks, ['Hi'], entry.id);
    assert.deepEqual(usage, [{ promptTokens: 18, completionTokens: 3, totalTokens: 21 }], entry.id);
  }
});

test('new cloud providers list models from their documented endpoints with Bearer auth', async () => {
  for (const entry of MODEL_CASES) {
    const raw = fakeKey(entry.id);
    const { fetchImpl, calls } = mockFetch((url) => {
      assert.equal(url, entry.url, entry.id);
      return jsonResponse(entry.response);
    });
    const providers = createProviders(fetchImpl);
    const models = await providers[entry.id].listModels({ apiKey: new Secret(raw) });

    assert.deepEqual(models, entry.expected, entry.id);
    assert.equal(calls.length, 1, entry.id);
    const call = calls[0];
    assert.ok(call);
    assert.equal(call.url, entry.url, entry.id);
    assert.equal(call.init?.method, 'GET', entry.id);
    assert.equal(call.init?.redirect, 'manual', entry.id);
    assert.ok(call.init?.signal, entry.id);
    assert.equal(headerOf(call.init, 'authorization'), `Bearer ${raw}`, entry.id);
    assert.equal(headerOf(call.init, 'accept'), 'application/json', entry.id);
    assert.ok(!call.url.includes(raw), entry.id);
  }
});

test('model-list parsers reject unexpected shapes', () => {
  assert.throws(() => parseCohereModels({ data: [] }), ProviderError);
  assert.throws(() => parseFireworksModels({ object: 'list' }), ProviderError);
  assert.throws(() => parseQwenModels({ models: [] }), ProviderError);
});

test('Fireworks and Qwen parsers also accept an OpenAI-style data list with full filtering', () => {
  const fireworks = parseFireworksModels({
    data: [
      { id: 'accounts/fireworks/models/glm-5p3-flash', displayName: 'GLM 5.3 Flash' },
      { id: 'accounts/fireworks/models/text-embedding-3' },
    ],
  });
  assert.deepEqual(fireworks, [{ id: 'accounts/fireworks/models/glm-5p3-flash', label: 'GLM 5.3 Flash' }]);

  const qwen = parseQwenModels({
    data: [
      { id: 'qwen4-max', name: 'Qwen4 Max' },
      { id: 'wan-video-model', name: 'Video' },
      { id: 'qwen3-embedding-8b', name: 'Embedding' },
    ],
  });
  assert.deepEqual(qwen, [{ id: 'qwen4-max', label: 'Qwen4 Max' }]);
});

test('Cohere adapter handles a non-SSE JSON reply with content and usage', async () => {
  const raw = fakeKey('cohere');
  const { fetchImpl, calls } = mockFetch(() =>
    jsonResponse({
      message: { content: [{ type: 'text', text: 'Hi ' }, { type: 'text', text: 'there' }] },
      usage: { tokens: { input_tokens: 4, output_tokens: 2 } },
    }),
  );
  const providers = createProviders(fetchImpl);
  const chunks: string[] = [];
  const usage: Array<Record<string, number | undefined>> = [];

  await providers.cohere.chat(
    {
      model: COHERE_MODEL,
      apiKey: new Secret(raw),
      messages: [{ role: 'user', content: 'Hi' }],
      onUsage: (value) => usage.push({ ...value }),
    },
    (text) => chunks.push(text),
  );

  assert.deepEqual(chunks, ['Hi there']);
  assert.deepEqual(usage, [{ promptTokens: 4, completionTokens: 2, totalTokens: 6 }]);
  assert.equal(calls[0]?.url, 'https://api.cohere.com/v2/chat');
});

test('Cohere adapter ignores unknown events and reports malformed stream events safely', async () => {
  const raw = fakeKey('cohere');
  const ignored = mockFetch(() =>
    sseResponse([
      'event: content-start\ndata: {"type":"content-start","delta":{"message":{"content":{"text":""}}}}\n\n',
      'event: something-new\ndata: {"type":"something-new","delta":{"meta":1}}\n\n',
      'event: content-delta\ndata: {"type":"content-delta","delta":{"message":{"content":{"text":"ok"}}}}\n\n',
      'event: message-end\ndata: {"type":"message-end","delta":{"usage":{"tokens":{"input_tokens":1,"output_tokens":1}}}}\n\n',
    ]),
  );
  const chunks: string[] = [];
  await createProviders(ignored.fetchImpl).cohere.chat(
    { model: COHERE_MODEL, apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['ok']);

  const malformed = mockFetch(() => sseResponse(['event: content-delta\ndata: not-json\n\n']));
  await assert.rejects(
    () =>
      createProviders(malformed.fetchImpl).cohere.chat(
        { model: COHERE_MODEL, apiKey: new Secret(raw), messages: [{ role: 'user', content: 'Hi' }] },
        () => {},
      ),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'stream');
      assert.match(error.message, /could not read/);
      assert.ok(!error.message.includes(raw));
      return true;
    },
  );
});

test('Cohere stream hardening requires message-end, maps MAX_TOKENS and accepts text/plain JSON', async () => {
  const raw = fakeKey('cohere');
  const message = [{ role: 'user' as const, content: 'Hi' }];
  const delta = 'event: content-delta\ndata: {"type":"content-delta","delta":{"message":{"content":{"text":"part"}}}}\n\n';

  const cut = mockFetch(() => sseResponse([delta]));
  await assert.rejects(
    () => createProviders(cut.fetchImpl).cohere.chat({ model: COHERE_MODEL, apiKey: new Secret(raw), messages: message }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'interrupted',
  );

  const truncated = mockFetch(() =>
    sseResponse([
      delta,
      'event: message-end\ndata: {"type":"message-end","delta":{"finish_reason":"MAX_TOKENS"}}\n\n',
    ]),
  );
  const chunks: string[] = [];
  await assert.rejects(
    () =>
      createProviders(truncated.fetchImpl).cohere.chat(
        { model: COHERE_MODEL, apiKey: new Secret(raw), messages: message },
        (text) => chunks.push(text),
      ),
    (error: unknown) => error instanceof ProviderError && error.kind === 'truncated',
  );
  assert.deepEqual(chunks, ['part']);

  const plain = mockFetch(
    () =>
      new Response(
        JSON.stringify({
          message: { content: [{ type: 'text', text: 'plain json' }] },
          finish_reason: 'COMPLETE',
          usage: { tokens: { input_tokens: 3, output_tokens: 2 } },
        }),
        { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } },
      ),
  );
  const plainChunks: string[] = [];
  await createProviders(plain.fetchImpl).cohere.chat(
    { model: COHERE_MODEL, apiKey: new Secret(raw), messages: message },
    (text) => plainChunks.push(text),
  );
  assert.deepEqual(plainChunks, ['plain json']);

  const encoder = new TextEncoder();
  const hanging = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('event: content-delta\ndata: {"type":"content-delta","delta":{"message":{"content":{"text":"slow"}}}}\n\n'));
    },
  });
  const idle = mockFetch(() => new Response(hanging, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
  await assert.rejects(
    () =>
      createProviders(idle.fetchImpl).cohere.chat(
        { model: COHERE_MODEL, apiKey: new Secret(raw), messages: message, idleTimeoutMs: 25 },
        () => {},
      ),
    (error: unknown) => error instanceof ProviderError && error.kind === 'timeout',
  );
});
