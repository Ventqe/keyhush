import { ProviderError, RequestAbortedError, isAbortError } from '../errors.js';

export interface SseEvent {
  event: string;
  data: string;
}

/** Default idle timeout for each body read. Reset after every chunk. */
export const STREAM_IDLE_TIMEOUT_MS = 60_000;

export interface StreamReadOptions {
  /** Maximum time to wait for the next chunk. Zero or negative disables the timer. */
  idleTimeoutMs?: number;
  /** Cancels the pending read. */
  signal?: AbortSignal;
  /** Provider name used in plain timeout messages. */
  providerLabel?: string;
}

function timeoutText(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} milliseconds`;
  return `${Math.max(1, Math.round(ms / 1000))} seconds`;
}

export function streamTimeoutError(providerLabel: string, timeoutMs: number): ProviderError {
  return new ProviderError(`${providerLabel} stopped sending data for ${timeoutText(timeoutMs)}.`, {
    kind: 'timeout',
    hint: 'Check your connection and try again.',
    provider: providerLabel,
  });
}

/**
 * Read one chunk with an idle timeout. The timer starts before the read and
 * is cleared as soon as a chunk or error arrives. On timeout the reader is
 * cancelled and a clear ProviderError is thrown.
 */
export async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
  providerLabel: string,
  signal?: AbortSignal,
): Promise<{ done: boolean; value?: Uint8Array }> {
  if (signal?.aborted) throw new RequestAbortedError();
  if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0) return reader.read();

  return await new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const fail = (error: Error, cancel: boolean): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (cancel) void reader.cancel().catch(() => undefined);
      reject(error);
    };
    const onAbort = (): void => fail(new RequestAbortedError(), true);

    timer = setTimeout(() => fail(streamTimeoutError(providerLabel, idleTimeoutMs), true), idleTimeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (signal?.aborted || isAbortError(error)) reject(new RequestAbortedError());
        else reject(error);
      },
    );
  });
}

/**
 * Parse a Server-Sent Events stream. Handles chunks split at any byte,
 * multi-line data, comments, CRLF and LF, and an optional final blank line.
 * Callers can `break` early; the reader is then cancelled and released.
 * Each body read has an idle timeout that resets on every chunk.
 */
export async function* readSse(
  body: ReadableStream<Uint8Array> | null,
  options: StreamReadOptions = {},
): AsyncGenerator<SseEvent> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const idleTimeoutMs = options.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  const providerLabel = options.providerLabel ?? 'The provider';
  let buffer = '';
  let eventName = '';
  let dataLines: string[] = [];
  let finished = false;

  const flush = (): SseEvent | null => {
    if (dataLines.length === 0) {
      eventName = '';
      return null;
    }
    const event: SseEvent = { event: eventName || 'message', data: dataLines.join('\n') };
    eventName = '';
    dataLines = [];
    return event;
  };

  const handleLine = (rawLine: string): SseEvent | null => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') return flush();
    if (line.startsWith(':')) return null; // comment / keep-alive

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
    return null;
  };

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
      buffer += decoder.decode(value, { stream: true });

      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline === -1) break;
        const rawLine = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const event = handleLine(rawLine);
        if (event) yield event;
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const rawLine of buffer.split('\n')) {
        const event = handleLine(rawLine);
        if (event) yield event;
      }
    }
    const last = flush();
    if (last) yield last;
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Parse newline-delimited text (for Ollama NDJSON and plain-line streams). */
export async function* readTextLines(
  body: ReadableStream<Uint8Array> | null,
  options: StreamReadOptions = {},
): AsyncGenerator<string> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const idleTimeoutMs = options.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  const providerLabel = options.providerLabel ?? 'The provider';
  let buffer = '';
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
      buffer += decoder.decode(value, { stream: true });

      for (;;) {
        const newline = buffer.indexOf('\n');
        if (newline === -1) break;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        yield line.endsWith('\r') ? line.slice(0, -1) : line;
      }
    }

    buffer += decoder.decode();
    if (buffer.length > 0) yield buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Make a Response body from text chunks. Used by tests and demos. */
export function streamFromChunks(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}
