import { ProviderError } from '../errors.js';
import { PROVIDERS, joinUrl, validateCustomBaseUrl } from './catalog.js';
import { asStreamError, parseJsonResponse, readTextLimited, sendFetch, throwHttpError } from './http.js';
import { readSse } from './stream.js';
import type { ChatRequest, FetchLike, ModelInfo, ModelListRequest, Provider, ProviderAuth, ProviderId, TextHandler } from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface OpenAiCompatOptions {
  id: ProviderId;
  label: string;
  baseUrl?: string;
  keyRequired: boolean;
  modelsPath: string;
  modelsNote: string;
  extraHeaders?: Record<string, string>;
  envHint: string;
}

/** Parse an OpenAI /v1/models response. */
export function parseOpenAiModels(json: unknown, label: string): ModelInfo[] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new ProviderError(`${label} returned a model list in an unexpected format.`, { kind: 'stream' });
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

export function createOpenAiCompatibleProvider(fetchImpl: FetchLike, options: OpenAiCompatOptions): Provider {
  const { id, label, keyRequired, envHint } = options;

  const resolveBaseUrl = (request: ProviderAuth): string => {
    if (id === 'custom') {
      const raw = request.baseUrl?.trim() ?? '';
      if (!raw) {
        throw new ProviderError('No custom base URL is configured.', {
          kind: 'auth',
          hint: 'Run `keyhush init` and choose Custom endpoint to set one.',
        });
      }
      const checked = validateCustomBaseUrl(raw);
      if (!checked.ok) throw new ProviderError(checked.error, { kind: 'bad_request' });
      return checked.url;
    }
    return options.baseUrl ?? '';
  };

  const requireKey = (request: ProviderAuth): string | undefined => {
    if (request.apiKey) return request.apiKey.reveal();
    if (keyRequired) {
      throw new ProviderError(`No API key found for ${label}.`, { kind: 'auth', hint: envHint });
    }
    return undefined;
  };

  return {
    id,

    async chat(request: ChatRequest, onText: TextHandler): Promise<void> {
      const baseUrl = resolveBaseUrl(request);
      const key = requireKey(request);
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...options.extraHeaders,
      };
      // The key goes only to the selected provider, and only when one exists.
      if (key) headers.authorization = `Bearer ${key}`;

      const response = await sendFetch(
        fetchImpl,
        label,
        joinUrl(baseUrl, '/chat/completions'),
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

      try {
        if (!response.body) return;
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
          if (!isRecord(parsed)) continue;

          if (isRecord(parsed.error)) {
            const message = typeof parsed.error.message === 'string' ? parsed.error.message : 'Unknown error';
            throw new ProviderError(`${label} reported an error: ${message}`, { kind: 'stream' });
          }

          const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
          const first = choices[0];
          if (!isRecord(first) || !isRecord(first.delta)) continue;
          // Only text deltas are shown. Reasoning fields are ignored.
          const text = first.delta.content;
          if (typeof text === 'string' && text.length > 0) onText(text);
        }
      } catch (error) {
        throw asStreamError(label, error, request.signal);
      }
    },

    async listModels(request: ModelListRequest = {}): Promise<ModelInfo[]> {
      const baseUrl = resolveBaseUrl(request);
      const key = requireKey(request);
      const headers: Record<string, string> = {
        accept: 'application/json',
        ...options.extraHeaders,
      };
      if (key) headers.authorization = `Bearer ${key}`;

      const response = await sendFetch(
        fetchImpl,
        label,
        joinUrl(baseUrl, options.modelsPath),
        { method: 'GET', headers },
        request.signal,
      );
      if (!response.ok) await throwHttpError(label, response);

      let text: string;
      try {
        text = await readTextLimited(response, 4_000_000);
      } catch (error) {
        throw asStreamError(label, error, request.signal);
      }
      const models = parseOpenAiModels(parseJsonResponse(label, text), label);
      if (id === 'custom') {
        return models.map((model) => ({ ...model, note: options.modelsNote }));
      }
      return models;
    },
  };
}

export function createOpenAiProvider(fetchImpl: FetchLike): Provider {
  const meta = PROVIDERS.openai;
  return createOpenAiCompatibleProvider(fetchImpl, {
    id: 'openai',
    label: meta.label,
    baseUrl: meta.baseUrl,
    keyRequired: true,
    modelsPath: '/models',
    modelsNote: '',
    envHint: 'Run `keyhush init` to save one, or set KEYHUSH_OPENAI_API_KEY or OPENAI_API_KEY.',
  });
}

export function createGroqProvider(fetchImpl: FetchLike): Provider {
  const meta = PROVIDERS.groq;
  return createOpenAiCompatibleProvider(fetchImpl, {
    id: 'groq',
    label: meta.label,
    baseUrl: meta.baseUrl,
    keyRequired: true,
    modelsPath: '/models',
    modelsNote: '',
    envHint: 'Run `keyhush init` to save one, or set KEYHUSH_GROQ_API_KEY or GROQ_API_KEY.',
  });
}

export function createOpenRouterProvider(fetchImpl: FetchLike): Provider {
  const meta = PROVIDERS.openrouter;
  return createOpenAiCompatibleProvider(fetchImpl, {
    id: 'openrouter',
    label: meta.label,
    baseUrl: meta.baseUrl,
    keyRequired: true,
    modelsPath: '/models',
    modelsNote: '',
    envHint: 'Run `keyhush init` to save one, or set KEYHUSH_OPENROUTER_API_KEY or OPENROUTER_API_KEY.',
  });
}

export function createCustomProvider(fetchImpl: FetchLike): Provider {
  const meta = PROVIDERS.custom;
  return createOpenAiCompatibleProvider(fetchImpl, {
    id: 'custom',
    label: meta.label,
    baseUrl: undefined,
    keyRequired: false,
    modelsPath: '/models',
    modelsNote: 'Not marked free: custom endpoint pricing is unknown.',
    envHint: '',
  });
}
