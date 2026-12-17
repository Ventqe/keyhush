import { ProviderError } from '../errors.js';
import { PROVIDERS, joinUrl } from './catalog.js';
import {
  asStreamError,
  parseJsonResponse,
  readTextLimited,
  retryBeforeFirstText,
  sendFetchWithRetry,
  stopReasonError,
  throwHttpError,
} from './http.js';
import { readSse } from './stream.js';
import type { ChatRequest, ChatUsage, FetchLike, ModelInfo, ModelListRequest, Provider, TextHandler } from './types.js';

/**
 * Cohere v2 Chat API adapter. Checked against official docs on 2026-12-17:
 * - Chat: POST https://api.cohere.com/v2/chat with stream: true
 * - Auth: Authorization: Bearer <key>
 * - Stream: message-start, content-start, content-delta, content-end, message-end
 * - Models: GET https://api.cohere.com/v1/models?endpoint=chat (v1 path)
 * Native v2 is not OpenAI-shaped, so this provider has its own streaming parser.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessageFrom(data: unknown): string | null {
  if (!isRecord(data)) return null;
  if (typeof data.message === 'string' && data.message) return data.message;
  if (typeof data.error === 'string' && data.error) return data.error;
  if (isRecord(data.error) && typeof data.error.message === 'string' && data.error.message) return data.error.message;
  return null;
}

function usageFrom(data: unknown): ChatUsage | null {
  if (!isRecord(data) || !isRecord(data.delta) || !isRecord(data.delta.usage)) return null;
  const raw = data.delta.usage;
  const tokenSource = isRecord(raw.tokens) ? raw.tokens : isRecord(raw.billed_units) ? raw.billed_units : raw;
  const usage: ChatUsage = {};
  if (typeof tokenSource.input_tokens === 'number' && Number.isFinite(tokenSource.input_tokens) && tokenSource.input_tokens >= 0) {
    usage.promptTokens = tokenSource.input_tokens;
  }
  if (typeof tokenSource.output_tokens === 'number' && Number.isFinite(tokenSource.output_tokens) && tokenSource.output_tokens >= 0) {
    usage.completionTokens = tokenSource.output_tokens;
  }
  if (usage.promptTokens !== undefined && usage.completionTokens !== undefined) {
    usage.totalTokens = usage.promptTokens + usage.completionTokens;
  }
  return Object.keys(usage).length > 0 ? usage : null;
}

function nonStreamContent(data: unknown): string {
  if (!isRecord(data) || !isRecord(data.message) || !Array.isArray(data.message.content)) return '';
  let text = '';
  for (const part of data.message.content) {
    if (isRecord(part) && typeof part.text === 'string') text += part.text;
  }
  return text;
}

function finishReasonFrom(data: unknown): string | undefined {
  if (!isRecord(data) || !isRecord(data.delta)) return undefined;
  const reason = data.delta.finish_reason;
  return typeof reason === 'string' && reason.trim() ? reason : undefined;
}

function nonStreamFinishReason(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  if (typeof data.finish_reason === 'string' && data.finish_reason.trim()) return data.finish_reason;
  return finishReasonFrom(data);
}

function nonStreamUsage(data: unknown): ChatUsage | null {
  if (!isRecord(data) || !isRecord(data.usage)) return null;
  const raw = data.usage;
  const tokenSource = isRecord(raw.tokens) ? raw.tokens : isRecord(raw.billed_units) ? raw.billed_units : raw;
  const usage: ChatUsage = {};
  if (typeof tokenSource.input_tokens === 'number' && Number.isFinite(tokenSource.input_tokens) && tokenSource.input_tokens >= 0) {
    usage.promptTokens = tokenSource.input_tokens;
  }
  if (typeof tokenSource.output_tokens === 'number' && Number.isFinite(tokenSource.output_tokens) && tokenSource.output_tokens >= 0) {
    usage.completionTokens = tokenSource.output_tokens;
  }
  if (usage.promptTokens !== undefined && usage.completionTokens !== undefined) {
    usage.totalTokens = usage.promptTokens + usage.completionTokens;
  }
  return Object.keys(usage).length > 0 ? usage : null;
}

/** Parse Cohere's GET /v1/models list and keep chat models that are not deprecated. */
export function parseCohereModels(json: unknown): ModelInfo[] {
  if (!isRecord(json) || !Array.isArray(json.models)) {
    throw new ProviderError('Cohere returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of json.models) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue;
    if (entry.is_deprecated === true) continue;
    const endpoints = Array.isArray(entry.endpoints) ? entry.endpoints : [];
    const defaultEndpoints = Array.isArray(entry.default_endpoints) ? entry.default_endpoints : [];
    const hasEndpointInfo = endpoints.length > 0 || defaultEndpoints.length > 0;
    const chatCapable =
      endpoints.includes('chat') || defaultEndpoints.includes('chat') || endpoints.length === 0;
    if (hasEndpointInfo && !chatCapable) continue;
    const id = entry.name.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id });
  }
  return models;
}

export function createCohereProvider(fetchImpl: FetchLike): Provider {
  const meta = PROVIDERS.cohere;
  const baseUrl = meta.baseUrl ?? 'https://api.cohere.com';
  const label = 'Cohere';

  const requireKey = (apiKey: ChatRequest['apiKey']) => {
    if (!apiKey) {
      throw new ProviderError('No API key found for Cohere.', {
        kind: 'auth',
        hint: 'Run `keyhush init` to save one, or set KEYHUSH_COHERE_API_KEY or COHERE_API_KEY.',
      });
    }
    return apiKey;
  };

  return {
    id: 'cohere',

    async chat(request: ChatRequest, onText: TextHandler): Promise<void> {
      const apiKey = requireKey(request.apiKey);
      const messages = request.messages.map((message) => {
        if (!message.images || message.images.length === 0) {
          return { role: message.role, content: message.content };
        }
        return {
          role: message.role,
          content: [
            { type: 'text', text: message.content },
            ...message.images.map((image) => ({
              type: 'image_url',
              image_url: { url: `data:${image.mimeType};base64,${image.dataBase64}` },
            })),
          ],
        };
      });

      const runOnce = async (emit: TextHandler): Promise<void> => {
        const response = await sendFetchWithRetry(
          fetchImpl,
          label,
          joinUrl(baseUrl, 'v2/chat'),
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'text/event-stream',
              Authorization: `Bearer ${apiKey.reveal()}`,
            },
            body: JSON.stringify({ model: request.model, messages, stream: true }),
          },
          request.signal,
        );

        if (!response.ok) await throwHttpError(label, response);

        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        const isEventStream = contentType.includes('text/event-stream');
        const isPlainJsonLike =
          !isEventStream && (contentType.includes('application/json') || contentType.includes('text/plain'));
        if (isPlainJsonLike) {
          let data: unknown;
          try {
            data = parseJsonResponse(
              label,
              await readTextLimited(response, 8_000_000, {
                idleTimeoutMs: request.idleTimeoutMs,
                providerLabel: label,
                signal: request.signal,
              }),
            );
          } catch (error) {
            throw asStreamError(label, error, request.signal);
          }
          const message = errorMessageFrom(data);
          if (message) throw new ProviderError(`Cohere reported an error: ${message}`, { kind: 'stream' });
          const content = nonStreamContent(data);
          if (content) emit(content);
          const usage = nonStreamUsage(data);
          if (usage && request.onUsage) request.onUsage(usage);
          const stopError = stopReasonError(label, nonStreamFinishReason(data));
          if (stopError) throw stopError;
          return;
        }

        let sawEnd = false;
        let finishReason: string | undefined;
        try {
          for await (const event of readSse(response.body, {
            idleTimeoutMs: request.idleTimeoutMs,
            providerLabel: label,
            signal: request.signal,
          })) {
            const data = event.data.trim();
            if (!data) continue;
            if (data === '[DONE]') {
              sawEnd = true;
              break;
            }

            let parsed: unknown;
            try {
              parsed = JSON.parse(data);
            } catch {
              throw new ProviderError('Cohere sent a streamed event keyhush could not read.', { kind: 'stream' });
            }
            if (!isRecord(parsed)) continue;

            const type = typeof parsed.type === 'string' ? parsed.type : event.event;
            if (type === 'error' || isRecord(parsed.error)) {
              const message = errorMessageFrom(parsed) ?? 'Unknown error';
              throw new ProviderError(`Cohere reported an error: ${message}`, { kind: 'stream' });
            }

            if (type === 'content-delta') {
              const delta = isRecord(parsed.delta) ? parsed.delta : null;
              const message = delta && isRecord(delta.message) ? delta.message : null;
              const content = message && isRecord(message.content) ? message.content : null;
              const text = content?.text;
              if (typeof text === 'string' && text.length > 0) emit(text);
            }

            if (type === 'message-end') {
              const usage = usageFrom(parsed);
              if (usage && request.onUsage) request.onUsage(usage);
              const reason = finishReasonFrom(parsed);
              if (reason) finishReason = reason;
              sawEnd = true;
              break;
            }
          }
        } catch (error) {
          throw asStreamError(label, error, request.signal);
        }

        if (!sawEnd) {
          throw new ProviderError(`${label} connection closed before the reply finished.`, {
            kind: 'interrupted',
            hint: 'Check your connection and try again.',
            provider: label,
          });
        }
        const stopError = stopReasonError(label, finishReason);
        if (stopError) throw stopError;
      };

      await retryBeforeFirstText(request.signal, runOnce, onText);
    },

    async listModels(request: ModelListRequest = {}): Promise<ModelInfo[]> {
      const apiKey = requireKey(request.apiKey);
      const response = await sendFetchWithRetry(
        fetchImpl,
        label,
        joinUrl(baseUrl, 'v1/models?page_size=100&endpoint=chat'),
        {
          method: 'GET',
          headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey.reveal()}` },
        },
        request.signal,
      );
      if (!response.ok) await throwHttpError(label, response);

      let text: string;
      try {
        text = await readTextLimited(response, 8_000_000, {
          idleTimeoutMs: request.idleTimeoutMs,
          providerLabel: label,
          signal: request.signal,
        });
      } catch (error) {
        throw asStreamError(label, error, request.signal);
      }
      return parseCohereModels(parseJsonResponse(label, text));
    },
  };
}
