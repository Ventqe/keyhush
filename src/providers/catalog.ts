import type { ProviderId } from './types.js';

export const PROVIDER_IDS: readonly ProviderId[] = [
  'openai',
  'anthropic',
  'gemini',
  'groq',
  'openrouter',
  'deepseek',
  'mistral',
  'xai',
  'together',
  'cerebras',
  'qwen',
  'perplexity',
  'cohere',
  'fireworks',
  'deepinfra',
  'novita',
  'hyperbolic',
  'sambanova',
  'nvidia',
  'zai',
  'moonshot',
  'minimax',
  'siliconflow',
  'ollama',
  'lmstudio',
  'llamacpp',
  'custom',
];

/** First-level provider choices in `keyhush init` (the most used cloud providers). */
export const POPULAR_PROVIDER_IDS: readonly ProviderId[] = [
  'openai',
  'anthropic',
  'gemini',
  'groq',
  'openrouter',
  'deepseek',
  'mistral',
  'xai',
  'qwen',
];

/** Cloud providers shown under "More cloud providers" in `keyhush init`. */
export const MORE_CLOUD_PROVIDER_IDS: readonly ProviderId[] = [
  'together',
  'cerebras',
  'perplexity',
  'cohere',
  'fireworks',
  'deepinfra',
  'novita',
  'hyperbolic',
  'sambanova',
  'nvidia',
  'zai',
  'moonshot',
  'minimax',
  'siliconflow',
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
  /** Verified default model as of 2026-12-17. Local servers and custom have none. */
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
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    access: 'key required · paid API',
    description: 'DeepSeek models through the OpenAI-compatible DeepSeek API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_DEEPSEEK_API_KEY', 'DEEPSEEK_API_KEY'],
    defaultModel: 'deepseek-flash',
    baseUrl: 'https://api.deepseek.com',
    docsUrl: 'https://api-docs.deepseek.com/quick_start/pricing',
    keysUrl: 'https://platform.deepseek.com/api_keys',
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    access: 'key required · paid API',
    description: 'Mistral models through the La Plateforme OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_MISTRAL_API_KEY', 'MISTRAL_API_KEY'],
    defaultModel: 'mistral-small-latest',
    baseUrl: 'https://api.mistral.ai/v1',
    docsUrl: 'https://docs.mistral.ai/inference/pricing',
    keysUrl: 'https://console.mistral.ai/api-keys/',
  },
  xai: {
    id: 'xai',
    label: 'xAI (Grok)',
    access: 'key required · paid API',
    description: 'Grok models through xAI’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_XAI_API_KEY', 'XAI_API_KEY'],
    defaultModel: 'grok-4.7',
    baseUrl: 'https://api.x.ai/v1',
    docsUrl: 'https://docs.x.ai/developers/models',
    keysUrl: 'https://console.x.ai/',
  },
  together: {
    id: 'together',
    label: 'Together AI',
    access: 'key required · paid API',
    description: 'Open models through Together AI’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_TOGETHER_API_KEY', 'TOGETHER_API_KEY'],
    defaultModel: 'MiniMaxAI/MiniMax-M3.1-Flash',
    baseUrl: 'https://api.together.ai/v1',
    docsUrl: 'https://docs.together.ai/docs/serverless/models',
    keysUrl: 'https://api.together.ai/settings/api-keys',
  },
  cerebras: {
    id: 'cerebras',
    label: 'Cerebras',
    access: 'key required · paid API · trial credits',
    description: 'Very fast open models through Cerebras Inference’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_CEREBRAS_API_KEY', 'CEREBRAS_API_KEY'],
    defaultModel: 'qwen-3.8-27b',
    baseUrl: 'https://api.cerebras.ai/v1',
    docsUrl: 'https://inference-docs.cerebras.ai/models/overview',
    keysUrl: 'https://cloud.cerebras.ai/',
  },
  // New cloud providers below: base URLs, auth headers, default models and
  // model-list endpoints checked against official docs on 2026-12-17.
  qwen: {
    id: 'qwen',
    label: 'Alibaba Qwen (DashScope)',
    access: 'key required · paid API',
    description: 'Qwen models through Alibaba Cloud Model Studio (DashScope international), OpenAI-compatible mode.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_QWEN_API_KEY', 'DASHSCOPE_API_KEY'],
    defaultModel: 'qwen4-max',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    docsUrl: 'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope',
    keysUrl: 'https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key',
  },
  perplexity: {
    id: 'perplexity',
    label: 'Perplexity',
    access: 'key required · paid API',
    description: 'Sonar and other models through Perplexity’s OpenAI-compatible Orchestrator API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_PERPLEXITY_API_KEY', 'PERPLEXITY_API_KEY'],
    defaultModel: 'perplexity/sonar',
    baseUrl: 'https://api.perplexity.ai/orchestrator/v1',
    docsUrl: 'https://docs.perplexity.ai/docs/orchestrator/quickstart',
    keysUrl: 'https://console.perplexity.ai/',
  },
  cohere: {
    id: 'cohere',
    label: 'Cohere',
    access: 'key required · free trial key available',
    description: 'Command models through the Cohere v2 Chat API, streamed with a dedicated adapter.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_COHERE_API_KEY', 'COHERE_API_KEY'],
    defaultModel: 'command-a-plus-05-2026',
    baseUrl: 'https://api.cohere.com',
    docsUrl: 'https://docs.cohere.com/v2/reference/chat-stream',
    keysUrl: 'https://dashboard.cohere.com/api-keys',
  },
  fireworks: {
    id: 'fireworks',
    label: 'Fireworks AI',
    access: 'key required · paid API',
    description: 'Open models through Fireworks AI’s OpenAI-compatible serverless API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_FIREWORKS_API_KEY', 'FIREWORKS_API_KEY'],
    defaultModel: 'accounts/fireworks/models/glm-5p3-flash',
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    docsUrl: 'https://docs.fireworks.ai/tools-sdks/openai-compatibility',
    keysUrl: 'https://app.fireworks.ai/settings/users/api-keys',
  },
  deepinfra: {
    id: 'deepinfra',
    label: 'DeepInfra',
    access: 'key required · paid API',
    description: 'Open models through DeepInfra’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_DEEPINFRA_API_KEY', 'DEEPINFRA_API_KEY'],
    defaultModel: 'deepseek-ai/DeepSeek-V4-Flash-0731',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    docsUrl: 'https://docs.deepinfra.com/chat/overview',
    keysUrl: 'https://deepinfra.com/dash/api_keys',
  },
  novita: {
    id: 'novita',
    label: 'Novita AI',
    access: 'key required · paid API',
    description: 'Open models through Novita AI’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_NOVITA_API_KEY', 'NOVITA_API_KEY'],
    defaultModel: 'deepseek/deepseek-v4.1-flash',
    baseUrl: 'https://api.novita.ai/openai/v1',
    docsUrl: 'https://docs.novita.ai/api-reference/api-reference-overview',
    keysUrl: 'https://novita.ai/settings/key-management',
  },
  hyperbolic: {
    id: 'hyperbolic',
    label: 'Hyperbolic',
    access: 'key required · paid API · Pro deposit',
    description: 'Open models through Hyperbolic’s OpenAI-compatible inference API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_HYPERBOLIC_API_KEY', 'HYPERBOLIC_API_KEY'],
    defaultModel: 'glm-5.3-flash',
    baseUrl: 'https://api.hyperbolic.ai/inference/v1',
    docsUrl: 'https://www.hyperbolic.ai/docs/inference/overview',
    keysUrl: 'https://www.hyperbolic.ai/',
  },
  sambanova: {
    id: 'sambanova',
    label: 'SambaNova',
    access: 'key required · free tier with limits',
    description: 'Fast open models through SambaNova Cloud’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_SAMBANOVA_API_KEY', 'SAMBANOVA_API_KEY'],
    defaultModel: 'MiniMax-M3.1-Flash',
    baseUrl: 'https://api.sambanova.ai/v1',
    docsUrl: 'https://docs.sambanova.ai/cloud/docs/get-started/quickstart',
    keysUrl: 'https://cloud.sambanova.ai/apis',
  },
  nvidia: {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    access: 'key required · free hosted prototyping',
    description: 'NVIDIA hosted NIM models through the OpenAI-compatible integrate API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_NVIDIA_API_KEY', 'NVIDIA_API_KEY'],
    defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    docsUrl: 'https://docs.api.nvidia.com/nim/reference/llm-apis',
    keysUrl: 'https://build.nvidia.com/settings/api-keys',
  },
  zai: {
    id: 'zai',
    label: 'Z.ai (GLM)',
    access: 'key required · paid API',
    description: 'GLM models through Z.ai’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_ZAI_API_KEY', 'ZAI_API_KEY'],
    defaultModel: 'glm-5.4',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    docsUrl: 'https://docs.z.ai/api-reference/introduction',
    keysUrl: 'https://z.ai/manage-apikey/apikey-list',
  },
  moonshot: {
    id: 'moonshot',
    label: 'Moonshot AI (Kimi)',
    access: 'key required · paid API',
    description: 'Kimi models through Moonshot AI’s OpenAI-compatible API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_MOONSHOT_API_KEY', 'MOONSHOT_API_KEY'],
    defaultModel: 'kimi-k3.1-pro',
    baseUrl: 'https://api.moonshot.ai/v1',
    docsUrl: 'https://platform.moonshot.ai/docs/api/chat',
    keysUrl: 'https://platform.moonshot.ai/console/api-keys',
  },
  minimax: {
    id: 'minimax',
    label: 'MiniMax',
    access: 'key required · paid API',
    description: 'MiniMax M-series models through the OpenAI-compatible MiniMax API.',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_MINIMAX_API_KEY', 'MINIMAX_API_KEY'],
    defaultModel: 'MiniMax-M4',
    baseUrl: 'https://api.minimax.io/v1',
    docsUrl: 'https://platform.minimax.io/docs/api-reference/text-openai-api',
    keysUrl: 'https://platform.minimax.io/',
  },
  siliconflow: {
    id: 'siliconflow',
    label: 'SiliconFlow',
    access: 'key required · paid API',
    description: 'Open models through SiliconFlow’s OpenAI-compatible API (international).',
    requiresKey: true,
    keyOptional: false,
    apiKeyEnvVars: ['KEYHUSH_SILICONFLOW_API_KEY', 'SILICONFLOW_API_KEY'],
    defaultModel: 'deepseek-ai/DeepSeek-V4-Flash',
    baseUrl: 'https://api.siliconflow.com/v1',
    docsUrl: 'https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions',
    keysUrl: 'https://cloud.siliconflow.com/account/ak',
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
  lmstudio: {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    access: 'no key · runs on your computer',
    description: 'Local models through LM Studio’s OpenAI-compatible server at http://localhost:1234/v1.',
    requiresKey: false,
    keyOptional: false,
    apiKeyEnvVars: [],
    baseUrl: 'http://localhost:1234/v1',
    docsUrl: 'https://lmstudio.ai/docs/developer/openai-compat',
  },
  llamacpp: {
    id: 'llamacpp',
    label: 'llama.cpp (local)',
    access: 'no key · runs on your computer',
    description: 'Local models through llama.cpp server’s OpenAI-compatible API at http://localhost:8080/v1.',
    requiresKey: false,
    keyOptional: false,
    apiKeyEnvVars: [],
    baseUrl: 'http://localhost:8080/v1',
    docsUrl: 'https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md',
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

/** Local providers that run on this PC and take no API key. */
export const LOCAL_PROVIDER_IDS: readonly ProviderId[] = ['ollama', 'lmstudio', 'llamacpp'];

export function isLocalProvider(id: ProviderId): boolean {
  return LOCAL_PROVIDER_IDS.includes(id);
}

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

const PROVIDER_ALIASES: Record<string, ProviderId> = {
  google: 'gemini',
  claude: 'anthropic',
  local: 'ollama',
  'openai-compatible': 'custom',
  openai_compatible: 'custom',
  grok: 'xai',
  'x-ai': 'xai',
  together_ai: 'together',
  'together-ai': 'together',
  lm_studio: 'lmstudio',
  'lm-studio': 'lmstudio',
  'llama.cpp': 'llamacpp',
  'llama-cpp': 'llamacpp',
  llama_cpp: 'llamacpp',
  llama: 'llamacpp',
  pplx: 'perplexity',
  'fireworks-ai': 'fireworks',
  fireworks_ai: 'fireworks',
  'deep-infra': 'deepinfra',
  deep_infra: 'deepinfra',
  'novita-ai': 'novita',
  novita_ai: 'novita',
  'hyperbolic-ai': 'hyperbolic',
  'samba-nova': 'sambanova',
  samba_nova: 'sambanova',
  sambanova_cloud: 'sambanova',
  nim: 'nvidia',
  'nvidia-nim': 'nvidia',
  nvidia_nim: 'nvidia',
  dashscope: 'qwen',
  alibaba: 'qwen',
  'alibaba-qwen': 'qwen',
  'qwen-intl': 'qwen',
  qwen_intl: 'qwen',
  'z-ai': 'zai',
  zhipu: 'zai',
  glm: 'zai',
  kimi: 'moonshot',
  'moonshot-ai': 'moonshot',
  moonshot_ai: 'moonshot',
  'mini-max': 'minimax',
  'silicon-flow': 'siliconflow',
  silicon_flow: 'siliconflow',
  'silicon-cloud': 'siliconflow',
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

  let path = url.pathname.replace(/\/+$/, '');
  // Accept base URLs pasted with the endpoint path already attached.
  path = path.replace(/\/(?:chat\/completions|models)$/i, '');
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
