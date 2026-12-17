import { KeyhushError, ProviderError, RequestAbortedError, isAbortError } from '../errors.js';
import type { ProviderErrorKind } from '../errors.js';
import { redactText } from '../security/secrets.js';
import { hostOf } from './catalog.js';
import { STREAM_IDLE_TIMEOUT_MS, readChunkWithIdleTimeout, streamTimeoutError } from './stream.js';
import type { FetchLike, TextHandler } from './types.js';

export const CONNECT_TIMEOUT_MS = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function findNetworkCode(value: unknown, depth = 0): string | undefined {
  if (depth > 4) return undefined;
  if (!isRecord(value) && !(value instanceof Error)) return undefined;
  const record = value as { code?: unknown; cause?: unknown };
  if (typeof record.code === 'string') return record.code;
  if (isRecord(record.cause)) {
    const nested = findNetworkCode(record.cause, depth + 1);
    if (nested) return nested;
  } else if (record.cause instanceof Error) {
    const nested = findNetworkCode(record.cause, depth + 1);
    if (nested) return nested;
  }
  return undefined;
}

const TLS_CODE_RE =
  /^(?:CERT_[A-Z_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?|ERR_TLS_CERT_ALTNAME_INVALID|ERR_SSL_[A-Z_]+|CERT_UNTRUSTED|HOSTNAME_MISMATCH)$/;
const TLS_MESSAGE_RE =
  /\b(?:CERT_[A-Z_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?|ERR_TLS_CERT_ALTNAME_INVALID|ERR_SSL_[A-Z_]+|certificate (?:has expired|is not yet valid|verify|verification)|self[- ]signed certificate|unable to verify the first certificate)\b/i;

function messageOf(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (isRecord(value) && typeof value.message === 'string') return value.message;
  return '';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

  const code = findNetworkCode(error);
  const causeText = `${messageOf(error)} ${messageOf(isRecord(error) ? error.cause : undefined)}`;
  if ((code && TLS_CODE_RE.test(code)) || TLS_MESSAGE_RE.test(causeText)) {
    return new ProviderError(
      `Could not verify the TLS certificate for ${hostOf(url)}${code ? ` (${code})` : ''}.`,
      {
        kind: 'network',
        hint: 'Check your network or proxy, or use a valid HTTPS endpoint. Do not turn off certificate checks.',
        provider: providerLabel,
      },
    );
  }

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

export interface FetchRetryOptions {
  timeoutMs?: number;
  /** Number of extra attempts after the first. Default 2. */
  maxRetries?: number;
  baseDelayMs?: number;
  /** Do not wait longer than this from a Retry-After header. Default 5 seconds. */
  maxRetryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Parse a Retry-After header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? Math.max(0, Math.round(seconds * 1000)) : null;
  }
  const date = Date.parse(trimmed);
  if (!Number.isFinite(date)) return null;
  return Math.max(0, date - now);
}

const RETRYABLE_STATUS = new Set([500, 502, 503, 504]);

/**
 * sendFetch with short retries before any response body is read.
 * Network errors are retried; 429/5xx responses are retried when Retry-After
 * is present or with short exponential backoff. Certificate errors are never retried.
 */
export async function sendFetchWithRetry(
  fetchImpl: FetchLike,
  providerLabel: string,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
  options: FetchRetryOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? CONNECT_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 200;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 5_000;
  const wait = options.sleep ?? sleep;

  for (let attempt = 0; ; attempt++) {
    const backoff = baseDelayMs * 2 ** attempt;
    let response: Response;
    try {
      response = await sendFetch(fetchImpl, providerLabel, url, init, signal, timeoutMs);
    } catch (error) {
      const retryable =
        error instanceof ProviderError &&
        error.kind === 'network' &&
        !/TLS certificate/i.test(error.message);
      if (!retryable || attempt >= maxRetries || signal?.aborted) throw error;
      await wait(backoff);
      continue;
    }

    if (attempt < maxRetries && (response.status === 429 || RETRYABLE_STATUS.has(response.status))) {
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      // A 429 without Retry-After is returned to the user at once. With a
      // Retry-After header, wait and try again while the wait stays short.
      const delay = retryAfter ?? (response.status === 429 ? null : backoff);
      if (delay !== null && delay <= maxRetryDelayMs) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        await wait(delay);
        continue;
      }
    }
    return response;
  }
}

/** Read at most `limit` bytes of text from a response and cancel the rest. */
export async function readTextLimited(
  response: Response,
  limit = 64_000,
  options: { idleTimeoutMs?: number; providerLabel?: string; signal?: AbortSignal } = {},
): Promise<string> {
  const idleTimeoutMs = options.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  const providerLabel = options.providerLabel ?? 'The provider';

  if (!response.body) {
    if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) {
      const text = await response.text();
      return text.slice(0, limit);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const text = await Promise.race([
        response.text(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(streamTimeoutError(providerLabel, idleTimeoutMs)), idleTimeoutMs);
        }),
      ]);
      return text.slice(0, limit);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = '';
  let total = 0;
  let finished = false;
  try {
    for (;;) {
      const { done, value } = await readChunkWithIdleTimeout(
        reader,
        idleTimeoutMs,
        providerLabel,
        options.signal,
      );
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

/** Retry a streamed chat request once if it fails with a network error before any text. */
export async function retryBeforeFirstText(
  signal: AbortSignal | undefined,
  run: (emit: TextHandler) => Promise<void>,
  onText: TextHandler,
  options: { maxRetries?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const maxRetries = options.maxRetries ?? 1;
  const baseDelayMs = options.baseDelayMs ?? 200;
  const wait = options.sleep ?? sleep;

  for (let attempt = 0; ; attempt++) {
    let emitted = false;
    try {
      await run((text) => {
        if (text) emitted = true;
        onText(text);
      });
      return;
    } catch (error) {
      const retryable =
        error instanceof ProviderError &&
        error.kind === 'network' &&
        /interrupted while streaming/i.test(error.message);
      if (emitted || !retryable || attempt >= maxRetries || signal?.aborted || isAbortError(error)) throw error;
      await wait(baseDelayMs * 2 ** attempt);
    }
  }
}

function pickCode(record: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  for (const key of ['code', 'type', 'status']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) parts.push(value.trim());
    else if (typeof value === 'number' && Number.isFinite(value)) parts.push(String(value));
  }
  return parts.length > 0 ? [...new Set(parts)].join(' ') : undefined;
}

function withCode(message: string, code: string | undefined): string {
  if (!code) return message;
  if (!message) return code;
  if (message.toLowerCase().includes(code.toLowerCase())) return message;
  return `${code}: ${message}`;
}

function pickErrorDetail(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return null;
  const topCode = pickCode(value);
  const error = value.error;
  if (typeof error === 'string') return withCode(error, topCode);
  if (isRecord(error)) {
    const code = pickCode(error) ?? topCode;
    if (typeof error.message === 'string') return withCode(error.message, code);
    if (typeof error.error === 'string') return withCode(error.error, code);
    if (typeof error.code === 'string' || typeof error.type === 'string') return code ?? null;
  }
  if (typeof value.message === 'string') return withCode(value.message, topCode);
  if (typeof value.detail === 'string') return withCode(value.detail, topCode);
  return topCode ?? null;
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

const BILLING_QUOTA_RE =
  /\b(?:insufficient[_ -]?quota|quota[_ -]?exceeded|exceeded (?:your )?(?:current )?quota|quota (?:has been )?(?:reached|exceeded)|resource[_ -]?exhausted|billing(?:[_ -]?(?:hard[_ -]?limit[_ -]?reached|not[_ -]?active|limit))?|insufficient[_ -]?(?:credits?|funds|balance)|credit balance|out of credits|payment[_ -]?required)\b/i;

const QUOTA_HINT =
  'Your provider account is out of credits or over its limit. Add credits, raise the limit, or switch provider with /provider.';

export function classifyHttpError(status: number, detail: string): { kind: ProviderErrorKind; hint?: string } {
  const looksLikeKeyProblem = /api[\s_-]?key|unauthori[sz]ed|authentication|invalid.*key|incorrect.*key/i.test(detail);
  const looksLikeModelProblem =
    /model_not_found|unknown model|no such model|invalid model|does not have the model/i.test(detail) ||
    /\bmodel\b.{0,80}\b(?:not found|does not exist|doesn't exist|is not available|not available|is invalid|not supported|unknown|invalid)\b/i.test(
      detail,
    );
  const looksLikeBillingQuota = BILLING_QUOTA_RE.test(detail);

  if ((status === 400 || status === 401 || status === 403) && looksLikeKeyProblem) {
    return {
      kind: 'auth',
      hint: 'Check your API key. Run `keyhush init` to save a new one, or update the environment variable.',
    };
  }
  if (status === 402 || looksLikeBillingQuota) {
    return { kind: 'rate_limit', hint: QUOTA_HINT };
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
      hint: 'Check the model ID. If the conversation is long or includes an image, /clear starts a fresh one, or remove a pending image with /image off.',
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
    detail = extractErrorDetail(await readTextLimited(response, 64_000, { providerLabel }));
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
    });
  }
}

/** Turn a provider stop reason into a clear error for truncated or blocked replies. */
export function stopReasonError(
  providerLabel: string,
  reason: string | undefined | null,
  options: { blocked?: readonly string[] } = {},
): ProviderError | null {
  if (!reason) return null;
  const normalized = reason.trim().toLowerCase();
  if (!normalized) return null;
  const normal = new Set(['stop', 'end_turn', 'eos', 'stop_sequence', 'tool_calls', 'tool_call', 'function_call', 'completed', 'complete']);
  if (normal.has(normalized)) return null;
  const truncatedReasons = /^(?:length|max_tokens|max_output_tokens|max_output|token_limit|model_context_window_exceeded)$/i;
  if (truncatedReasons.test(normalized)) {
    return new ProviderError(`${providerLabel} stopped the reply at the output limit.`, {
      kind: 'truncated',
      hint: 'Ask for a shorter answer, or use /clear to start a fresh conversation.',
      provider: providerLabel,
    });
  }
  const blockedList = new Set([
    'content_filter',
    'content-filter',
    'contentfilter',
    'safety',
    'blocked',
    'blocklist',
    'refusal',
    'recitation',
    'prohibited_content',
    'spii',
    'image_safety',
    ...(options.blocked ?? []).map((entry) => entry.toLowerCase()),
  ]);
  if (blockedList.has(normalized) || /filter|block|safety|refus|prohibited|recitation/.test(normalized)) {
    return new ProviderError(`${providerLabel} blocked the reply (${reason}).`, {
      kind: 'blocked',
      hint: 'Rephrase your message and try again.',
      provider: providerLabel,
    });
  }
  return null;
}
