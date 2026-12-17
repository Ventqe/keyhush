import type { ProviderId } from './types.js';

export const PROVIDER_IDS: readonly ProviderId[] = [
  'openai',
  'anthropic',
  'gemini',
  'groq',
  'openrouter',
  'ollama',
  'custom',
];

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  /** Short line for menus and tables. */
  access: string;
  description: string;
  requiresKey: boolean;
  /** True for custom endpoints: a key is accepted but not required. */
  keyOptional: boolean;
  /** Environment variables checked in order. Never includes unrelated provider names. */
  apiKeyEnvVars: readonly string[];
  /** Verified default model as of 2026-12-16. Ollama/custom have none. */
  defaultModel?: string;
  /** Fixed endpoint for built-in providers. Custom endpoints use config.customBaseUrl. */
  baseUrl?: string;
  docsUrl: string;
  keysUrl?: string;
}

export const PROVIDERS: Record<ProviderId, ProviderMeta> = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    access: 'key required · paid API',
    description: 'GPT models through the OpenAI Chat Completions API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_OPENAI_API_KEY', 'OPENAI_API_KEY'],
    defaultModel: 'gpt-6-luna',
    baseUrl: 'https://api.openai.com/v1',
    docsUrl: 'https://developers.openai.com/api/docs/models',
    keysUrl: 'https://platform.openai.com/api-keys',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    access: 'key required · paid API (no free tier)',
    description: 'Claude models through the Anthropic Messages API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY'],
    defaultModel: 'claude-haiku-5-5',
    baseUrl: 'https://api.anthropic.com',
    docsUrl: 'https://platform.claude.com/docs/en/models/haiku-5-5/overview',
    keysUrl: 'https://platform.claude.com/',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    access: 'key required · free tier available',
    description: 'Gemini models through streamGenerateContent. Requests are stateless.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_GEMINI_API_KEY', 'GEMINI_API_KEY'],
    defaultModel: 'gemini-3.5-flash-lite',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/text-generation?generate-content=true',
    keysUrl: 'https://aistudio.google.com/api-keys',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    access: 'key required · free plan with limits',
    description: 'Fast open-weight models through Groq’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_GROQ_API_KEY', 'GROQ_API_KEY'],
    defaultModel: 'openai/gpt-oss-120b',
    baseUrl: 'https://api.groq.com/openai/v1',
    docsUrl: 'https://console.groq.com/docs/models',
    keysUrl: 'https://console.groq.com/keys',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    access: 'key required · free models available',
    description: 'One API for many models. Free variants end in “:free”.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_OPENROUTER_API_KEY', 'OPENROUTER_API_KEY'],
    defaultModel: 'openrouter/free',
    baseUrl: 'https://openrouter.ai/api/v1',
    docsUrl: 'https://openrouter.ai/docs/api_reference/models',
    keysUrl: 'https://openrouter.ai/settings/keys',
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (local)',
    access: 'no key · runs on your computer',
    description: 'Local models through Ollama at http://localhost:11434.',
    requiresKey: false,
    keyOptional: false,
    apiKeyEnvVars: [],
    baseUrl: 'http://localhost:11434',
    docsUrl: 'https://docs.ollama.com/api/chat',
  },
  custom: {
    id: 'custom',
    label: 'Custom endpoint',
    access: 'OpenAI-compatible URL · key optional',
    description: 'Any OpenAI-compatible /chat/completions endpoint. HTTPS, or HTTP on loopback.',
    requiresKey: false,
    keyOptional: true,
    apiKeyEnvVars: ['KEYHUSH_CUSTOM_API_KEY'],
    docsUrl: 'https://github.com/Ventqe/keyhush#custom-endpoints',
  },
};

export const OLLAMA_BASE_URL = 'http://localhost:11434';

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

const PROVIDER_ALIASES: Record<string, ProviderId> = {
  google: 'gemini',
  claude: 'anthropic',
  local: 'ollama',
  'openai-compatible': 'custom',
  openai_compatible: 'custom',
};

/** Accept a provider id (case-insensitive) or a small set of friendly aliases. */
export function parseProviderId(input: string): ProviderId | null {
  const value = input.trim().toLowerCase();
  if (isProviderId(value)) return value;
  return PROVIDER_ALIASES[value] ?? null;
}

export function getProviderMeta(id: ProviderId): ProviderMeta {
  return PROVIDERS[id];
}

export type BaseUrlResult = { ok: true; url: string } | { ok: false; error: string };

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Validate and normalize a custom OpenAI-compatible base URL.
 * HTTPS is required, except for plain HTTP on loopback addresses.
 * Credentials, queries and fragments are rejected so they can never be logged or leak.
 */
export function validateCustomBaseUrl(input: string): BaseUrlResult {
  const value = input.trim();
  if (!value) return { ok: false, error: 'Enter a full URL, for example https://api.example.com/v1.' };

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, error: 'That is not a valid URL. Enter one like https://api.example.com/v1.' };
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'The base URL must start with https:// (or http:// for localhost only).' };
  }

  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    return {
      ok: false,
      error: 'Plain http:// is allowed only for localhost, 127.0.0.1, or [::1]. Use https:// for other hosts so your key is encrypted in transit.',
    };
  }

  if (url.username || url.password) {
    return { ok: false, error: 'Remove the username and password from the URL. Put the key in the API key prompt instead.' };
  }

  if (url.search || url.hash) {
    return { ok: false, error: 'Remove the ?query and #fragment from the base URL.' };
  }

  const path = url.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${url.origin}${path}` };
}

/** Join a normalized base URL with an API path. */
export function joinUrl(baseUrl: string, apiPath: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${apiPath.replace(/^\/+/, '')}`;
}

/** Host name for safe user-facing error messages. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the provider';
  }
}

/** The endpoint a provider will use for the current config. */
export function baseUrlForProvider(id: ProviderId, customBaseUrl?: string): string | null {
  if (id === 'custom') return customBaseUrl ?? null;
  return PROVIDERS[id].baseUrl ?? null;
}
