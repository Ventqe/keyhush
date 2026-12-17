import { ProviderError } from '../errors.js';
import { PROVIDERS, joinUrl } from './catalog.js';
import { asStreamError, parseJsonResponse, readTextLimited, sendFetch, throwHttpError } from './http.js';
import { readSse } from './stream.js';
import type { ChatRequest, FetchLike, ModelInfo, ModelListRequest, Provider, TextHandler } from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessageFrom(data: unknown): string | null {
  if (!isRecord(data)) return null;
  if (isRecord(data.error) && typeof data.error.message === 'string' && data.error.message) return data.error.message;
  if (typeof data.error === 'string' && data.error) return data.error;
  return null;
}

/**
 * Keep chat-capable Gemini models from models.list.
 * We require generateContent in supportedGenerationMethods when present, and
 * drop known non-chat families (embeddings, image, video, audio, live).
 */
export function parseGeminiModels(json: unknown): ModelInfo[] {
  if (!isRecord(json) || !Array.isArray(json.models)) {
    throw new ProviderError('Gemini returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const nonChat = /(?:embedding|aqa|imagen|veo|lyria|tts|native-audio|live|robotics|-image(?:-|$)|image-preview)/i;
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of json.models) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue;
    const methods = entry.supportedGenerationMethods;
    if (Array.isArray(methods) && !methods.includes('generateContent')) continue;
    const id = entry.name.replace(/^models\//, '').trim();
    if (!id || nonChat.test(id) || seen.has(id)) continue;
    seen.add(id);
    const model: ModelInfo = { id };
    if (typeof entry.displayName === 'string' && entry.displayName.trim()) model.label = entry.displayName.trim();
    models.push(model);
  }
  return models;
}

export function createGeminiProvider(fetchImpl: FetchLike): Provider {
  const baseUrl = PROVIDERS.gemini.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta';
  const label = 'Gemini';

  const keyHeaders = (apiKey: string, accept: string): Record<string, string> => ({
    'content-type': 'application/json',
    accept,
    // Header auth keeps the key out of URLs, logs and proxies.
    'x-goog-api-key': apiKey,
  });

  return {
    id: 'gemini',

    async chat(request: ChatRequest, onText: TextHandler): Promise<void> {
      if (!request.apiKey) {
        throw new ProviderError('No API key found for Google Gemini.', {
          kind: 'auth',
          hint: 'Run `keyhush init` to save one, or set KEYHUSH_GEMINI_API_KEY or GEMINI_API_KEY.',
        });
      }

      const modelId = request.model.trim().replace(/^models\//, '');
      const url = `${joinUrl(baseUrl, `models/${encodeURIComponent(modelId)}:streamGenerateContent`)}?alt=sse`;

      // The legacy generateContent API is still fully supported (Dec 2026) and accepts
      // the full transcript in every request, so chats stay stateless: nothing is
      // stored server-side by the API and /clear or /provider works with plain history.
      const body = {
        contents: request.messages.map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: [
            ...(message.images ?? []).map((image) => ({
              inlineData: { mimeType: image.mimeType, data: image.dataBase64 },
            })),
            { text: message.content },
          ],
        })),
      };

      const response = await sendFetch(
        fetchImpl,
        label,
        url,
        {
          method: 'POST',
          headers: keyHeaders(request.apiKey.reveal(), 'text/event-stream'),
          body: JSON.stringify(body),
        },
        request.signal,
      );

      if (!response.ok) await throwHttpError(label, response);

      try {
        for await (const event of readSse(response.body)) {
          const data = event.data.trim();
          if (!data) continue;
          if (data === '[DONE]') break;

          let parsed: unknown;
          try {
            parsed = JSON.parse(data);
          } catch {
            throw new ProviderError('Gemini sent a streamed event keyhush could not read.', { kind: 'stream' });
          }

          const errorMessage = errorMessageFrom(parsed);
          if (errorMessage) throw new ProviderError(`Gemini reported an error: ${errorMessage}`, { kind: 'stream' });
          if (!isRecord(parsed)) continue;

          if (request.onUsage && isRecord(parsed.usageMetadata)) {
            const meta = parsed.usageMetadata;
            const usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } = {};
            if (typeof meta.promptTokenCount === 'number' && Number.isFinite(meta.promptTokenCount)) {
              usage.promptTokens = meta.promptTokenCount;
            }
            if (typeof meta.candidatesTokenCount === 'number' && Number.isFinite(meta.candidatesTokenCount)) {
              usage.completionTokens = meta.candidatesTokenCount;
            }
            if (typeof meta.totalTokenCount === 'number' && Number.isFinite(meta.totalTokenCount)) {
              usage.totalTokens = meta.totalTokenCount;
            }
            if (Object.keys(usage).length > 0) request.onUsage(usage);
          }

          if (isRecord(parsed.promptFeedback) && typeof parsed.promptFeedback.blockReason === 'string') {
            throw new ProviderError(`Gemini blocked the prompt (${parsed.promptFeedback.blockReason}).`, {
              kind: 'bad_request',
              hint: 'Try rephrasing your message.',
            });
          }

          const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
          const first = candidates[0];
          if (!isRecord(first) || !isRecord(first.content) || !Array.isArray(first.content.parts)) continue;

          for (const part of first.content.parts) {
            // Skip thought summaries; only show the answer text.
            if (!isRecord(part) || part.thought === true) continue;
            if (typeof part.text === 'string' && part.text.length > 0) onText(part.text);
          }
        }
      } catch (error) {
        throw asStreamError(label, error, request.signal);
      }
    },

    async listModels(request: ModelListRequest = {}): Promise<ModelInfo[]> {
      if (!request.apiKey) {
        throw new ProviderError('No API key found for Google Gemini.', {
          kind: 'auth',
          hint: 'Run `keyhush init` to save one, or set KEYHUSH_GEMINI_API_KEY or GEMINI_API_KEY.',
        });
      }
      const response = await sendFetch(
        fetchImpl,
        label,
        joinUrl(baseUrl, 'models?pageSize=1000'),
        { method: 'GET', headers: keyHeaders(request.apiKey.reveal(), 'application/json') },
        request.signal,
      );
      if (!response.ok) await throwHttpError(label, response);

      let text: string;
      try {
        text = await readTextLimited(response, 8_000_000);
      } catch (error) {
        throw asStreamError(label, error, request.signal);
      }
      return parseGeminiModels(parseJsonResponse(label, text));
    },
  };
}
