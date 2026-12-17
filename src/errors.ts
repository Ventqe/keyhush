import { redactText } from './security/secrets.js';

export interface KeyhushErrorOptions {
  hint?: string;
  cause?: unknown;
}

export class KeyhushError extends Error {
  readonly hint?: string;

  constructor(message: string, options: KeyhushErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'KeyhushError';
    this.hint = options.hint;
  }
}

export type ProviderErrorKind =
  | 'aborted'
  | 'auth'
  | 'bad_request'
  | 'blocked'
  | 'empty'
  | 'http'
  | 'interrupted'
  | 'missing_model'
  | 'network'
  | 'not_found'
  | 'not_running'
  | 'rate_limit'
  | 'redirect'
  | 'server'
  | 'stream'
  | 'timeout'
  | 'truncated';

export interface ProviderErrorOptions {
  kind: ProviderErrorKind;
  hint?: string;
  status?: number;
  cause?: unknown;
  /** Optional provider label and model name, used for plain-language messages. */
  provider?: string;
  model?: string;
}

export class ProviderError extends KeyhushError {
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly provider?: string;
  readonly model?: string;

  constructor(message: string, options: ProviderErrorOptions) {
    super(redactText(message), { hint: options.hint, cause: options.cause });
    this.name = 'ProviderError';
    this.kind = options.kind;
    this.status = options.status;
    this.provider = options.provider;
    this.model = options.model;
  }
}

export class ConfigSecurityError extends KeyhushError {
  constructor(message: string, options: KeyhushErrorOptions = {}) {
    super(message, options);
    this.name = 'ConfigSecurityError';
  }
}

export class ConfigError extends KeyhushError {
  constructor(message: string, options: KeyhushErrorOptions = {}) {
    super(message, options);
    this.name = 'ConfigError';
  }
}

export class KeyStoreError extends KeyhushError {
  constructor(message: string, options: KeyhushErrorOptions = {}) {
    super(redactText(message), options);
    this.name = 'KeyStoreError';
  }
}

/** The OS keychain cannot be used here. A file fallback is allowed. */
export class KeychainUnavailableError extends Error {
  constructor(message = 'The OS keychain is not available.') {
    super(message);
    this.name = 'KeychainUnavailableError';
  }
}

/** The OS keychain exists but refused access (locked, denied). Do not fall back. */
export class KeychainAccessError extends KeyStoreError {
  constructor(message: string) {
    super(message);
    this.name = 'KeychainAccessError';
  }
}

export class RequestAbortedError extends Error {
  constructor() {
    super('Request stopped.');
    this.name = 'AbortError';
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof RequestAbortedError || (error instanceof Error && error.name === 'AbortError');
}

export interface ErrorInfo {
  message: string;
  hint?: string;
}

const ANSI_ESCAPE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g;
const PROVIDER_LABELS = [
  'Google Gemini',
  'Custom endpoint',
  'OpenRouter',
  'DeepSeek',
  'Together AI',
  'Cerebras',
  'Anthropic',
  'OpenAI',
  'Mistral',
  'Ollama',
  'LM Studio',
  'llama.cpp',
  'xAI',
  'Groq',
];
const KNOWN_PROVIDER_CODES =
  /\b(?:model_not_found|invalid_api_key|incorrect_api_key|api_key_invalid|rate_limit_exceeded|insufficient_quota|invalid_request_error|authentication_error|permission_error|not_found_error|overloaded_error|api_error|server_error|invalid_model|unknown_model|ECONN[A-Z]+|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR_[A-Z_]+)\b/g;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE, '');
}

function stripControls(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function stripStackLines(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((line) => {
    const trimmed = line.trim();
    if (/^at\s+/.test(trimmed)) return false;
    if (/^Node\.js v\d+/i.test(trimmed)) return false;
    if (/^File ".+", line \d+/.test(trimmed)) return false;
    if (/^Traceback \(most recent call last\):/i.test(trimmed)) return false;
    if (/^Caused by:\s*$/i.test(trimmed)) return false;
    return true;
  });
  return kept.join(' ');
}

function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function ensureSentence(text: string): string {
  const trimmed = normalizeSpaces(text);
  if (!trimmed) return '';
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function looksLikeHtml(text: string): boolean {
  return /<(?:!doctype\s+html|html|head|body|div|p|span|h[1-6]|script|style|title|meta|br)\b/i.test(text) || /<\/?[a-z][^>]*>/i.test(text);
}

function cleanHtml(text: string): string {
  return text
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

interface JsonInspect {
  message: string;
  code: string;
}

function inspectJsonValue(value: unknown, depth = 0): JsonInspect {
  if (depth > 4) return { message: '', code: '' };
  if (typeof value === 'string') return { message: value, code: '' };
  if (!isRecord(value)) return { message: '', code: '' };
  let code = '';
  for (const key of ['code', 'type', 'status']) {
    if (typeof value[key] === 'string' && value[key]) code += ` ${value[key]}`;
  }
  for (const key of ['error', 'detail', 'data']) {
    if (!(key in value)) continue;
    const inner = value[key];
    if (typeof inner === 'string' && inner.trim()) {
      return { message: inner, code: code.trim() };
    }
    if (isRecord(inner)) {
      const nested = inspectJsonValue(inner, depth + 1);
      if (nested.message) return { message: nested.message, code: `${code} ${nested.code}`.trim() };
      code += ` ${nested.code}`;
    }
  }
  for (const key of ['message', 'error_description', 'reason', 'detail']) {
    if (typeof value[key] === 'string' && value[key].trim()) {
      return { message: value[key], code: code.trim() };
    }
  }
  return { message: '', code: code.trim() };
}

interface JsonExtraction {
  text: string;
  hadJson: boolean;
  message: string;
  codes: string;
}

function extractJson(text: string): JsonExtraction {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return { text, hadJson: false, message: '', codes: '' };
  }
  const slice = text.slice(start, end + 1);
  try {
    const parsed: unknown = JSON.parse(slice);
    const info = inspectJsonValue(parsed);
    const outside = normalizeSpaces(`${text.slice(0, start)} ${text.slice(end + 1)}`);
    return {
      text: outside,
      hadJson: true,
      message: normalizeSpaces(info.message),
      codes: `${info.code} ${slice}`.toLowerCase(),
    };
  } catch {
    if (/^\s*[{[]/.test(slice) || /"[a-zA-Z_]+"\s*:/.test(slice)) {
      let without = text;
      for (let pass = 0; pass < 4; pass++) {
        const next = without.replace(/\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g, ' ');
        if (next === without) break;
        without = next;
      }
      return {
        text: normalizeSpaces(without),
        hadJson: true,
        message: '',
        codes: slice.toLowerCase(),
      };
    }
    return { text, hadJson: false, message: '', codes: '' };
  }
}

interface CleanedBase {
  text: string;
  hadJson: boolean;
  codes: string;
  hadHtml: boolean;
}

function cleanBase(input: unknown): CleanedBase {
  const rawInput = typeof input === 'string' ? input : String(input ?? '');
  let text = redactText(rawInput);
  text = stripAnsi(text);
  text = stripStackLines(text);
  text = stripControls(text);
  const json = extractJson(text);
  const joined = json.hadJson ? [json.text, json.message].filter(Boolean).join(' ') : text;
  const hadHtml = looksLikeHtml(joined);
  const cleanedText = hadHtml ? cleanHtml(joined) : joined;
  return {
    text: normalizeSpaces(cleanedText),
    hadJson: json.hadJson,
    codes: json.codes,
    hadHtml,
  };
}

function stripDetailCodes(text: string): string {
  let value = text;
  value = value.replace(/\s*\([A-Z][A-Z0-9_]{2,}\)/g, ' ');
  value = value.replace(KNOWN_PROVIDER_CODES, ' ');
  value = value.replace(/\b[a-z0-9]+(?:_[a-z0-9]+){2,}\b/g, ' ');
  value = value.replace(/\bHTTP\s+\d{3}\b\s*:?\s*/gi, ' ');
  return value;
}

function cleanDetail(raw: string, providerLabel?: string): string {
  const base = cleanBase(raw);
  let text = base.text;
  if (!text) return '';
  if (providerLabel) {
    const label = escapeRegExp(providerLabel);
    text = text.replace(new RegExp(`^${label}\\s+returned\\s+HTTP\\s+\\d{1,3}\\s*:?\\s*`, 'i'), '');
    text = text.replace(new RegExp(`^${label}\\s+reported an error:\\s*`, 'i'), '');
  }
  text = stripDetailCodes(text);
  text = normalizeSpaces(text)
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/^[\s:;,-]+/, '')
    .replace(/\breturned\s*$/i, '')
    .trim();
  if (!text) return '';
  if (text.length > 180) text = `${text.slice(0, 177).trimEnd()}...`;
  return redactText(text);
}

function sanitizeHint(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const base = cleanBase(raw);
  let text = normalizeSpaces(base.text);
  if (!text) return undefined;
  if (text.length > 240) text = `${text.slice(0, 237).trimEnd()}...`;
  return redactText(text);
}

function inferProvider(error: ProviderError, raw: string): string | undefined {
  if (error.provider && error.provider.trim()) return error.provider.trim();
  for (const label of PROVIDER_LABELS) {
    if (raw.startsWith(`${label} `) || raw.startsWith(`${label}.`) || raw.includes(` ${label} `)) {
      return label;
    }
  }
  const named = raw.match(/^No API key found for (.+?)\./);
  if (named?.[1]) return named[1];
  const lead = raw.match(
    /^([A-Z][A-Za-z ]{1,24})\s+(?:returned HTTP|returned a|did not respond|reported an error|sent a streamed|connection was|tried to redirect)/,
  );
  if (lead?.[1] && !/^The$/.test(lead[1].trim())) return lead[1].trim();
  return undefined;
}

function extractModel(error: ProviderError, raw: string): string | undefined {
  if (error.model && error.model.trim()) return redactText(error.model.trim());
  const quoted = raw.match(/model\s+["'`]([^"'`\s]{1,120})["'`]/i);
  if (quoted?.[1]) return redactText(quoted[1]);
  const plain = raw.match(
    /model\s+([A-Za-z0-9][\w.:/@-]{0,120})\s+(?:was\s+|is\s+)?(?:not found|does not exist|doesn't exist|is not available|not available|is invalid|not supported)/i,
  );
  if (plain?.[1]) return redactText(plain[1]);
  const reverse = raw.match(
    /["'`]([^"'`\s]{1,120})["'`]\s+(?:model\s+)?(?:was\s+)?(?:not found|does not exist|doesn't exist)/i,
  );
  if (reverse?.[1]) return redactText(reverse[1]);
  return undefined;
}

function normalizedForCompare(text: string): string {
  return normalizeSpaces(text.toLowerCase()).replace(/[.,;:!?]+$/g, '');
}

function appendDetail(base: string, detail: string): string {
  if (!detail) return base;
  if (normalizedForCompare(base).includes(normalizedForCompare(detail))) return base;
  const ending = /[.!?]$/.test(detail) ? '' : '.';
  return `${base} Details: ${detail}${ending}`;
}

function appendUnique(base: string, extra: string | undefined): string {
  if (!extra) return base;
  if (normalizedForCompare(base).includes(normalizedForCompare(extra))) return base;
  return `${base} ${ensureSentence(extra)}`;
}

function subject(label: string | undefined): string {
  return label ?? 'The provider';
}

function isMissingKeyMessage(raw: string): boolean {
  return /\bno api key\b|\bmissing api key\b|\bapi key (?:is )?(?:missing|not found)\b/i.test(raw);
}

function isCostCapMessage(text: string): boolean {
  return /(?:cost|spend) cap|cap reached|cap exceeded|spending limit/i.test(text);
}

function describeCostCap(readable: string, hint?: string): ErrorInfo {
  let message: string;
  if (!readable || /^(?:cost|spend) cap reached\.?$/i.test(readable)) {
    message = 'You reached your cost cap.';
  } else {
    message = ensureSentence(readable);
  }
  if (!/\/cost cap/i.test(message)) {
    message = `${message} Raise or remove the cap with \`/cost cap <amount>\` or \`/cost cap off\`, then try again.`;
  } else if (!/raise|clear|remove|turn it off|try again/i.test(message)) {
    message = `${message} Try again after changing the cap.`;
  }
  return hint ? { message, hint } : { message };
}

function describeProviderError(error: ProviderError): ErrorInfo {
  const raw = redactText(error.message);
  const label = inferProvider(error, raw);
  const who = subject(label);
  const detail = cleanDetail(raw, label);
  const hint = sanitizeHint(error.hint);
  const model = extractModel(error, raw);
  const result = (message: string): ErrorInfo => (hint ? { message, hint } : { message });

  switch (error.kind) {
    case 'auth': {
      if (isMissingKeyMessage(raw)) {
        const missing = raw.match(/No API key found for (.+?)\./i);
        const target = missing?.[1] ?? label ?? 'this provider';
        const what = `No API key found for ${target}.`;
        const next =
          hint && /keyhush init/i.test(hint)
            ? hint
            : 'Run `keyhush init` to save one, or set the provider API key environment variable.';
        return result(appendUnique(what, next));
      }
      const what = `${who} refused the API key.`;
      const next = 'Check the key and run `keyhush init` to save a new one.';
      return result(appendDetail(appendUnique(what, next), detail));
    }
    case 'missing_model': {
      if (/^Ollama\b/i.test(raw) && /does not have the model|not found/i.test(raw)) {
        const base = ensureSentence(detail || raw);
        const next = hint ?? `Install it first with \`ollama pull <model>\`.`;
        return result(appendUnique(base, next));
      }
      const what = model
        ? `The model "${model}" was not found on ${label ?? 'this provider'}.`
        : `The requested model was not found on ${label ?? 'this provider'}.`;
      const next = hint ?? 'Run /models to list models, or choose another with /model <id>.';
      return result(appendUnique(what, next));
    }
    case 'not_found': {
      const what = model
        ? `The model "${model}" was not found on ${label ?? 'this provider'}.`
        : `${who} could not find the model or endpoint.`;
      const next =
        hint ?? 'Run /models to list models, then set one with /model <id>.';
      return result(appendDetail(appendUnique(what, next), detail));
    }
    case 'network': {
      if (/certificate|TLS|SSL/i.test(raw)) {
        const what = label ? `Could not verify the TLS certificate for ${label}.` : 'Could not verify the TLS certificate.';
        const next = hint ?? 'Check your network or proxy, or use a valid HTTPS endpoint. Do not turn off certificate checks.';
        return result(appendUnique(what, next));
      }
      const what = label ? `Cannot reach ${label}.` : 'Cannot reach the service.';
      const next = hint ?? 'Check your internet connection and try again.';
      return result(appendUnique(what, next));
    }
    case 'timeout': {
      const what = label ? `${label} did not respond in time.` : 'The service did not respond in time.';
      const next = hint ?? 'Check your internet connection and the endpoint, then try again.';
      return result(appendUnique(what, next));
    }
    case 'rate_limit': {
      if (hint && /add credits|raise the limit|switch provider/i.test(hint)) {
        const what = `${who} account is out of credits or over its limit.`;
        const next = 'Add credits, raise the limit, or switch provider with /provider.';
        return result(appendDetail(appendUnique(what, next), detail));
      }
      const what = `${who} is rate limiting requests right now.`;
      const next = 'Wait a moment and try again. If it keeps happening, check your provider quota or billing.';
      return result(appendDetail(appendUnique(what, next), detail));
    }
    case 'not_running': {
      const localDetail = detail || raw;
      if (/^Ollama\b/i.test(localDetail)) {
        const what = ensureSentence(localDetail);
        const next =
          hint && /ollama serve/i.test(hint)
            ? hint
            : 'Start it with `ollama serve`, then try again. Install it from https://ollama.com/download if needed.';
        return result(appendUnique(what, next));
      }
      const what = /not running/i.test(localDetail)
        ? ensureSentence(localDetail)
        : label
          ? `${label} is not running.`
          : 'The local model server is not running.';
      const next = hint ?? 'Start the local server, then try again.';
      return result(appendUnique(what, next));
    }
    case 'empty': {
      const what = /empty reply/i.test(detail || raw)
        ? 'The provider returned an empty reply.'
        : 'The provider returned an empty reply.';
      const next = hint ?? 'Try again, or pick another model with /models.';
      return result(appendUnique(what, next));
    }
    case 'bad_request': {
      if (/no base url/i.test(raw)) {
        const base = 'No custom endpoint is configured.';
        const next = hint ?? 'Run `keyhush init` and choose Custom endpoint.';
        return result(appendUnique(base, next));
      }
      const what = `${who} could not accept this request.`;
      const next = hint ?? 'Check the model ID, then try again.';
      return result(appendDetail(appendUnique(what, next), detail));
    }
    case 'server': {
      const what = `${who} had a server problem.`;
      const next = 'Wait a moment and try again.';
      return result(appendDetail(appendUnique(what, next), detail));
    }
    case 'redirect': {
      const what = /redirect/i.test(detail || raw)
        ? ensureSentence(detail || raw)
        : `${who} tried to redirect the request. keyhush blocked it so your key stayed on the selected host.`;
      const next = hint ?? 'Use the final endpoint URL directly instead.';
      return result(appendUnique(what, next));
    }
    case 'stream': {
      if (/reported an error:/i.test(raw)) {
        const reportedDetail = cleanDetail(raw.replace(/^.*?reported an error:\s*/i, ''), label);
        const looksRateLimited = /rate limit|quota/i.test(reportedDetail);
        const what = `${who} reported an error.`;
        const next = looksRateLimited
          ? 'Wait a moment and try again. If it keeps happening, check your provider quota or billing.'
          : hint ?? 'Try again. If it keeps happening, check the model and provider settings.';
        const message = appendUnique(what, next);
        return result(reportedDetail ? appendDetail(message, reportedDetail) : message);
      }
      if (/connection was interrupted|interrupted while/i.test(raw)) {
        const what = label ? `${label} connection was interrupted while streaming.` : 'The connection was interrupted while streaming.';
        const next = hint ?? 'Check your connection and try again.';
        return result(appendUnique(what, next));
      }
      if (/unexpected format|unexpected/i.test(raw)) {
        const what = `${who} returned data keyhush could not read.`;
        const next = hint ?? 'Try again. If it keeps happening, check that the provider is working.';
        return result(appendUnique(what, next));
      }
      const what = /keyhush could not read/i.test(raw)
        ? ensureSentence(detail || raw)
        : `${who} sent a reply keyhush could not read.`;
      const next = hint ?? 'Try again. If it keeps happening, check that the endpoint is OpenAI-compatible.';
      return result(appendUnique(what, next));
    }
    case 'http': {
      const what = `${who} returned an error.`;
      const next = hint ?? 'Try again. If it keeps happening, run `keyhush init` to check your setup.';
      return result(appendDetail(appendUnique(what, next), detail));
    }
    case 'truncated': {
      const what = detail || raw ? ensureSentence(detail || raw) : `${who} stopped the reply before it finished.`;
      const next = hint ?? 'Ask for a shorter answer, or use /clear to start a fresh conversation.';
      return result(appendUnique(what, next));
    }
    case 'blocked': {
      const what = detail || raw ? ensureSentence(detail || raw) : `${who} blocked the reply.`;
      const next = hint ?? 'Rephrase your message and try again.';
      return result(appendUnique(what, next));
    }
    case 'interrupted': {
      const what = detail || raw ? ensureSentence(detail || raw) : `${who} connection closed before the reply finished.`;
      const next = hint ?? 'Check your connection and try again.';
      return result(appendUnique(what, next));
    }
    case 'aborted': {
      const what = /stopped/i.test(detail || raw) ? ensureSentence(detail || raw) : 'The request was stopped.';
      return result(what);
    }
    default: {
      const what = detail || `${who} returned an error.`;
      const next = hint ?? 'Try again. If it keeps happening, run `keyhush init` to check your setup.';
      return result(appendUnique(ensureSentence(what), next));
    }
  }
}

function rawTextOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (isRecord(error)) {
    const parts: string[] = [];
    if (typeof error.message === 'string' && error.message) parts.push(error.message);
    if (typeof error.error === 'string' && error.error) parts.push(error.error);
    else if (isRecord(error.error) && typeof error.error.message === 'string' && error.error.message) {
      parts.push(error.error.message);
    }
    if (typeof error.detail === 'string' && error.detail) parts.push(error.detail);
    try {
      parts.push(JSON.stringify(error));
    } catch {
      // ignore objects that cannot be serialized
    }
    const joined = normalizeSpaces(parts.join(' '));
    if (joined) return joined;
  }
  return String(error ?? '');
}

function defaultFallbackNext(): string {
  return 'Try again. If it keeps happening, run `keyhush init` to check your setup.';
}

function describeUnknown(error: unknown, hint?: string): ErrorInfo {
  const raw = rawTextOf(error);
  const base = cleanBase(raw);
  const signals = `${raw} ${base.codes}`.toLowerCase();
  const readable = base.text;
  const result = (message: string): ErrorInfo => (hint ? { message, hint } : { message });

  if (isCostCapMessage(signals)) return describeCostCap(readable, hint);

  if (/(?:ollama).*(?:not running|econnrefused|11434)|econnrefused.*11434/i.test(signals)) {
    return result(
      appendUnique(
        'Ollama is not running at http://localhost:11434.',
        'Start it with `ollama serve`, then try again. Install it from https://ollama.com/download if needed.',
      ),
    );
  }
  if (isMissingKeyMessage(signals)) {
    return result(
      appendUnique(
        'No API key was found for this provider.',
        'Run `keyhush init` to save one, or set the provider API key environment variable.',
      ),
    );
  }
  if (/invalid api key|incorrect api key|api[ _-]?key[_ ]?(?:invalid|incorrect)|unauthorized|authentication (?:failed|error)|\b401\b/.test(signals)) {
    return result(
      appendUnique(
        'The provider refused the API key.',
        'Check the key and run `keyhush init` to save a new one.',
      ),
    );
  }
  if (/model[_ ]not[_ ]found|model.*not found|model.*does not exist|unknown model|no such model|invalid model/.test(signals)) {
    const fake = new ProviderError(readable || 'Missing model.', { kind: 'missing_model' });
    const model = extractModel(fake, readable || raw);
    const what = model
      ? `The model "${model}" was not found.`
      : 'The requested model was not found.';
    return result(appendUnique(what, 'Run /models to list models, or choose another with /model <id>.'));
  }
  if (/rate[_ -]?limit|too many requests|\b429\b|quota exceeded|insufficient[_ ]quota/.test(signals)) {
    return result(
      appendUnique(
        'The provider is rate limiting requests right now.',
        'Wait a moment and try again. If it keeps happening, check your provider quota or billing.',
      ),
    );
  }
  if (/timed out|timeout|etimedout/.test(signals)) {
    return result(
      appendUnique(
        'The service did not respond in time.',
        'Check your internet connection and try again.',
      ),
    );
  }
  if (/network|econnrefused|enotfound|eai_again|econnreset|etimedout|fetch failed|socket hang up|failed to fetch/.test(signals)) {
    return result(
      appendUnique('Cannot reach the service.', 'Check your internet connection and try again.'),
    );
  }
  if (base.hadHtml) {
    return result(
      appendUnique(
        'The service returned a response keyhush could not read.',
        defaultFallbackNext(),
      ),
    );
  }
  if (/unexpected token|json|parse|could not read/i.test(signals) && (!readable || /[{}[\]<>]/.test(readable) || /unexpected token/i.test(readable))) {
    return result(
      appendUnique(
        'The service returned a response keyhush could not read.',
        defaultFallbackNext(),
      ),
    );
  }
  const detail = cleanDetail(readable);
  const looksLikeCode =
    !detail ||
    /^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(detail) ||
    /^[A-Z][A-Z0-9_]{3,}$/.test(detail) ||
    /^[A-Za-z]*Error$/.test(detail);
  if (looksLikeCode) {
    return result(appendUnique('Something went wrong.', defaultFallbackNext()));
  }
  return result(appendUnique(`Something went wrong: ${ensureSentence(detail)}`, defaultFallbackNext()));
}

/** Turn any thrown value into display-safe text. Keys are always masked. */
export function describeError(error: unknown): ErrorInfo {
  if (error instanceof ProviderError) return describeProviderError(error);
  if (error instanceof KeyhushError) {
    const base = cleanBase(error.message);
    const hint = sanitizeHint(error.hint);
    let message: string;
    if (isCostCapMessage(`${error.message} ${error.hint ?? ''}`)) {
      return describeCostCap(base.text, hint);
    }
    if (!base.text) {
      message = appendUnique('Something went wrong.', defaultFallbackNext());
    } else {
      message = ensureSentence(base.text);
      if (hint) message = appendUnique(message, hint);
    }
    return hint ? { message, hint } : { message };
  }
  return describeUnknown(error);
}

/** Join an error message and its next-step hint into one clean single line. */
export function formatErrorText(info: ErrorInfo): string {
  const message = redactText(normalizeSpaces(stripAnsi(String(info.message ?? ''))));
  const hint = info.hint ? redactText(normalizeSpaces(stripAnsi(String(info.hint ?? '')))) : '';
  if (!message) return ensureSentence(hint);
  if (!hint) return message;
  if (normalizedForCompare(message).includes(normalizedForCompare(hint))) return message;
  return `${message.replace(/\s+$/g, '')} ${ensureSentence(hint)}`;
}
