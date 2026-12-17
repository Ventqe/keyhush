import assert from 'node:assert/strict';
import test from 'node:test';
import { ProviderError, describeError } from '../src/errors.js';
import { validateCustomBaseUrl } from '../src/providers/catalog.js';
import {
  buildHttpError,
  classifyHttpError,
  extractErrorDetail,
  parseRetryAfter,
  readTextLimited,
  sendFetch,
  sendFetchWithRetry,
} from '../src/providers/http.js';
import { createProviders } from '../src/providers/index.js';
import { readSse, streamFromChunks } from '../src/providers/stream.js';
import type { FetchLike } from '../src/providers/types.js';
import { Secret } from '../src/security/secrets.js';
import { fakeAnthropicKey, fakeGeminiKey, fakeGroqKey, fakeOpenAIKey } from './helpers.js';

function mockFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    return await handler(url, init);
  };
  return { fetchImpl, calls };
}

function sseResponse(chunks: readonly string[], status = 200, headers: Record<string, string> = {}): Response {
  return new Response(streamFromChunks(chunks), {
    status,
    headers: { 'content-type': 'text/event-stream', ...headers },
  });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const userMessage = [{ role: 'user' as const, content: 'Hi' }];

test('readSse and readTextLimited idle out, cancel the reader and report a clear timeout', async () => {
  const encoder = new TextEncoder();
  let sseCancelled = false;
  const hangingSse = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
    },
    cancel() {
      sseCancelled = true;
    },
  });

  const events: string[] = [];
  let sseError: unknown;
  try {
    for await (const event of readSse(hangingSse, { idleTimeoutMs: 25, providerLabel: 'Test' })) {
      events.push(event.data);
    }
  } catch (error) {
    sseError = error;
  }
  assert.deepEqual(events, ['{"choices":[{"delta":{"content":"hi"}}]}']);
  assert.ok(sseError instanceof ProviderError);
  assert.equal(sseError.kind, 'timeout');
  assert.match(sseError.message, /stopped sending data/);
  assert.equal(sseCancelled, true);

  let textCancelled = false;
  const hangingText = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"partial":'));
    },
    cancel() {
      textCancelled = true;
    },
  });
  await assert.rejects(
    () =>
      readTextLimited(new Response(hangingText), 1000, {
        idleTimeoutMs: 25,
        providerLabel: 'Test',
      }),
    (error: unknown) =>
      error instanceof ProviderError && error.kind === 'timeout' && /stopped sending data/.test(error.message),
  );
  assert.equal(textCancelled, true);
});

test('idle timeout resets on each chunk and applies to provider streams', async () => {
  const encoder = new TextEncoder();
  let cancelled = false;
  const slowButActive = new ReadableStream<Uint8Array>({
    start(controller) {
      let count = 0;
      const tick = () => {
        count++;
        if (count <= 3) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n'));
          setTimeout(tick, 15);
        } else {
          controller.close();
        }
      };
      tick();
    },
    cancel() {
      cancelled = true;
    },
  });
  const events: string[] = [];
  for await (const event of readSse(slowButActive, { idleTimeoutMs: 60, providerLabel: 'Test' })) {
    events.push(event.data);
  }
  assert.equal(events.length, 3);
  assert.equal(cancelled, false);

  let providerCancelled = false;
  const hangBody = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'));
    },
    cancel() {
      providerCancelled = true;
    },
  });
  const provider = createProviders(async () =>
    new Response(hangBody, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
  ).openai;
  await assert.rejects(
    () =>
      provider.chat(
        { model: 'gpt-6-luna', apiKey: new Secret(fakeOpenAIKey()), messages: userMessage, idleTimeoutMs: 25 },
        () => {},
      ),
    (error: unknown) => error instanceof ProviderError && error.kind === 'timeout',
  );
  assert.equal(providerCancelled, true);
});

test('OpenAI-compatible streams require [DONE] and map length and content_filter stop reasons', async () => {
  const key = new Secret(fakeOpenAIKey());
  const missingDone = createProviders(async () =>
    sseResponse(['data: {"choices":[{"delta":{"content":"cut"}}]}\n\n']),
  ).openai;
  const chunks: string[] = [];
  await assert.rejects(
    () => missingDone.chat({ model: 'gpt-6-luna', apiKey: key, messages: userMessage }, (text) => chunks.push(text)),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'interrupted');
      const info = describeError(error);
      assert.match(info.message, /connection closed before the reply finished/);
      return true;
    },
  );
  assert.deepEqual(chunks, ['cut']);

  const length = createProviders(async () =>
    sseResponse([
      'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n',
      'data: [DONE]\n\n',
    ]),
  ).openai;
  await assert.rejects(
    () => length.chat({ model: 'gpt-6-luna', apiKey: key, messages: userMessage }, () => {}),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'truncated');
      const info = describeError(error);
      assert.match(info.message, /output limit/);
      assert.match(info.message, /shorter answer/);
      return true;
    },
  );

  const filtered = createProviders(async () =>
    sseResponse([
      'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":"content_filter"}]}\n\n',
      'data: [DONE]\n\n',
    ]),
  ).openai;
  await assert.rejects(
    () => filtered.chat({ model: 'gpt-6-luna', apiKey: key, messages: userMessage }, () => {}),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'blocked');
      assert.match(describeError(error).message, /blocked the reply/);
      return true;
    },
  );
});

test('non-SSE JSON replies with a text/plain content type are accepted', async () => {
  const key = new Secret(fakeOpenAIKey());
  const { fetchImpl } = mockFetch(
    () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'plain json reply' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
        }),
        { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } },
      ),
  );
  const chunks: string[] = [];
  const usage: Array<Record<string, number | undefined>> = [];
  await createProviders(fetchImpl).openai.chat(
    { model: 'gpt-6-luna', apiKey: key, messages: userMessage, onUsage: (value) => usage.push({ ...value }) },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['plain json reply']);
  assert.deepEqual(usage, [{ promptTokens: 7, completionTokens: 3, totalTokens: 10 }]);
});

test('Anthropic requires message_stop and handles max_tokens, refusal and thinking deltas', async () => {
  const key = new Secret(fakeAnthropicKey());
  const missingStop = createProviders(async () =>
    sseResponse([
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"cut"}}\n\n',
    ]),
  ).anthropic;
  await assert.rejects(
    () => missingStop.chat({ model: 'claude-haiku-5-5', apiKey: key, messages: userMessage }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'interrupted',
  );

  const maxTokens = createProviders(async () =>
    sseResponse([
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"secret"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"signature_delta","signature":"sig"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"partial"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":9}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]),
  ).anthropic;
  const chunks: string[] = [];
  await assert.rejects(
    () => maxTokens.chat({ model: 'claude-haiku-5-5', apiKey: key, messages: userMessage }, (text) => chunks.push(text)),
    (error: unknown) => error instanceof ProviderError && error.kind === 'truncated',
  );
  assert.deepEqual(chunks, ['partial']);

  const refusal = createProviders(async () =>
    sseResponse([
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"refusal"},"usage":{"output_tokens":1}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]),
  ).anthropic;
  await assert.rejects(
    () => refusal.chat({ model: 'claude-haiku-5-5', apiKey: key, messages: userMessage }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'blocked',
  );
});

test('Gemini requires a finish reason or [DONE] and adds thinking tokens to usage', async () => {
  const key = new Secret(fakeGeminiKey());
  const missingEnd = createProviders(async () =>
    sseResponse([
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"cut"}]}}]}\n\n',
    ]),
  ).gemini;
  await assert.rejects(
    () => missingEnd.chat({ model: 'gemini-3.5-flash-lite', apiKey: key, messages: userMessage }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'interrupted',
  );

  const doneMarker = createProviders(async () =>
    sseResponse([
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]}}]}\n\n',
      'data: [DONE]\n\n',
    ]),
  ).gemini;
  const chunks: string[] = [];
  await doneMarker.chat({ model: 'gemini-3.5-flash-lite', apiKey: key, messages: userMessage }, (text) =>
    chunks.push(text),
  );
  assert.deepEqual(chunks, ['ok']);

  const thinking = createProviders(async () =>
    sseResponse([
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"answer"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":5,"thoughtsTokenCount":12,"totalTokenCount":117}}\n\n',
    ]),
  ).gemini;
  const usage: Array<Record<string, number | undefined>> = [];
  await thinking.chat(
    { model: 'gemini-3.5-flash-lite', apiKey: key, messages: userMessage, onUsage: (value) => usage.push({ ...value }) },
    () => {},
  );
  assert.deepEqual(usage, [{ promptTokens: 100, completionTokens: 17, totalTokens: 117 }]);

  const maxTokens = createProviders(async () =>
    sseResponse([
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"partial"}]},"finishReason":"MAX_TOKENS"}]}\n\n',
    ]),
  ).gemini;
  await assert.rejects(
    () => maxTokens.chat({ model: 'gemini-3.5-flash-lite', apiKey: key, messages: userMessage }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'truncated',
  );

  const safety = createProviders(async () =>
    sseResponse([
      'data: {"candidates":[{"content":{"role":"model","parts":[]},"finishReason":"SAFETY"}]}\n\n',
    ]),
  ).gemini;
  await assert.rejects(
    () => safety.chat({ model: 'gemini-3.5-flash-lite', apiKey: key, messages: userMessage }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'blocked',
  );
});

test('Ollama requires done:true and maps done_reason length to a truncated reply', async () => {
  const missingDone = createProviders(
    async () =>
      new Response(streamFromChunks(['{"message":{"content":"cut"},"done":false}\n']), {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
      }),
  ).ollama;
  await assert.rejects(
    () => missingDone.chat({ model: 'gemma4', messages: userMessage }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'interrupted',
  );

  const length = createProviders(
    async () =>
      new Response(streamFromChunks(['{"message":{"content":"partial"},"done":false}\n{"done":true,"done_reason":"length"}\n']), {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
      }),
  ).ollama;
  await assert.rejects(
    () => length.chat({ model: 'gemma4', messages: userMessage }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'truncated',
  );
});

test('provider error codes are kept and billing/quota errors give credit hints', () => {
  const raw = JSON.stringify({
    error: { message: 'You exceeded your current quota. Check your plan and billing details.', type: 'insufficient_quota', code: 'insufficient_quota' },
  });
  const detail = extractErrorDetail(raw);
  assert.match(detail, /insufficient_quota/);
  assert.match(detail, /exceeded your current quota/);

  const quota = classifyHttpError(429, detail);
  assert.equal(quota.kind, 'rate_limit');
  assert.match(quota.hint ?? '', /Add credits, raise the limit, or switch provider/i);

  const quotaError = buildHttpError('OpenAI', 429, detail);
  const info = describeError(quotaError);
  assert.match(info.message, /Add credits, raise the limit, or switch provider/i);
  assert.ok(!info.message.includes('{"'));

  const payment = buildHttpError('OpenAI', 402, 'Payment required');
  assert.equal(payment.kind, 'rate_limit');
  assert.match(payment.hint ?? '', /credits|raise the limit|switch provider/i);
  assert.match(describeError(payment).message, /Add credits, raise the limit, or switch provider/i);

  const plain = buildHttpError('OpenAI', 429, 'Rate limit reached for requests');
  assert.match(plain.hint ?? '', /Wait and try again/);

  const bad = classifyHttpError(400, 'Bad request');
  assert.match(bad.hint ?? '', /image/i);
});

test('provider usage is reported before a stream error or truncation', async () => {
  const key = new Secret(fakeGroqKey());
  const providers = createProviders(async () =>
    sseResponse([
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":2,"total_tokens":13}}\n\n',
      'data: {"error":{"message":"stream broke"}}\n\n',
    ]),
  );
  const usage: Array<Record<string, number | undefined>> = [];
  await assert.rejects(
    () =>
      providers.groq.chat(
        {
          model: 'openai/gpt-oss-120b',
          apiKey: key,
          messages: userMessage,
          onUsage: (value) => usage.push({ ...value }),
        },
        () => {},
      ),
    (error: unknown) => error instanceof ProviderError && error.kind === 'stream',
  );
  assert.deepEqual(usage, [{ promptTokens: 11, completionTokens: 2, totalTokens: 13 }]);
});

test('network retries happen only before the first token and honor Retry-After', async () => {
  let calls = 0;
  const flaky = mockFetch(() => {
    calls++;
    if (calls === 1) {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' }),
      });
    }
    return sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n']);
  });
  const chunks: string[] = [];
  await createProviders(flaky.fetchImpl).openai.chat(
    { model: 'gpt-6-luna', apiKey: new Secret(fakeOpenAIKey()), messages: userMessage },
    (text) => chunks.push(text),
  );
  assert.deepEqual(chunks, ['ok']);
  assert.equal(flaky.calls.length, 2);

  let retryCalls = 0;
  const retryAfter = mockFetch(() => {
    retryCalls++;
    if (retryCalls === 1) {
      return jsonResponse({ error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } }, 429, {
        'retry-after': '0',
      });
    }
    return sseResponse(['data: {"choices":[{"delta":{"content":"after retry"}}]}\n\ndata: [DONE]\n\n']);
  });
  const retried: string[] = [];
  await createProviders(retryAfter.fetchImpl).openai.chat(
    { model: 'gpt-6-luna', apiKey: new Secret(fakeOpenAIKey()), messages: userMessage },
    (text) => retried.push(text),
  );
  assert.deepEqual(retried, ['after retry']);
  assert.equal(retryAfter.calls.length, 2);
  assert.equal(parseRetryAfter('2'), 2000);
  assert.equal(parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT', Date.parse('2015-10-21T07:28:00Z')), 0);

  const encoder = new TextEncoder();
  let partialCalls = 0;
  const breaksAfterToken = mockFetch(() => {
    partialCalls++;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"first"}}]}\n\n'));
        setTimeout(() => controller.error(new Error('socket reset')), 10);
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  await assert.rejects(
    () =>
      createProviders(breaksAfterToken.fetchImpl).openai.chat(
        { model: 'gpt-6-luna', apiKey: new Secret(fakeOpenAIKey()), messages: userMessage },
        () => {},
      ),
    (error: unknown) => error instanceof ProviderError && error.kind === 'network',
  );
  assert.equal(partialCalls, 1);

  let preTokenCalls = 0;
  const breaksBeforeToken = mockFetch(() => {
    preTokenCalls++;
    if (preTokenCalls === 1) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error('socket reset'));
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return sseResponse(['data: {"choices":[{"delta":{"content":"recovered"}}]}\n\ndata: [DONE]\n\n']);
  });
  const recovered: string[] = [];
  await createProviders(breaksBeforeToken.fetchImpl).openai.chat(
    { model: 'gpt-6-luna', apiKey: new Secret(fakeOpenAIKey()), messages: userMessage },
    (text) => recovered.push(text),
  );
  assert.deepEqual(recovered, ['recovered']);
  assert.equal(preTokenCalls, 2);
});

test('sendFetchWithRetry retries transient network errors with a short backoff', async () => {
  let calls = 0;
  const flaky: FetchLike = async () => {
    calls++;
    if (calls === 1) {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
      });
    }
    return jsonResponse({ ok: true });
  };
  const response = await sendFetchWithRetry(
    flaky,
    'Test',
    'https://example.test/v1/chat/completions',
    { method: 'POST' },
    undefined,
    { baseDelayMs: 1, sleep: async () => {} },
  );
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
});

test('local timeout stays a timeout and TLS certificate errors get a clear hint', async () => {
  const encoder = new TextEncoder();
  const hanging = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"message":{"content":"hi"},"done":false}\n'));
    },
  });
  const ollama = createProviders(
    async () => new Response(hanging, { status: 200, headers: { 'content-type': 'application/x-ndjson' } }),
  ).ollama;
  await assert.rejects(
    () => ollama.chat({ model: 'gemma4', messages: userMessage, idleTimeoutMs: 25 }, () => {}),
    (error: unknown) => error instanceof ProviderError && error.kind === 'timeout',
  );

  const tls: FetchLike = async () => {
    throw Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
    });
  };
  await assert.rejects(
    () => sendFetch(tls, 'OpenAI', 'https://api.openai.com/v1/chat/completions', {}, undefined, 500),
    (error: unknown) => {
      assert.ok(error instanceof ProviderError);
      assert.equal(error.kind, 'network');
      assert.match(error.message, /TLS certificate/);
      assert.match(error.hint ?? '', /Do not turn off certificate checks/);
      return true;
    },
  );
});

test('custom base URLs drop trailing /chat/completions and /models paths', () => {
  assert.deepEqual(validateCustomBaseUrl('https://gw.example.com/v1/chat/completions/'), {
    ok: true,
    url: 'https://gw.example.com/v1',
  });
  assert.deepEqual(validateCustomBaseUrl('https://gw.example.com/v1/models'), {
    ok: true,
    url: 'https://gw.example.com/v1',
  });
  assert.deepEqual(validateCustomBaseUrl('https://gw.example.com/v1'), {
    ok: true,
    url: 'https://gw.example.com/v1',
  });
});
