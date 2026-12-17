import { inspect } from 'node:util';

/**
 * Keys longer than or equal to this are registered for redaction.
 * Shorter values would make redaction replace common words in error text.
 */
const MIN_REDACT_LENGTH = 8;

/** Family prefixes that are safe to show, so users can tell which key is meant. */
const KEY_FAMILIES: ReadonlyArray<readonly [string, string]> = [
  ['sk-', 'sk-'],
  ['gsk_', 'gsk_'],
  ['AIza', 'AIza'],
];

/**
 * Mask an API key for display. Examples:
 *   maskKey('sk-...4f2a')      -> 'sk-...4f2a'
 *   maskKey('gsk_...4f2a')     -> 'gsk_...4f2a'
 *   maskKey('a-custom-token-1234') -> '...1234'
 *   maskKey('short')           -> '****'
 */
export function maskKey(raw: string): string {
  if (!raw || raw.length < 12) return '****';
  const family = KEY_FAMILIES.find(([prefix]) => raw.startsWith(prefix));
  return `${family ? family[1] : ''}...${raw.slice(-4)}`;
}

const knownSecrets = new Set<string>();

function registerSecret(raw: string): void {
  if (raw.length >= MIN_REDACT_LENGTH) knownSecrets.add(raw);
}

function variantsOf(value: string): string[] {
  const variants = new Set<string>([value]);
  const encoded = encodeURIComponent(value);
  if (encoded !== value) variants.add(encoded);
  const base64 = Buffer.from(value, 'utf8').toString('base64');
  if (base64.length >= 12) variants.add(base64);
  return [...variants];
}

/**
 * A string wrapper that refuses to reveal its value by accident.
 * String(secret), `${secret}`, JSON.stringify({secret}) and console.log(secret)
 * all show the masked form. Only reveal() returns the raw key.
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
    registerSecret(value);
    Object.freeze(this);
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return maskKey(this.#value);
  }

  toJSON(): string {
    return maskKey(this.#value);
  }

  [inspect.custom](): string {
    return `Secret(${maskKey(this.#value)})`;
  }
}

/**
 * Token patterns that look like API keys even when they were never loaded
 * into a Secret. The replacer masks the token instead of printing it.
 */
const TOKEN_PATTERNS: ReadonlyArray<{ pattern: RegExp; replace: (match: string, ...groups: string[]) => string }> = [
  {
    // OpenAI, Anthropic and OpenRouter style keys.
    pattern: /\bsk-(?:ant-|proj-|svcacct-|admin-|or-v1-|or-)?[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/g,
    replace: (match) => maskKey(match),
  },
  {
    // Groq style keys.
    pattern: /\bgsk_[A-Za-z0-9]{20,}(?![A-Za-z0-9])/g,
    replace: (match) => maskKey(match),
  },
  {
    // Google API keys.
    pattern: /\bAIza[0-9A-Za-z_-]{30,}(?![0-9A-Za-z_-])/g,
    replace: (match) => maskKey(match),
  },
  {
    // GitHub tokens.
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replace: (match) => maskKey(match),
  },
  {
    // Authorization: Bearer <token>
    pattern: /\bBearer\s+([A-Za-z0-9._~+/-]{12,}=*)/gi,
    replace: (match, token) => match.replace(token ?? '', maskKey(token ?? '')),
  },
  {
    // api_key=..., "x-api-key": "...", token: "...", etc.
    pattern: /\b(api[_-]?key|apikey|secret|access[_-]?token|auth[_-]?token|x-api-key|x-goog-api-key)(\s*[:=]\s*["']?)([A-Za-z0-9._~+/-]{12,})/gi,
    replace: (match, label, separator, token) => {
      if (!token || token.includes('...') || token.includes('****')) return match;
      return `${label ?? ''}${separator ?? ''}${maskKey(token)}`;
    },
  },
  {
    // ?key=<token> or &api_key=<token> in a URL.
    pattern: /([?&](?:key|api_key|api-key|access_token)=)([^&\s"'<>]{8,})/gi,
    replace: (match, prefix, token) => {
      if (!token || token.includes('...') || token.includes('****')) return match;
      return `${prefix ?? ''}${maskKey(token)}`;
    },
  },
];

/**
 * Remove secrets from any text before it is printed, logged or put in an error.
 * It masks registered Secret values first, then common key shapes.
 */
export function redactText(input: unknown): string {
  let text = typeof input === 'string' ? input : String(input ?? '');

  const registered = [...knownSecrets].sort((a, b) => b.length - a.length);
  for (const raw of registered) {
    const masked = maskKey(raw);
    for (const variant of variantsOf(raw)) {
      text = text.split(variant).join(masked);
    }
  }

  for (const { pattern, replace } of TOKEN_PATTERNS) {
    text = text.replace(pattern, replace as (...args: string[]) => string);
  }

  return text;
}

/** Test helper: count registered redaction values without exposing them. */
export function registeredSecretCount(): number {
  return knownSecrets.size;
}
