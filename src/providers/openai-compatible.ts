import { KeyhushError, ProviderError, RequestAbortedError, isAbortError } from '../errors.js';
import type { Secret } from '../security/secrets.js';
import { PROVIDERS, joinUrl } from './catalog.js';
import { asStreamError, parseJsonResponse, readTextLimited, sendFetch, throwHttpError } from './http.js';
import { readSse } from './stream.js';
import type { FetchLike, ModelInfo, ModelListRequest, Provider, ProviderId, TextHandler, ChatRequest } from './types.js';

interface CompatConfig {
  id: ProviderId;
  label: string;
  baseUrl: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireKey(id: ProviderId, label: string, apiKey: Secret | undefined): Secret {
  if (!apiKey) {
    const meta = PROVIDERS[id];
    throw new ProviderError(`No API key found for ${label}.`, {
      kind: 'auth',
      hint: `Run \`keyhush init\` to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`,
    });
  }
  return apiKey;
}

function eventError(data: unknown): string | null {
  if (!isRecord(data)) return null;
  if (typeof data.error === 'string' && data.error) return data.error;
  if (isRecord(data.error) && typeof data.error.message === 'string' && data.error.message) return data.error.message;
  return null;
}

function nonStreamContent(data: unknown): string {
  if (!isRecord(data) || !Array.isArray(data.choices)) return '';
  const first = data.choices[0];
  if (!isRecord(first) || !isRecord(first.message)) return '';
  return typeof first.message.content === 'string' ? first.message.content : '';
}

/**
 * Chat via POST <base>/chat/completions with stream: true.
 * Used by OpenAI, Groq, OpenRouter and custom OpenAI-compatible endpoints.
 */
export async function openAiCompatibleChat(
  config: CompatConfig,
  fetchImpl: FetchLike,
  request: ChatRequest,
  onText: TextHandler,
): Promise<void> {
  const { id, label } = config;
  const apiKey = id === 'custom' ? request.apiKey : requireKey(id, label, request.apiKey);
  const base = id === 'custom' ? request.baseUrl : config.baseUrl;
  if (!base) {
    throw new ProviderError('No base URL is configured for the custom endpoint.', {
      kind: 'bad_request',
      hint: 'Run `keyhush init` and choose Custom endpoint.',
    });
  }

  const url = joinUrl(base, 'chat/completions');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey.reveal()}`;

  const response = await sendFetch(
    fetchImpl,
    label,
    url,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: request.model,
        messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
        stream: true,
      }),
    },
    request.signal,
  );

  if (!response.ok) await throwHttpError(label, response);

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
    // Some gateways ignore stream:true and return one JSON object. Accept it safely.
    let data: unknown;
    try {
      data = parseJsonResponse(label, await readTextLimited(response, 8_000_000));
    } catch (error) {
      throw asStreamError(label, error, request.signal);
    }
    const errorMessage = eventError(data);
    if (errorMessage) throw new ProviderError(`${label} reported an error: ${errorMessage}`, { kind: 'stream' });
    const content = nonStreamContent(data);
    if (content) onText(content);
    return;
  }

  try {
    for await (const event of readSse(response.body)) {
      const data = event.data.trim();
      if (!data) continue;
      if (data === '[DONE]') break;

      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        throw new ProviderError(`${label} sent a streamed event keyhush could not read.`, { kind: 'stream' });
      }

      const errorMessage = eventError(parsed);
      if (errorMessage) throw new ProviderError(`${label} reported an error: ${errorMessage}`, { kind: 'stream' });

      const choices = isRecord(parsed) && Array.isArray(parsed.choices) ? parsed.choices : [];
      const first = choices[0];
      if (!isRecord(first)) continue;

      // OpenRouter can put an error object on the choice itself.
      if (isRecord(first.error) && typeof first.error.message === 'string') {
        throw new ProviderError(`${label} reported an error: ${first.error.message}`, { kind: 'stream' });
      }

      const delta = isRecord(first.delta) ? first.delta : null;
      const text = delta?.content;
      if (typeof text === 'string' && text.length > 0) onText(text);
    }
  } catch (error) {
    throw asStreamError(label, error, request.signal);
  }
}

/** GET a JSON document with optional Bearer auth. */
async function fetchModelsJson(
  fetchImpl: FetchLike,
  label: string,
  url: string,
  apiKey: Secret | undefined,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey.reveal()}`;

  const response = await sendFetch(fetchImpl, label, url, { method: 'GET', headers }, signal);
  if (!response.ok) await throwHttpError(label, response);

  let text: string;
  try {
    text = await readTextLimited(response, 8_000_000);
  } catch (error) {
    if (signal?.aborted || isAbortError(error)) throw new RequestAbortedError();
    throw new ProviderError(`${label} connection was interrupted while listing models.`, { kind: 'network' });
  }
  return parseJsonResponse(label, text);
}

/** Parse the { data: [{ id }] } shape used by OpenAI, Groq and custom gateways. */
export function parseOpenAiStyleModels(json: unknown): ModelInfo[] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new ProviderError('The endpoint returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of json.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id });
  }
  return models;
}

/**
 * Parse OpenRouter's model catalog. A model is free only when prompt,
 * completion AND request prices are all zero. openrouter/auto-style routers
 * use -1 and free variants such as :free use 0, as documented by OpenRouter.
 */
export function parseOpenRouterModels(json: unknown): ModelInfo[] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new ProviderError('OpenRouter returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of json.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    let free = id.endsWith(':free');
    if (isRecord(entry.pricing)) {
      const prompt = Number(entry.pricing.prompt);
      const completion = Number(entry.pricing.completion);
      const request = entry.pricing.request === undefined ? 0 : Number(entry.pricing.request);
      free = Number.isFinite(prompt) && prompt === 0 && Number.isFinite(completion) && completion === 0 && Number.isFinite(request) && request === 0;
    }

    const model: ModelInfo = { id, free };
    if (typeof entry.name === 'string' && entry.name.trim()) model.label = entry.name.trim();
    models.push(model);
  }
  return models;
}

export function createOpenAiProvider(fetchImpl: FetchLike): Provider {
  const config: CompatConfig = { id: 'openai', label: 'OpenAI', baseUrl: PROVIDERS.openai.baseUrl ?? '' };
  return {
    id: 'openai',
    chat: (request, onText) => openAiCompatibleChat(config, fetchImpl, request, onText),
    listModels: async (request: ModelListRequest = {}) => {
      const apiKey = requireKey('openai', 'OpenAI', request.apiKey);
      const json = await fetchModelsJson(fetchImpl, 'OpenAI', joinUrl(config.baseUrl, 'models'), apiKey, request.signal);
      return parseOpenAiStyleModels(json);
    },
  };
}

export function createGroqProvider(fetchImpl: FetchLike): Provider {
  const config: CompatConfig = { id: 'groq', label: 'Groq', baseUrl: PROVIDERS.groq.baseUrl ?? '' };
  return {
    id: 'groq',
    chat: (request, onText) => openAiCompatibleChat(config, fetchImpl, request, onText),
    listModels: async (request: ModelListRequest = {}) => {
      const apiKey = requireKey('groq', 'Groq', request.apiKey);
      const json = await fetchModelsJson(fetchImpl, 'Groq', joinUrl(config.baseUrl, 'models'), apiKey, request.signal);
      return parseOpenAiStyleModels(json);
    },
  };
}

export function createOpenRouterProvider(fetchImpl: FetchLike): Provider {
  const config: CompatConfig = { id: 'openrouter', label: 'OpenRouter', baseUrl: PROVIDERS.openrouter.baseUrl ?? '' };
  return {
    id: 'openrouter',
    chat: (request, onText) => openAiCompatibleChat(config, fetchImpl, request, onText),
    listModels: async (request: ModelListRequest = {}) => {
      // The catalog is public. Do not send the key here; it is only needed for chat.
      const url = `${config.baseUrl}/models?endpoints=/api/v1/chat/completions`;
      const json = await fetchModelsJson(fetchImpl, 'OpenRouter', url, undefined, request.signal);
      return parseOpenRouterModels(json);
    },
  };
}

export function createCustomProvider(fetchImpl: FetchLike): Provider {
  const config: CompatConfig = { id: 'custom', label: 'Custom endpoint', baseUrl: '' };
  return {
    id: 'custom',
    chat: (request, onText) => openAiCompatibleChat(config, fetchImpl, request, onText),
    listModels: async (request: ModelListRequest = {}) => {
      if (!request.baseUrl) {
        throw new ProviderError('No base URL is configured for the custom endpoint.', {
          kind: 'bad_request',
          hint: 'Run `keyhush init` and choose Custom endpoint.',
        });
      }
      const json = await fetchModelsJson(fetchImpl, 'Custom endpoint', joinUrl(request.baseUrl, 'models'), request.apiKey, request.signal);
      return parseOpenAiStyleModels(json);
    },
  };
}

// Re-exported so adapters/tests can share the exact retry-safe abort error type.
export { KeyhushError };
