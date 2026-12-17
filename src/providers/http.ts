import { KeyhushError, ProviderError, RequestAbortedError, isAbortError } from '../errors.js';
import type { ProviderErrorKind } from '../errors.js';
import { redactText } from '../security/secrets.js';
import { hostOf } from './catalog.js';
import type { FetchLike } from './types.js';

export const CONNECT_TIMEOUT_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function networkCode(error: unknown): string | undefined {
  if (!isRecord(error) && !(error instanceof Error)) return undefined;
  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === 'string') return record.code;
  if (isRecord(record.cause) && typeof record.cause.code === 'string') return record.cause.code;
  return undefined;
}

function mapNetworkError(
  error: unknown,
  providerLabel: string,
  url: string,
  callerAborted: boolean,
  timedOut: boolean,
  timeoutMs: number,
): Error {
  if (callerAborted) return new RequestAbortedError();
  if (timedOut) {
    return new ProviderError(
      `${providerLabel} did not respond within ${Math.round(timeoutMs / 1000)} seconds.`,
      { kind: 'timeout', hint: 'Check your connection and the endpoint, then try again.', provider: providerLabel },
    );
  }
  if (isAbortError(error)) return new RequestAbortedError();

  const code = networkCode(error);
  const retryable = new Set([
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'ECONNRESET',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_SOCKET',
  ]);
  if (code && retryable.has(code)) {
    const isTimeout = code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT';
    return new ProviderError(`Could not connect to ${providerLabel} at ${hostOf(url)} (${code}).`, {
      kind: isTimeout ? 'timeout' : 'network',
      hint: 'Check your internet connection and the endpoint, then try again.',
      provider: providerLabel,
    });
  }

  return new ProviderError(`Request to ${providerLabel} at ${hostOf(url)} failed.`, {
    kind: 'network',
    hint: 'Check your internet connection and the endpoint, then try again.',
    provider: providerLabel,
  });
}

/**
 * The only place provider HTTP requests are made.
 * - redirect: "manual" and 3xx responses are rejected, so keys never follow a redirect.
 * - No proxy agent is configured: requests go straight to the endpoint.
 * - Errors never include request headers or the raw network error text.
 */
export async function sendFetch(
  fetchImpl: FetchLike,
  providerLabel: string,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
  timeoutMs = CONNECT_TIMEOUT_MS,
): Promise<Response> {
  if (signal?.aborted) throw new RequestAbortedError();

  const timeout = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    timeout.abort();
  }, timeoutMs);

  const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: combined, redirect: 'manual' });
  } catch (error) {
    clearTimeout(timer);
    throw mapNetworkError(error, providerLabel, url, Boolean(signal?.aborted), timedOut, timeoutMs);
  }
  clearTimeout(timer);

  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    try {
      await response.body?.cancel();
    } catch {
      // ignore
    }
    throw new ProviderError(
      `${providerLabel} tried to redirect the request. keyhush blocked it so your key stayed on the selected host.`,
      { kind: 'redirect', hint: 'Use the final endpoint URL directly instead.', provider: providerLabel },
    );
  }

  return response;
}

/** Read at most `limit` bytes of text from a response and cancel the rest. */
export async function readTextLimited(response: Response, limit = 64_000): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    return text.slice(0, limit);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = '';
  let total = 0;
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      if (!value) continue;
      total += value.byteLength;
      result += decoder.decode(value, { stream: true });
      if (total >= limit) break;
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  result += decoder.decode();
  return result.slice(0, limit);
}

function pickErrorDetail(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return null;
  const error = value.error;
  if (typeof error === 'string') return error;
  if (isRecord(error)) {
    if (typeof error.message === 'string') return error.message;
    if (typeof error.error === 'string') return error.error;
  }
  if (typeof value.message === 'string') return value.message;
  if (typeof value.detail === 'string') return value.detail;
  return null;
}

/** Extract a short, key-safe error message from a provider error body. */
export function extractErrorDetail(raw: string): string {
  let detail = '';
  try {
    const parsed: unknown = JSON.parse(raw);
    detail = pickErrorDetail(parsed) ?? '';
  } catch {
    detail = raw.replace(/<[^>]*>/g, ' ');
  }
  // Redact BEFORE shortening, so a key near the cut cannot slip through.
  detail = redactText(detail).replace(/\s+/g, ' ').trim();
  if (detail.length > 300) detail = `${detail.slice(0, 300)}…`;
  return detail;
}

export function classifyHttpError(status: number, detail: string): { kind: ProviderErrorKind; hint?: string } {
  const looksLikeKeyProblem = /api[\s_-]?key|unauthori[sz]ed|authentication|invalid.*key|incorrect.*key/i.test(detail);
  const looksLikeModelProblem =
    /model_not_found|unknown model|no such model|invalid model|does not have the model/i.test(detail) ||
    /\bmodel\b.{0,80}\b(?:not found|does not exist|doesn't exist|is not available|not available|is invalid|not supported|unknown|invalid)\b/i.test(
      detail,
    );

  if ((status === 400 || status === 401 || status === 403) && looksLikeKeyProblem) {
    return {
      kind: 'auth',
      hint: 'Check your API key. Run `keyhush init` to save a new one, or update the environment variable.',
    };
  }
  if (status === 401 || status === 403) {
    return {
      kind: 'auth',
      hint: 'Check your API key. Run `keyhush init` to save a new one, or update the environment variable.',
    };
  }
  if ((status === 400 || status === 404 || status === 422) && looksLikeModelProblem) {
    return {
      kind: 'missing_model',
      hint: 'Check the model ID with /models, then set it with /model <id>.',
    };
  }
  if (status === 404) {
    return { kind: 'not_found', hint: 'Check the model ID with /models, then set it with /model <id>.' };
  }
  if (status === 429) {
    return {
      kind: 'rate_limit',
      hint: 'Rate limit or quota reached. Wait and try again, or pick another model with /models.',
    };
  }
  if (status === 400 || status === 422) {
    return {
      kind: 'bad_request',
      hint: 'Check the model ID. If the conversation is long, /clear starts a fresh one.',
    };
  }
  if (status >= 500) {
    return { kind: 'server', hint: 'The provider had a server problem. Try again soon.' };
  }
  return { kind: 'http' };
}

function modelFromDetail(detail: string): string | undefined {
  const after = detail.match(/\bmodel\s*[:=]\s*([A-Za-z0-9][\w.:/@-]{0,120})/i);
  if (after?.[1]) return after[1];
  const quoted = detail.match(/model\s+["'`]([^"'`\s]{1,120})["'`]/i);
  if (quoted?.[1]) return quoted[1];
  const plain = detail.match(
    /model\s+([A-Za-z0-9][\w.:/@-]{0,120})\s+(?:was\s+|is\s+)?(?:not found|does not exist|doesn't exist|is not available|not available|is invalid|not supported)/i,
  );
  if (plain?.[1]) return plain[1];
  const reverse = detail.match(
    /["'`]([^"'`\s]{1,120})["'`]\s+(?:model\s+)?(?:was\s+)?(?:not found|does not exist|doesn't exist)/i,
  );
  return reverse?.[1];
}

export function buildHttpError(providerLabel: string, status: number, detail: string): ProviderError {
  const { kind, hint } = classifyHttpError(status, detail);
  const suffix = detail ? `: ${detail}` : '';
  const model = kind === 'missing_model' ? modelFromDetail(detail) : undefined;
  return new ProviderError(`${providerLabel} returned HTTP ${status}${suffix}`, {
    kind,
    hint,
    status,
    provider: providerLabel,
    ...(model ? { model } : {}),
  });
}

/** Read an error response and build a safe ProviderError. Never throws. */
export async function httpErrorFromResponse(providerLabel: string, response: Response): Promise<ProviderError> {
  let detail = '';
  try {
    detail = extractErrorDetail(await readTextLimited(response));
  } catch {
    detail = '';
  }
  return buildHttpError(providerLabel, response.status, detail);
}

export async function throwHttpError(providerLabel: string, response: Response): Promise<never> {
  throw await httpErrorFromResponse(providerLabel, response);
}

/** Convert an error thrown while reading a stream into a safe error. */
export function asStreamError(providerLabel: string, error: unknown, signal?: AbortSignal): Error {
  if (signal?.aborted || isAbortError(error)) return new RequestAbortedError();
  if (error instanceof KeyhushError) return error;
  return new ProviderError(`${providerLabel} connection was interrupted while streaming.`, {
    kind: 'network',
    hint: 'Check your connection and try again.',
    provider: providerLabel,
  });
}

/** Read JSON safely. Parse errors never include the response body. */
export function parseJsonResponse(providerLabel: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ProviderError(`${providerLabel} returned a response keyhush could not read.`, {
      kind: 'stream',
      hint: 'Try again. If it keeps happening, check that the endpoint is OpenAI-compatible.',
      provider: providerLabel,
    });
  }
}
