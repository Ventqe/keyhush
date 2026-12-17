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
import type { ChatMessage, ChatRequest, FetchLike, ModelInfo, ModelListRequest, Provider, TextHandler } from './types.js';

/** Current Anthropic API version from the official docs (checked 2026-12-16). */
export const ANTHROPIC_VERSION = '2026-10-21';
export const ANTHROPIC_MAX_TOKENS = 16_384;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseAnthropicModels(json: unknown): ModelInfo[] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new ProviderError('Anthropic returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const models: ModelInfo[] = [];
  for (const entry of json.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    if (entry.lifecycle === 'retired') continue;
    const id = entry.id.trim();
    if (!id) continue;
    const model: ModelInfo = { id };
    if (typeof entry.display_name === 'string' && entry.display_name.trim()) model.label = entry.display_name.trim();
    models.push(model);
  }
  return models;
}

export function createAnthropicProvider(fetchImpl: FetchLike): Provider {
  const baseUrl = PROVIDERS.anthropic.baseUrl ?? 'https://api.anthropic.com';
  const label = 'Anthropic';

  const headersFor = (apiKey: string, stream: boolean): Record<string, string> => ({
    'content-type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': ANTHROPIC_VERSION,
    accept: stream ? 'text/event-stream' : 'application/json',
  });

  return {
    id: 'anthropic',

    async chat(request: ChatRequest, onText: TextHandler): Promise<void> {
      if (!request.apiKey) {
        throw new ProviderError('No API key found for Anthropic.', {
          kind: 'auth',
          hint: 'Run `keyhush init` to save one, or set KEYHUSH_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY.',
        });
      }
      const apiKey = request.apiKey;

      const runOnce = async (emit: TextHandler): Promise<void> => {
        const response = await sendFetchWithRetry(
          fetchImpl,
          label,
          joinUrl(baseUrl, '/v1/messages'),
          {
            method: 'POST',
            headers: headersFor(apiKey.reveal(), true),
            body: JSON.stringify({
              model: request.model,
              max_tokens: ANTHROPIC_MAX_TOKENS,
              messages: request.messages.map((message: ChatMessage) => {
                if (!message.images || message.images.length === 0) {
                  return { role: message.role, content: message.content };
                }
                return {
                  role: message.role,
                  content: [
                    ...message.images.map((image) => ({
                      type: 'image',
                      source: { type: 'base64', media_type: image.mimeType, data: image.dataBase64 },
                    })),
                    { type: 'text', text: message.content },
                  ],
                };
              }),
              stream: true,
            }),
          },
          request.signal,
        );

        if (!response.ok) await throwHttpError(label, response);

        let sawMessageStop = false;
        let stopReason: string | undefined;

        try {
          for await (const event of readSse(response.body, {
            idleTimeoutMs: request.idleTimeoutMs,
            providerLabel: label,
            signal: request.signal,
          })) {
            const data = event.data.trim();
            if (!data) continue;

            let parsed: unknown;
            try {
              parsed = JSON.parse(data);
            } catch {
              throw new ProviderError('Anthropic sent a streamed event keyhush could not read.', { kind: 'stream' });
            }
            if (!isRecord(parsed)) continue;

            if (parsed.type === 'error' || isRecord(parsed.error)) {
              const errorObject = isRecord(parsed.error) ? parsed.error : parsed;
              const message = typeof errorObject.message === 'string' ? errorObject.message : 'Unknown error';
              throw new ProviderError(`Anthropic reported an error: ${message}`, { kind: 'stream' });
            }

            if (request.onUsage && parsed.type === 'message_start' && isRecord(parsed.message) && isRecord(parsed.message.usage)) {
              const inputTokens = parsed.message.usage.input_tokens;
              if (typeof inputTokens === 'number' && Number.isFinite(inputTokens) && inputTokens >= 0) {
                request.onUsage({ promptTokens: inputTokens });
              }
            }
            if (parsed.type === 'message_delta') {
              if (isRecord(parsed.delta) && typeof parsed.delta.stop_reason === 'string') {
                stopReason = parsed.delta.stop_reason;
              }
              if (request.onUsage && isRecord(parsed.usage)) {
                const outputTokens = parsed.usage.output_tokens;
                if (typeof outputTokens === 'number' && Number.isFinite(outputTokens) && outputTokens >= 0) {
                  request.onUsage({ completionTokens: outputTokens });
                }
              }
            }

            if (parsed.type === 'content_block_delta' && isRecord(parsed.delta)) {
              // Only text deltas are shown. Thinking, signatures and tool JSON are ignored.
              if (parsed.delta.type === 'text_delta' && typeof parsed.delta.text === 'string' && parsed.delta.text.length > 0) {
                emit(parsed.delta.text);
              }
            }

            if (parsed.type === 'message_stop') {
              sawMessageStop = true;
              break;
            }
          }
        } catch (error) {
          throw asStreamError(label, error, request.signal);
        }

        if (!sawMessageStop) {
          throw new ProviderError(`${label} connection closed before the reply finished.`, {
            kind: 'interrupted',
            hint: 'Check your connection and try again.',
            provider: label,
          });
        }
        const stopError = stopReasonError(label, stopReason);
        if (stopError) throw stopError;
      };

      await retryBeforeFirstText(request.signal, runOnce, onText);
    },

    async listModels(request: ModelListRequest = {}): Promise<ModelInfo[]> {
      if (!request.apiKey) {
        throw new ProviderError('No API key found for Anthropic.', {
          kind: 'auth',
          hint: 'Run `keyhush init` to save one, or set KEYHUSH_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY.',
        });
      }
      const response = await sendFetchWithRetry(
        fetchImpl,
        label,
        joinUrl(baseUrl, '/v1/models?limit=1000'),
        { method: 'GET', headers: headersFor(request.apiKey.reveal(), false) },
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
      return parseAnthropicModels(parseJsonResponse(label, text));
    },
  };
}
