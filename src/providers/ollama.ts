import { KeyhushError, ProviderError, RequestAbortedError, isAbortError } from '../errors.js';
import { OLLAMA_BASE_URL } from './catalog.js';
import {
  asStreamError,
  httpErrorFromResponse,
  readTextLimited,
  retryBeforeFirstText,
  sendFetch,
  stopReasonError,
} from './http.js';
import { readTextLines } from './stream.js';
import type { FetchLike, ModelInfo, ModelListRequest, Provider, ChatRequest, TextHandler } from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function ollamaNotRunningError(): ProviderError {
  return new ProviderError(`Ollama is not running at ${OLLAMA_BASE_URL}.`, {
    kind: 'not_running',
    hint: 'Install it from https://ollama.com/download if needed, start it with `ollama serve`, then try again.',
  });
}

function missingModelError(model: string): ProviderError {
  return new ProviderError(`Ollama does not have the model "${model}".`, {
    kind: 'missing_model',
    hint: `Install it first: ollama pull ${model}`,
  });
}

export interface OllamaStatus {
  running: boolean;
  version?: string;
}

/** Quick local check: GET /api/version. Never throws; returns running:false on any failure. */
export async function checkOllama(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  timeoutMs = 2000,
): Promise<OllamaStatus> {
  try {
    const response = await sendFetch(
      fetchImpl,
      'Ollama',
      `${OLLAMA_BASE_URL}/api/version`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      undefined,
      timeoutMs,
    );
    if (!response.ok) return { running: false };
    const data: unknown = JSON.parse(await readTextLimited(response, 16_000));
    if (isRecord(data) && typeof data.version === 'string' && data.version) {
      return { running: true, version: data.version };
    }
    return { running: false };
  } catch {
    return { running: false };
  }
}

/** Parse Ollama's GET /api/tags shape. */
export function parseOllamaTags(json: unknown): ModelInfo[] {
  if (!isRecord(json) || !Array.isArray(json.models)) {
    throw new ProviderError('Ollama returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of json.models) {
    if (!isRecord(entry)) continue;
    const name = typeof entry.name === 'string' ? entry.name : typeof entry.model === 'string' ? entry.model : '';
    const id = name.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id });
  }
  return models;
}

function mapConnectError(error: unknown): Error {
  if (error instanceof ProviderError) {
    // A timeout means Ollama is running but slow, not that it is stopped.
    if (error.kind === 'network') return ollamaNotRunningError();
    return error;
  }
  if (isAbortError(error)) return new RequestAbortedError();
  return error instanceof Error ? error : new Error('Ollama request failed.');
}

export function createOllamaProvider(fetchImpl: FetchLike): Provider {
  const label = 'Ollama';

  return {
    id: 'ollama',

    async chat(request: ChatRequest, onText: TextHandler): Promise<void> {
      // No Authorization header is ever sent to Ollama. A key is not needed locally.
      const runOnce = async (emit: TextHandler): Promise<void> => {
        let response: Response;
        try {
          response = await sendFetch(
            fetchImpl,
            label,
            `${OLLAMA_BASE_URL}/api/chat`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
              body: JSON.stringify({
                model: request.model,
                messages: request.messages.map((message) => ({
                  role: message.role,
                  content: message.content,
                  ...(message.images && message.images.length > 0
                    ? { images: message.images.map((image) => image.dataBase64) }
                    : {}),
                })),
                stream: true,
              }),
            },
            request.signal,
          );
        } catch (error) {
          throw mapConnectError(error);
        }

        if (!response.ok) {
          const httpError = await httpErrorFromResponse(label, response);
          if (httpError.status === 404 || /model .*not found|try pulling/i.test(httpError.message)) {
            throw missingModelError(request.model);
          }
          throw httpError;
        }

        let sawDone = false;
        let doneReason: string | undefined;
        try {
          for await (const line of readTextLines(response.body, {
            idleTimeoutMs: request.idleTimeoutMs,
            providerLabel: label,
            signal: request.signal,
          })) {
            const trimmed = line.trim();
            if (!trimmed) continue;

            let parsed: unknown;
            try {
              parsed = JSON.parse(trimmed);
            } catch {
              throw new ProviderError('Ollama sent a streamed line keyhush could not read.', { kind: 'stream' });
            }
            if (!isRecord(parsed)) continue;

            if (typeof parsed.error === 'string' && parsed.error) {
              if (/model .*not found|try pulling/i.test(parsed.error)) throw missingModelError(request.model);
              throw new ProviderError(`Ollama reported an error: ${parsed.error}`, { kind: 'stream' });
            }

            if (isRecord(parsed.message) && typeof parsed.message.content === 'string' && parsed.message.content.length > 0) {
              emit(parsed.message.content);
            }
            if (parsed.done === true) {
              sawDone = true;
              if (typeof parsed.done_reason === 'string') doneReason = parsed.done_reason;
              if (request.onUsage) {
                const prompt = parsed.prompt_eval_count;
                const completion = parsed.eval_count;
                const usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } = {};
                if (typeof prompt === 'number' && Number.isFinite(prompt) && prompt >= 0) usage.promptTokens = prompt;
                if (typeof completion === 'number' && Number.isFinite(completion) && completion >= 0) {
                  usage.completionTokens = completion;
                }
                if (usage.promptTokens !== undefined || usage.completionTokens !== undefined) {
                  usage.totalTokens = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
                  request.onUsage(usage);
                }
              }
              break;
            }
          }
        } catch (error) {
          if (request.signal?.aborted || isAbortError(error)) throw new RequestAbortedError();
          if (error instanceof KeyhushError) throw error;
          throw new ProviderError('Ollama connection was interrupted while streaming.', {
            kind: 'network',
            hint: 'Check that Ollama is still running, then try again.',
            provider: label,
          });
        }

        if (!sawDone) {
          throw new ProviderError(`${label} connection closed before the reply finished.`, {
            kind: 'interrupted',
            hint: 'Check that Ollama is still running, then try again.',
            provider: label,
          });
        }
        const stopError = stopReasonError(label, doneReason);
        if (stopError) throw stopError;
      };

      await retryBeforeFirstText(request.signal, runOnce, onText);
    },

    async listModels(request: ModelListRequest = {}): Promise<ModelInfo[]> {
      let response: Response;
      try {
        response = await sendFetch(
          fetchImpl,
          label,
          `${OLLAMA_BASE_URL}/api/tags`,
          { method: 'GET', headers: { Accept: 'application/json' } },
          request.signal,
        );
      } catch (error) {
        throw mapConnectError(error);
      }
      if (!response.ok) throw await httpErrorFromResponse(label, response);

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

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new ProviderError('Ollama returned a response keyhush could not read.', { kind: 'stream' });
      }
      return parseOllamaTags(parsed);
    },
  };
}
