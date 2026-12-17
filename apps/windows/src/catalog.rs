//! Provider catalog for keyhush desktop.
//!
//! Mirrors `src/providers/catalog.ts` and the per-provider options in
//! `src/providers/openai-compatible.ts` from keyhush v0.6.1.

use url::Url;

#[derive(Copy, Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ProviderId {
    Openai,
    Anthropic,
    Gemini,
    Groq,
    Openrouter,
    Deepseek,
    Mistral,
    Xai,
    Together,
    Cerebras,
    Qwen,
    Perplexity,
    Cohere,
    Fireworks,
    Deepinfra,
    Novita,
    Hyperbolic,
    Sambanova,
    Nvidia,
    Zai,
    Moonshot,
    Minimax,
    Siliconflow,
    Ollama,
    Lmstudio,
    Llamacpp,
    Custom,
}

pub const PROVIDER_IDS: [ProviderId; 27] = [
    ProviderId::Openai,
    ProviderId::Anthropic,
    ProviderId::Gemini,
    ProviderId::Groq,
    ProviderId::Openrouter,
    ProviderId::Deepseek,
    ProviderId::Mistral,
    ProviderId::Xai,
    ProviderId::Together,
    ProviderId::Cerebras,
    ProviderId::Qwen,
    ProviderId::Perplexity,
    ProviderId::Cohere,
    ProviderId::Fireworks,
    ProviderId::Deepinfra,
    ProviderId::Novita,
    ProviderId::Hyperbolic,
    ProviderId::Sambanova,
    ProviderId::Nvidia,
    ProviderId::Zai,
    ProviderId::Moonshot,
    ProviderId::Minimax,
    ProviderId::Siliconflow,
    ProviderId::Ollama,
    ProviderId::Lmstudio,
    ProviderId::Llamacpp,
    ProviderId::Custom,
];

/// First-level provider choices in `keyhush init` (the most used cloud providers).
pub const POPULAR_PROVIDER_IDS: [ProviderId; 9] = [
    ProviderId::Openai,
    ProviderId::Anthropic,
    ProviderId::Gemini,
    ProviderId::Groq,
    ProviderId::Openrouter,
    ProviderId::Deepseek,
    ProviderId::Mistral,
    ProviderId::Xai,
    ProviderId::Qwen,
];

/// Cloud providers shown under "More cloud providers" in `keyhush init`.
pub const MORE_CLOUD_PROVIDER_IDS: [ProviderId; 14] = [
    ProviderId::Together,
    ProviderId::Cerebras,
    ProviderId::Perplexity,
    ProviderId::Cohere,
    ProviderId::Fireworks,
    ProviderId::Deepinfra,
    ProviderId::Novita,
    ProviderId::Hyperbolic,
    ProviderId::Sambanova,
    ProviderId::Nvidia,
    ProviderId::Zai,
    ProviderId::Moonshot,
    ProviderId::Minimax,
    ProviderId::Siliconflow,
];

/// Local providers that run on this PC and take no API key.
pub const LOCAL_PROVIDER_IDS: [ProviderId; 3] = [
    ProviderId::Ollama,
    ProviderId::Lmstudio,
    ProviderId::Llamacpp,
];

pub const OLLAMA_BASE_URL: &str = "http://localhost:11434";

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ProviderKind {
    OpenAiCompatible,
    Anthropic,
    Gemini,
    Cohere,
    Ollama,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ModelsParse {
    OpenAiStyle,
    OpenRouter,
    Fireworks,
    Qwen,
    Anthropic,
    Gemini,
    Cohere,
    OllamaTags,
}

#[derive(Clone, Copy, Debug)]
pub struct ProviderMeta {
    pub id: ProviderId,
    pub label: &'static str,
    /// Short line for menus and tables.
    pub access: &'static str,
    pub description: &'static str,
    pub requires_key: bool,
    /// True for custom endpoints: a key is accepted but not required.
    pub key_optional: bool,
    /// Environment variables checked in order. Never includes unrelated provider names.
    pub env_vars: &'static [&'static str],
    /// Verified default model as of 2026-12-17. Local servers and custom have none.
    pub default_model: Option<&'static str>,
    /// Fixed endpoint for built-in providers. Custom endpoints use config.customBaseUrl.
    pub base_url: Option<&'static str>,
    pub docs_url: &'static str,
    pub keys_url: Option<&'static str>,
    pub kind: ProviderKind,
    /// Send `stream_options.include_usage` on OpenAI-compatible chat requests.
    pub include_stream_options: bool,
    /// True for local servers such as LM Studio and llama.cpp (no key, local hints).
    pub local: bool,
    /// Override for the model-list URL: absolute, or relative to the base URL.
    /// `None` means the OpenAI-compatible default, `models`.
    pub models_url: Option<&'static str>,
    pub models_parse: ModelsParse,
    /// Drop obvious non-chat models such as embeddings, image, audio and video.
    pub filter_non_chat: bool,
    /// Accept a bare JSON array of model objects as well as `{ data: [] }`.
    pub allow_array: bool,
    /// Keep providers' aliases so model checks accept a hot alias.
    pub keep_aliases: bool,
    /// Short provider label used in error messages.
    pub message_label: &'static str,
}

const OPENAI_ENV: &[&str] = &["KEYHUSH_OPENAI_API_KEY", "OPENAI_API_KEY"];
const ANTHROPIC_ENV: &[&str] = &["KEYHUSH_ANTHROPIC_API_KEY", "ANTHROPIC_API_KEY"];
const GEMINI_ENV: &[&str] = &["KEYHUSH_GEMINI_API_KEY", "GEMINI_API_KEY"];
const GROQ_ENV: &[&str] = &["KEYHUSH_GROQ_API_KEY", "GROQ_API_KEY"];
const OPENROUTER_ENV: &[&str] = &["KEYHUSH_OPENROUTER_API_KEY", "OPENROUTER_API_KEY"];
const DEEPSEEK_ENV: &[&str] = &["KEYHUSH_DEEPSEEK_API_KEY", "DEEPSEEK_API_KEY"];
const MISTRAL_ENV: &[&str] = &["KEYHUSH_MISTRAL_API_KEY", "MISTRAL_API_KEY"];
const XAI_ENV: &[&str] = &["KEYHUSH_XAI_API_KEY", "XAI_API_KEY"];
const TOGETHER_ENV: &[&str] = &["KEYHUSH_TOGETHER_API_KEY", "TOGETHER_API_KEY"];
const CEREBRAS_ENV: &[&str] = &["KEYHUSH_CEREBRAS_API_KEY", "CEREBRAS_API_KEY"];
const QWEN_ENV: &[&str] = &["KEYHUSH_QWEN_API_KEY", "DASHSCOPE_API_KEY"];
const PERPLEXITY_ENV: &[&str] = &["KEYHUSH_PERPLEXITY_API_KEY", "PERPLEXITY_API_KEY"];
const COHERE_ENV: &[&str] = &["KEYHUSH_COHERE_API_KEY", "COHERE_API_KEY"];
const FIREWORKS_ENV: &[&str] = &["KEYHUSH_FIREWORKS_API_KEY", "FIREWORKS_API_KEY"];
const DEEPINFRA_ENV: &[&str] = &["KEYHUSH_DEEPINFRA_API_KEY", "DEEPINFRA_API_KEY"];
const NOVITA_ENV: &[&str] = &["KEYHUSH_NOVITA_API_KEY", "NOVITA_API_KEY"];
const HYPERBOLIC_ENV: &[&str] = &["KEYHUSH_HYPERBOLIC_API_KEY", "HYPERBOLIC_API_KEY"];
const SAMBANOVA_ENV: &[&str] = &["KEYHUSH_SAMBANOVA_API_KEY", "SAMBANOVA_API_KEY"];
const NVIDIA_ENV: &[&str] = &["KEYHUSH_NVIDIA_API_KEY", "NVIDIA_API_KEY"];
const ZAI_ENV: &[&str] = &["KEYHUSH_ZAI_API_KEY", "ZAI_API_KEY"];
const MOONSHOT_ENV: &[&str] = &["KEYHUSH_MOONSHOT_API_KEY", "MOONSHOT_API_KEY"];
const MINIMAX_ENV: &[&str] = &["KEYHUSH_MINIMAX_API_KEY", "MINIMAX_API_KEY"];
const SILICONFLOW_ENV: &[&str] = &["KEYHUSH_SILICONFLOW_API_KEY", "SILICONFLOW_API_KEY"];
const CUSTOM_ENV: &[&str] = &["KEYHUSH_CUSTOM_API_KEY"];
const NO_ENV: &[&str] = &[];

const OPENAI_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Openai,
    label: "OpenAI",
    access: "key required · paid API",
    description: "GPT models through the OpenAI Chat Completions API.",
    requires_key: true,
    key_optional: false,
    env_vars: OPENAI_ENV,
    default_model: Some("gpt-6-luna"),
    base_url: Some("https://api.openai.com/v1"),
    docs_url: "https://developers.openai.com/api/docs/models",
    keys_url: Some("https://platform.openai.com/api-keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "OpenAI",
};

const ANTHROPIC_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Anthropic,
    label: "Anthropic",
    access: "key required · paid API (no free tier)",
    description: "Claude models through the Anthropic Messages API.",
    requires_key: true,
    key_optional: false,
    env_vars: ANTHROPIC_ENV,
    default_model: Some("claude-haiku-5-5"),
    base_url: Some("https://api.anthropic.com"),
    docs_url: "https://platform.claude.com/docs/en/models/haiku-5-5/overview",
    keys_url: Some("https://platform.claude.com/"),
    kind: ProviderKind::Anthropic,
    include_stream_options: false,
    local: false,
    models_url: Some("v1/models?limit=1000"),
    models_parse: ModelsParse::Anthropic,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "Anthropic",
};

const GEMINI_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Gemini,
    label: "Google Gemini",
    access: "key required · free tier available",
    description: "Gemini models through streamGenerateContent. Requests are stateless.",
    requires_key: true,
    key_optional: false,
    env_vars: GEMINI_ENV,
    default_model: Some("gemini-3.5-flash-lite"),
    base_url: Some("https://generativelanguage.googleapis.com/v1beta"),
    docs_url: "https://ai.google.dev/gemini-api/docs/text-generation?generate-content=true",
    keys_url: Some("https://aistudio.google.com/api-keys"),
    kind: ProviderKind::Gemini,
    include_stream_options: false,
    local: false,
    models_url: Some("models?pageSize=1000"),
    models_parse: ModelsParse::Gemini,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "Gemini",
};

const GROQ_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Groq,
    label: "Groq",
    access: "key required · free plan with limits",
    description: "Fast open-weight models through Groq’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: GROQ_ENV,
    default_model: Some("openai/gpt-oss-120b"),
    base_url: Some("https://api.groq.com/openai/v1"),
    docs_url: "https://console.groq.com/docs/models",
    keys_url: Some("https://console.groq.com/keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "Groq",
};

const OPENROUTER_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Openrouter,
    label: "OpenRouter",
    access: "key required · free models available",
    description: "One API for many models. Free variants end in “:free”.",
    requires_key: true,
    key_optional: false,
    env_vars: OPENROUTER_ENV,
    default_model: Some("openrouter/free"),
    base_url: Some("https://openrouter.ai/api/v1"),
    docs_url: "https://openrouter.ai/docs/api_reference/models",
    keys_url: Some("https://openrouter.ai/settings/keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: Some("models?endpoints=/api/v1/chat/completions"),
    models_parse: ModelsParse::OpenRouter,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "OpenRouter",
};

const DEEPSEEK_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Deepseek,
    label: "DeepSeek",
    access: "key required · paid API",
    description: "DeepSeek models through the OpenAI-compatible DeepSeek API.",
    requires_key: true,
    key_optional: false,
    env_vars: DEEPSEEK_ENV,
    default_model: Some("deepseek-flash"),
    base_url: Some("https://api.deepseek.com"),
    docs_url: "https://api-docs.deepseek.com/quick_start/pricing",
    keys_url: Some("https://platform.deepseek.com/api_keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "DeepSeek",
};

const MISTRAL_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Mistral,
    label: "Mistral",
    access: "key required · paid API",
    description: "Mistral models through the La Plateforme OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: MISTRAL_ENV,
    default_model: Some("mistral-small-latest"),
    base_url: Some("https://api.mistral.ai/v1"),
    docs_url: "https://docs.mistral.ai/inference/pricing",
    keys_url: Some("https://console.mistral.ai/api-keys/"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: false,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: true,
    message_label: "Mistral",
};

const XAI_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Xai,
    label: "xAI (Grok)",
    access: "key required · paid API",
    description: "Grok models through xAI’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: XAI_ENV,
    default_model: Some("grok-4.7"),
    base_url: Some("https://api.x.ai/v1"),
    docs_url: "https://docs.x.ai/developers/models",
    keys_url: Some("https://console.x.ai/"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: true,
    message_label: "xAI",
};

const TOGETHER_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Together,
    label: "Together AI",
    access: "key required · paid API",
    description: "Open models through Together AI’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: TOGETHER_ENV,
    default_model: Some("MiniMaxAI/MiniMax-M3.1-Flash"),
    base_url: Some("https://api.together.ai/v1"),
    docs_url: "https://docs.together.ai/docs/serverless/models",
    keys_url: Some("https://api.together.ai/settings/api-keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: false,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: true,
    keep_aliases: false,
    message_label: "Together AI",
};

const CEREBRAS_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Cerebras,
    label: "Cerebras",
    access: "key required · paid API · trial credits",
    description: "Very fast open models through Cerebras Inference’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: CEREBRAS_ENV,
    default_model: Some("qwen-3.8-27b"),
    base_url: Some("https://api.cerebras.ai/v1"),
    docs_url: "https://inference-docs.cerebras.ai/models/overview",
    keys_url: Some("https://cloud.cerebras.ai/"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "Cerebras",
};

const QWEN_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Qwen,
    label: "Alibaba Qwen (DashScope)",
    access: "key required · paid API",
    description: "Qwen models through Alibaba Cloud Model Studio (DashScope international), OpenAI-compatible mode.",
    requires_key: true,
    key_optional: false,
    env_vars: QWEN_ENV,
    default_model: Some("qwen4-max"),
    base_url: Some("https://dashscope-intl.aliyuncs.com/compatible-mode/v1"),
    docs_url: "https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope",
    keys_url: Some("https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: Some("https://dashscope-intl.aliyuncs.com/api/v1/models"),
    models_parse: ModelsParse::Qwen,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "Alibaba Qwen",
};

const PERPLEXITY_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Perplexity,
    label: "Perplexity",
    access: "key required · paid API",
    description: "Sonar and other models through Perplexity’s OpenAI-compatible Orchestrator API.",
    requires_key: true,
    key_optional: false,
    env_vars: PERPLEXITY_ENV,
    default_model: Some("perplexity/sonar"),
    base_url: Some("https://api.perplexity.ai/orchestrator/v1"),
    docs_url: "https://docs.perplexity.ai/docs/orchestrator/quickstart",
    keys_url: Some("https://console.perplexity.ai/"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "Perplexity",
};

const COHERE_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Cohere,
    label: "Cohere",
    access: "key required · free trial key available",
    description: "Command models through the Cohere v2 Chat API, streamed with a dedicated adapter.",
    requires_key: true,
    key_optional: false,
    env_vars: COHERE_ENV,
    default_model: Some("command-a-plus-05-2026"),
    base_url: Some("https://api.cohere.com"),
    docs_url: "https://docs.cohere.com/v2/reference/chat-stream",
    keys_url: Some("https://dashboard.cohere.com/api-keys"),
    kind: ProviderKind::Cohere,
    include_stream_options: false,
    local: false,
    models_url: Some("v1/models?page_size=100&endpoint=chat"),
    models_parse: ModelsParse::Cohere,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "Cohere",
};

const FIREWORKS_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Fireworks,
    label: "Fireworks AI",
    access: "key required · paid API",
    description: "Open models through Fireworks AI’s OpenAI-compatible serverless API.",
    requires_key: true,
    key_optional: false,
    env_vars: FIREWORKS_ENV,
    default_model: Some("accounts/fireworks/models/glm-5p3-flash"),
    base_url: Some("https://api.fireworks.ai/inference/v1"),
    docs_url: "https://docs.fireworks.ai/tools-sdks/openai-compatibility",
    keys_url: Some("https://app.fireworks.ai/settings/users/api-keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: Some("https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless%3Dtrue&pageSize=200"),
    models_parse: ModelsParse::Fireworks,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "Fireworks AI",
};

const DEEPINFRA_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Deepinfra,
    label: "DeepInfra",
    access: "key required · paid API",
    description: "Open models through DeepInfra’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: DEEPINFRA_ENV,
    default_model: Some("deepseek-ai/DeepSeek-V4-Flash-0731"),
    base_url: Some("https://api.deepinfra.com/v1/openai"),
    docs_url: "https://docs.deepinfra.com/chat/overview",
    keys_url: Some("https://deepinfra.com/dash/api_keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "DeepInfra",
};

const NOVITA_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Novita,
    label: "Novita AI",
    access: "key required · paid API",
    description: "Open models through Novita AI’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: NOVITA_ENV,
    default_model: Some("deepseek/deepseek-v4.1-flash"),
    base_url: Some("https://api.novita.ai/openai/v1"),
    docs_url: "https://docs.novita.ai/api-reference/api-reference-overview",
    keys_url: Some("https://novita.ai/settings/key-management"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "Novita AI",
};

const HYPERBOLIC_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Hyperbolic,
    label: "Hyperbolic",
    access: "key required · paid API · Pro deposit",
    description: "Open models through Hyperbolic’s OpenAI-compatible inference API.",
    requires_key: true,
    key_optional: false,
    env_vars: HYPERBOLIC_ENV,
    default_model: Some("glm-5.3-flash"),
    base_url: Some("https://api.hyperbolic.ai/inference/v1"),
    docs_url: "https://www.hyperbolic.ai/docs/inference/overview",
    keys_url: Some("https://www.hyperbolic.ai/"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "Hyperbolic",
};

const SAMBANOVA_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Sambanova,
    label: "SambaNova",
    access: "key required · free tier with limits",
    description: "Fast open models through SambaNova Cloud’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: SAMBANOVA_ENV,
    default_model: Some("MiniMax-M3.1-Flash"),
    base_url: Some("https://api.sambanova.ai/v1"),
    docs_url: "https://docs.sambanova.ai/cloud/docs/get-started/quickstart",
    keys_url: Some("https://cloud.sambanova.ai/apis"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "SambaNova",
};

const NVIDIA_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Nvidia,
    label: "NVIDIA NIM",
    access: "key required · free hosted prototyping",
    description: "NVIDIA hosted NIM models through the OpenAI-compatible integrate API.",
    requires_key: true,
    key_optional: false,
    env_vars: NVIDIA_ENV,
    default_model: Some("nvidia/nemotron-3-ultra-550b-a55b"),
    base_url: Some("https://integrate.api.nvidia.com/v1"),
    docs_url: "https://docs.api.nvidia.com/nim/reference/llm-apis",
    keys_url: Some("https://build.nvidia.com/settings/api-keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: false,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "NVIDIA NIM",
};

const ZAI_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Zai,
    label: "Z.ai (GLM)",
    access: "key required · paid API",
    description: "GLM models through Z.ai’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: ZAI_ENV,
    default_model: Some("glm-5.4"),
    base_url: Some("https://api.z.ai/api/paas/v4"),
    docs_url: "https://docs.z.ai/api-reference/introduction",
    keys_url: Some("https://z.ai/manage-apikey/apikey-list"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: false,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "Z.ai",
};

const MOONSHOT_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Moonshot,
    label: "Moonshot AI (Kimi)",
    access: "key required · paid API",
    description: "Kimi models through Moonshot AI’s OpenAI-compatible API.",
    requires_key: true,
    key_optional: false,
    env_vars: MOONSHOT_ENV,
    default_model: Some("kimi-k3.1-pro"),
    base_url: Some("https://api.moonshot.ai/v1"),
    docs_url: "https://platform.moonshot.ai/docs/api/chat",
    keys_url: Some("https://platform.moonshot.ai/console/api-keys"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "Moonshot AI",
};

const MINIMAX_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Minimax,
    label: "MiniMax",
    access: "key required · paid API",
    description: "MiniMax M-series models through the OpenAI-compatible MiniMax API.",
    requires_key: true,
    key_optional: false,
    env_vars: MINIMAX_ENV,
    default_model: Some("MiniMax-M4"),
    base_url: Some("https://api.minimax.io/v1"),
    docs_url: "https://platform.minimax.io/docs/api-reference/text-openai-api",
    keys_url: Some("https://platform.minimax.io/"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: true,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "MiniMax",
};

const SILICONFLOW_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Siliconflow,
    label: "SiliconFlow",
    access: "key required · paid API",
    description: "Open models through SiliconFlow’s OpenAI-compatible API (international).",
    requires_key: true,
    key_optional: false,
    env_vars: SILICONFLOW_ENV,
    default_model: Some("deepseek-ai/DeepSeek-V4-Flash"),
    base_url: Some("https://api.siliconflow.com/v1"),
    docs_url: "https://docs.siliconflow.com/en/api-reference/chat-completions/chat-completions",
    keys_url: Some("https://cloud.siliconflow.com/account/ak"),
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: false,
    local: false,
    models_url: Some("models?sub_type=chat"),
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "SiliconFlow",
};

const OLLAMA_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Ollama,
    label: "Ollama (local)",
    access: "no key · runs on your computer",
    description: "Local models through Ollama at http://localhost:11434.",
    requires_key: false,
    key_optional: false,
    env_vars: NO_ENV,
    default_model: None,
    base_url: Some(OLLAMA_BASE_URL),
    docs_url: "https://docs.ollama.com/api/chat",
    keys_url: None,
    kind: ProviderKind::Ollama,
    include_stream_options: false,
    local: true,
    models_url: Some("api/tags"),
    models_parse: ModelsParse::OllamaTags,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "Ollama",
};

const LMSTUDIO_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Lmstudio,
    label: "LM Studio (local)",
    access: "no key · runs on your computer",
    description: "Local models through LM Studio’s OpenAI-compatible server at http://localhost:1234/v1.",
    requires_key: false,
    key_optional: false,
    env_vars: NO_ENV,
    default_model: None,
    base_url: Some("http://localhost:1234/v1"),
    docs_url: "https://lmstudio.ai/docs/developer/openai-compat",
    keys_url: None,
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: false,
    local: true,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "LM Studio",
};

const LLAMACPP_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Llamacpp,
    label: "llama.cpp (local)",
    access: "no key · runs on your computer",
    description: "Local models through llama.cpp server’s OpenAI-compatible API at http://localhost:8080/v1.",
    requires_key: false,
    key_optional: false,
    env_vars: NO_ENV,
    default_model: None,
    base_url: Some("http://localhost:8080/v1"),
    docs_url: "https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md",
    keys_url: None,
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: false,
    local: true,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: true,
    allow_array: false,
    keep_aliases: false,
    message_label: "llama.cpp",
};

const CUSTOM_META: ProviderMeta = ProviderMeta {
    id: ProviderId::Custom,
    label: "Custom endpoint",
    access: "OpenAI-compatible URL · key optional",
    description: "Any OpenAI-compatible /chat/completions endpoint. HTTPS, or HTTP on loopback.",
    requires_key: false,
    key_optional: true,
    env_vars: CUSTOM_ENV,
    default_model: None,
    base_url: None,
    docs_url: "https://github.com/Ventqe/keyhush#custom-endpoints",
    keys_url: None,
    kind: ProviderKind::OpenAiCompatible,
    include_stream_options: false,
    local: false,
    models_url: None,
    models_parse: ModelsParse::OpenAiStyle,
    filter_non_chat: false,
    allow_array: false,
    keep_aliases: false,
    message_label: "Custom endpoint",
};

const PROVIDER_METAS: [ProviderMeta; 27] = [
    OPENAI_META,
    ANTHROPIC_META,
    GEMINI_META,
    GROQ_META,
    OPENROUTER_META,
    DEEPSEEK_META,
    MISTRAL_META,
    XAI_META,
    TOGETHER_META,
    CEREBRAS_META,
    QWEN_META,
    PERPLEXITY_META,
    COHERE_META,
    FIREWORKS_META,
    DEEPINFRA_META,
    NOVITA_META,
    HYPERBOLIC_META,
    SAMBANOVA_META,
    NVIDIA_META,
    ZAI_META,
    MOONSHOT_META,
    MINIMAX_META,
    SILICONFLOW_META,
    OLLAMA_META,
    LMSTUDIO_META,
    LLAMACPP_META,
    CUSTOM_META,
];

impl ProviderId {
    pub const ALL: [ProviderId; 27] = PROVIDER_IDS;

    pub fn as_str(self) -> &'static str {
        match self {
            ProviderId::Openai => "openai",
            ProviderId::Anthropic => "anthropic",
            ProviderId::Gemini => "gemini",
            ProviderId::Groq => "groq",
            ProviderId::Openrouter => "openrouter",
            ProviderId::Deepseek => "deepseek",
            ProviderId::Mistral => "mistral",
            ProviderId::Xai => "xai",
            ProviderId::Together => "together",
            ProviderId::Cerebras => "cerebras",
            ProviderId::Qwen => "qwen",
            ProviderId::Perplexity => "perplexity",
            ProviderId::Cohere => "cohere",
            ProviderId::Fireworks => "fireworks",
            ProviderId::Deepinfra => "deepinfra",
            ProviderId::Novita => "novita",
            ProviderId::Hyperbolic => "hyperbolic",
            ProviderId::Sambanova => "sambanova",
            ProviderId::Nvidia => "nvidia",
            ProviderId::Zai => "zai",
            ProviderId::Moonshot => "moonshot",
            ProviderId::Minimax => "minimax",
            ProviderId::Siliconflow => "siliconflow",
            ProviderId::Ollama => "ollama",
            ProviderId::Lmstudio => "lmstudio",
            ProviderId::Llamacpp => "llamacpp",
            ProviderId::Custom => "custom",
        }
    }

    /// Accept a provider id (case-insensitive) or a small set of friendly aliases.
    pub fn parse(input: &str) -> Option<ProviderId> {
        let value = input.trim().to_lowercase();
        if let Some(id) = PROVIDER_IDS.iter().copied().find(|id| id.as_str() == value) {
            return Some(id);
        }
        let alias = match value.as_str() {
            "google" => ProviderId::Gemini,
            "claude" => ProviderId::Anthropic,
            "local" => ProviderId::Ollama,
            "openai-compatible" | "openai_compatible" => ProviderId::Custom,
            "grok" | "x-ai" => ProviderId::Xai,
            "together_ai" | "together-ai" => ProviderId::Together,
            "lm_studio" | "lm-studio" => ProviderId::Lmstudio,
            "llama.cpp" | "llama-cpp" | "llama_cpp" | "llama" => ProviderId::Llamacpp,
            "pplx" => ProviderId::Perplexity,
            "fireworks-ai" | "fireworks_ai" => ProviderId::Fireworks,
            "deep-infra" | "deep_infra" => ProviderId::Deepinfra,
            "novita-ai" | "novita_ai" => ProviderId::Novita,
            "hyperbolic-ai" => ProviderId::Hyperbolic,
            "samba-nova" | "samba_nova" | "sambanova_cloud" => ProviderId::Sambanova,
            "nim" | "nvidia-nim" | "nvidia_nim" => ProviderId::Nvidia,
            "dashscope" | "alibaba" | "alibaba-qwen" | "qwen-intl" | "qwen_intl" => ProviderId::Qwen,
            "z-ai" | "zhipu" | "glm" => ProviderId::Zai,
            "kimi" | "moonshot-ai" | "moonshot_ai" => ProviderId::Moonshot,
            "mini-max" => ProviderId::Minimax,
            "silicon-flow" | "silicon_flow" | "silicon-cloud" => ProviderId::Siliconflow,
            _ => return None,
        };
        Some(alias)
    }

    pub fn meta(self) -> &'static ProviderMeta {
        provider(self)
    }

    pub fn is_local(self) -> bool {
        LOCAL_PROVIDER_IDS.contains(&self)
    }

    pub fn needs_key(self) -> bool {
        self.meta().requires_key
    }

    pub fn key_optional(self) -> bool {
        self.meta().key_optional
    }

    pub fn default_model(self) -> Option<&'static str> {
        self.meta().default_model
    }

    pub fn message_label(self) -> &'static str {
        self.meta().message_label
    }
}

pub fn provider(id: ProviderId) -> &'static ProviderMeta {
    let index = PROVIDER_IDS
        .iter()
        .position(|candidate| *candidate == id)
        .expect("every ProviderId is in PROVIDER_IDS");
    &PROVIDER_METAS[index]
}

pub fn ollama_base_url() -> &'static str {
    OLLAMA_BASE_URL
}

/// Validate and normalize a custom OpenAI-compatible base URL.
///
/// HTTPS is required, except for plain HTTP on loopback addresses.
/// Credentials, queries and fragments are rejected so they can never be logged or leak.
pub fn validate_custom_base_url(input: &str) -> Result<String, String> {
    let value = input.trim();
    if value.is_empty() {
        return Err("Enter a full URL, for example https://api.example.com/v1.".to_string());
    }

    let url = Url::parse(value)
        .map_err(|_| "That is not a valid URL. Enter one like https://api.example.com/v1.".to_string())?;

    let scheme = url.scheme();
    if scheme != "https" && scheme != "http" {
        return Err(
            "The base URL must start with https:// (or http:// for localhost only).".to_string(),
        );
    }

    if scheme == "http" {
        let host = url.host_str().unwrap_or("").to_lowercase();
        let loopback = matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "[::1]");
        if !loopback {
            return Err(
                "Plain http:// is allowed only for localhost, 127.0.0.1, or [::1]. Use https:// for other hosts so your key is encrypted in transit."
                    .to_string(),
            );
        }
    }

    let has_username = !url.username().is_empty();
    let has_password = url.password().is_some_and(|password| !password.is_empty());
    if has_username || has_password {
        return Err(
            "Remove the username and password from the URL. Put the key in the API key prompt instead."
                .to_string(),
        );
    }

    let has_query = url.query().is_some_and(|query| !query.is_empty());
    let has_fragment = url.fragment().is_some_and(|fragment| !fragment.is_empty());
    if has_query || has_fragment {
        return Err("Remove the ?query and #fragment from the base URL.".to_string());
    }

    let path = url.path().trim_end_matches('/');
    Ok(format!("{}{}", url.origin().ascii_serialization(), path))
}

/// Join a normalized base URL with an API path.
pub fn join_url(base_url: &str, api_path: &str) -> String {
    format!(
        "{}/{}",
        base_url.trim_end_matches('/'),
        api_path.trim_start_matches('/')
    )
}

/// Host name (with port, when present) for safe user-facing error messages.
pub fn host_of(url: &str) -> String {
    match Url::parse(url) {
        Ok(parsed) => match (parsed.host_str(), parsed.port()) {
            (Some(host), Some(port)) => format!("{host}:{port}"),
            (Some(host), None) => host.to_string(),
            _ => "the provider".to_string(),
        },
        Err(_) => "the provider".to_string(),
    }
}

/// The endpoint a provider will use for the current config.
pub fn base_url_for_provider(id: ProviderId, custom_base_url: Option<&str>) -> Option<String> {
    if id == ProviderId::Custom {
        return custom_base_url.map(str::to_string);
    }
    provider(id).base_url.map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn catalog_has_all_27_unique_providers_in_cli_order() {
        assert_eq!(PROVIDER_IDS.len(), 27);
        assert_eq!(ProviderId::ALL, PROVIDER_IDS);
        let unique: HashSet<ProviderId> = PROVIDER_IDS.iter().copied().collect();
        assert_eq!(unique.len(), 27);
        for (index, id) in PROVIDER_IDS.iter().enumerate() {
            assert_eq!(provider(*id).id, *id);
            assert_eq!(id.meta().id, *id);
            assert_eq!(ProviderId::parse(id.as_str()), Some(*id));
            assert_eq!(PROVIDER_METAS[index].id, *id);
        }
    }

    #[test]
    fn groups_match_the_cli() {
        assert_eq!(POPULAR_PROVIDER_IDS.len(), 9);
        assert_eq!(MORE_CLOUD_PROVIDER_IDS.len(), 14);
        assert_eq!(LOCAL_PROVIDER_IDS.len(), 3);
        let grouped: Vec<ProviderId> = POPULAR_PROVIDER_IDS
            .iter()
            .chain(MORE_CLOUD_PROVIDER_IDS.iter())
            .chain(LOCAL_PROVIDER_IDS.iter())
            .copied()
            .collect();
        let grouped_set: HashSet<ProviderId> = grouped.iter().copied().collect();
        let expected_set: HashSet<ProviderId> = PROVIDER_IDS[..26].iter().copied().collect();
        assert_eq!(grouped.len(), 26);
        assert_eq!(grouped_set, expected_set);
        assert_eq!(POPULAR_PROVIDER_IDS[8], ProviderId::Qwen);
        for id in LOCAL_PROVIDER_IDS {
            assert!(id.is_local());
            assert!(!id.needs_key());
            assert!(!id.key_optional());
            assert!(id.default_model().is_none());
            assert!(id.meta().env_vars.is_empty());
        }
        assert!(!ProviderId::Custom.is_local());
        assert!(!ProviderId::Custom.needs_key());
        assert!(ProviderId::Custom.key_optional());
        assert_eq!(ProviderId::Custom.meta().env_vars, &["KEYHUSH_CUSTOM_API_KEY"][..]);
    }

    #[test]
    fn defaults_and_base_urls_match_v061() {
        let expected = [
            (ProviderId::Openai, "gpt-6-luna", "https://api.openai.com/v1"),
            (ProviderId::Anthropic, "claude-haiku-5-5", "https://api.anthropic.com"),
            (ProviderId::Gemini, "gemini-3.5-flash-lite", "https://generativelanguage.googleapis.com/v1beta"),
            (ProviderId::Groq, "openai/gpt-oss-120b", "https://api.groq.com/openai/v1"),
            (ProviderId::Openrouter, "openrouter/free", "https://openrouter.ai/api/v1"),
            (ProviderId::Deepseek, "deepseek-flash", "https://api.deepseek.com"),
            (ProviderId::Mistral, "mistral-small-latest", "https://api.mistral.ai/v1"),
            (ProviderId::Xai, "grok-4.7", "https://api.x.ai/v1"),
            (ProviderId::Together, "MiniMaxAI/MiniMax-M3.1-Flash", "https://api.together.ai/v1"),
            (ProviderId::Cerebras, "qwen-3.8-27b", "https://api.cerebras.ai/v1"),
            (ProviderId::Qwen, "qwen4-max", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"),
            (ProviderId::Perplexity, "perplexity/sonar", "https://api.perplexity.ai/orchestrator/v1"),
            (ProviderId::Cohere, "command-a-plus-05-2026", "https://api.cohere.com"),
            (ProviderId::Fireworks, "accounts/fireworks/models/glm-5p3-flash", "https://api.fireworks.ai/inference/v1"),
            (ProviderId::Deepinfra, "deepseek-ai/DeepSeek-V4-Flash-0731", "https://api.deepinfra.com/v1/openai"),
            (ProviderId::Novita, "deepseek/deepseek-v4.1-flash", "https://api.novita.ai/openai/v1"),
            (ProviderId::Hyperbolic, "glm-5.3-flash", "https://api.hyperbolic.ai/inference/v1"),
            (ProviderId::Sambanova, "MiniMax-M3.1-Flash", "https://api.sambanova.ai/v1"),
            (ProviderId::Nvidia, "nvidia/nemotron-3-ultra-550b-a55b", "https://integrate.api.nvidia.com/v1"),
            (ProviderId::Zai, "glm-5.4", "https://api.z.ai/api/paas/v4"),
            (ProviderId::Moonshot, "kimi-k3.1-pro", "https://api.moonshot.ai/v1"),
            (ProviderId::Minimax, "MiniMax-M4", "https://api.minimax.io/v1"),
            (ProviderId::Siliconflow, "deepseek-ai/DeepSeek-V4-Flash", "https://api.siliconflow.com/v1"),
            (ProviderId::Ollama, "", "http://localhost:11434"),
            (ProviderId::Lmstudio, "", "http://localhost:1234/v1"),
            (ProviderId::Llamacpp, "", "http://localhost:8080/v1"),
        ];
        for (id, model, base) in expected {
            assert_eq!(id.default_model().unwrap_or(""), model, "default model for {id:?}");
            assert_eq!(id.meta().base_url, Some(base), "base URL for {id:?}");
        }
        assert!(ProviderId::Custom.meta().base_url.is_none());
        assert!(ProviderId::Custom.default_model().is_none());
        assert_eq!(base_url_for_provider(ProviderId::Custom, Some("https://x.test/v1")), Some("https://x.test/v1".to_string()));
        assert_eq!(base_url_for_provider(ProviderId::Custom, None), None);
        assert_eq!(base_url_for_provider(ProviderId::Groq, None), Some("https://api.groq.com/openai/v1".to_string()));
    }

    #[test]
    fn cloud_providers_require_keys_and_have_env_vars() {
        for id in PROVIDER_IDS {
            let meta = id.meta();
            if id.is_local() {
                assert!(!meta.requires_key);
                assert!(meta.env_vars.is_empty());
                continue;
            }
            if id == ProviderId::Custom {
                assert!(!meta.requires_key);
                assert!(meta.key_optional);
                assert_eq!(meta.env_vars, &["KEYHUSH_CUSTOM_API_KEY"][..]);
                continue;
            }
            assert!(meta.requires_key, "{id:?} should require a key");
            assert!(!meta.key_optional);
            assert_eq!(meta.env_vars.len(), 2, "{id:?} env vars");
            assert!(meta.env_vars[0].starts_with("KEYHUSH_"));
            assert!(meta.env_vars[0].ends_with("_API_KEY"));
            assert!(meta.env_vars[1].ends_with("_API_KEY"));
            assert!(meta.keys_url.is_some(), "{id:?} keys URL");
            assert!(meta.docs_url.starts_with("https://"));
        }
    }

    #[test]
    fn provider_options_match_adapters() {
        let stream_options: Vec<ProviderId> = PROVIDER_IDS
            .iter()
            .copied()
            .filter(|id| id.meta().include_stream_options)
            .collect();
        assert_eq!(
            stream_options,
            vec![
                ProviderId::Openai,
                ProviderId::Groq,
                ProviderId::Openrouter,
                ProviderId::Deepseek,
                ProviderId::Xai,
                ProviderId::Cerebras,
                ProviderId::Qwen,
                ProviderId::Perplexity,
                ProviderId::Fireworks,
                ProviderId::Deepinfra,
                ProviderId::Novita,
                ProviderId::Hyperbolic,
                ProviderId::Sambanova,
                ProviderId::Moonshot,
                ProviderId::Minimax,
            ]
        );
        assert!(ProviderId::Together.meta().allow_array);
        assert!(ProviderId::Mistral.meta().keep_aliases);
        assert!(ProviderId::Xai.meta().keep_aliases);
        assert_eq!(ProviderId::Openrouter.meta().models_parse, ModelsParse::OpenRouter);
        assert_eq!(ProviderId::Fireworks.meta().models_parse, ModelsParse::Fireworks);
        assert_eq!(ProviderId::Qwen.meta().models_parse, ModelsParse::Qwen);
        assert_eq!(ProviderId::Anthropic.meta().models_parse, ModelsParse::Anthropic);
        assert_eq!(ProviderId::Gemini.meta().models_parse, ModelsParse::Gemini);
        assert_eq!(ProviderId::Cohere.meta().models_parse, ModelsParse::Cohere);
        assert_eq!(ProviderId::Ollama.meta().models_parse, ModelsParse::OllamaTags);
        assert_eq!(ProviderId::Siliconflow.meta().models_url, Some("models?sub_type=chat"));
        assert_eq!(ProviderId::Lmstudio.meta().kind, ProviderKind::OpenAiCompatible);
        assert!(ProviderId::Lmstudio.meta().local);
        assert!(ProviderId::Llamacpp.meta().local);
        assert_eq!(ProviderId::Xai.message_label(), "xAI");
        assert_eq!(ProviderId::Lmstudio.message_label(), "LM Studio");
        assert_eq!(ProviderId::Llamacpp.message_label(), "llama.cpp");
        assert_eq!(ProviderId::Custom.message_label(), "Custom endpoint");
    }

    #[test]
    fn aliases_parse_case_insensitively() {
        let cases = [
            ("google", ProviderId::Gemini),
            ("CLAUDE", ProviderId::Anthropic),
            ("local", ProviderId::Ollama),
            ("openai-compatible", ProviderId::Custom),
            ("openai_compatible", ProviderId::Custom),
            ("grok", ProviderId::Xai),
            ("x-ai", ProviderId::Xai),
            ("together-ai", ProviderId::Together),
            ("together_ai", ProviderId::Together),
            ("lm-studio", ProviderId::Lmstudio),
            ("lm_studio", ProviderId::Lmstudio),
            ("llama.cpp", ProviderId::Llamacpp),
            ("llama-cpp", ProviderId::Llamacpp),
            ("llama_cpp", ProviderId::Llamacpp),
            ("llama", ProviderId::Llamacpp),
            ("pplx", ProviderId::Perplexity),
            ("fireworks-ai", ProviderId::Fireworks),
            ("fireworks_ai", ProviderId::Fireworks),
            ("deep-infra", ProviderId::Deepinfra),
            ("deep_infra", ProviderId::Deepinfra),
            ("novita-ai", ProviderId::Novita),
            ("novita_ai", ProviderId::Novita),
            ("hyperbolic-ai", ProviderId::Hyperbolic),
            ("samba-nova", ProviderId::Sambanova),
            ("samba_nova", ProviderId::Sambanova),
            ("sambanova_cloud", ProviderId::Sambanova),
            ("nim", ProviderId::Nvidia),
            ("nvidia-nim", ProviderId::Nvidia),
            ("nvidia_nim", ProviderId::Nvidia),
            ("dashscope", ProviderId::Qwen),
            ("alibaba", ProviderId::Qwen),
            ("alibaba-qwen", ProviderId::Qwen),
            ("qwen-intl", ProviderId::Qwen),
            ("qwen_intl", ProviderId::Qwen),
            ("z-ai", ProviderId::Zai),
            ("zhipu", ProviderId::Zai),
            ("glm", ProviderId::Zai),
            ("kimi", ProviderId::Moonshot),
            ("moonshot-ai", ProviderId::Moonshot),
            ("moonshot_ai", ProviderId::Moonshot),
            ("mini-max", ProviderId::Minimax),
            ("silicon-flow", ProviderId::Siliconflow),
            ("silicon_flow", ProviderId::Siliconflow),
            ("silicon-cloud", ProviderId::Siliconflow),
        ];
        for (input, expected) in cases {
            assert_eq!(ProviderId::parse(input), Some(expected), "alias {input}");
            assert_eq!(ProviderId::parse(&format!("  {input}  ")), Some(expected));
        }
        assert_eq!(ProviderId::parse("unknown-provider"), None);
        assert_eq!(ProviderId::parse(""), None);
    }

    #[test]
    fn custom_base_url_validation_matches_cli_rules() {
        assert_eq!(
            validate_custom_base_url("  https://api.example.com/v1/  ").unwrap(),
            "https://api.example.com/v1"
        );
        assert_eq!(
            validate_custom_base_url("https://api.example.com").unwrap(),
            "https://api.example.com"
        );
        assert_eq!(
            validate_custom_base_url("http://localhost:1234/v1/").unwrap(),
            "http://localhost:1234/v1"
        );
        assert_eq!(
            validate_custom_base_url("http://127.0.0.1:8080/v1").unwrap(),
            "http://127.0.0.1:8080/v1"
        );
        assert_eq!(
            validate_custom_base_url("http://[::1]:11434/v1/").unwrap(),
            "http://[::1]:11434/v1"
        );

        assert!(validate_custom_base_url("").unwrap_err().contains("Enter a full URL"));
        assert!(validate_custom_base_url("not a url").unwrap_err().contains("not a valid URL"));
        assert!(validate_custom_base_url("ftp://example.com/v1").unwrap_err().contains("must start with https://"));
        assert!(validate_custom_base_url("http://example.com/v1").unwrap_err().contains("Plain http:// is allowed only"));
        assert!(validate_custom_base_url("http://localhost.evil.test/v1").unwrap_err().contains("Plain http:// is allowed only"));
        assert!(validate_custom_base_url("https://user:pass@example.com/v1").unwrap_err().contains("username and password"));
        assert!(validate_custom_base_url("https://user@example.com/v1").unwrap_err().contains("username and password"));
        assert!(validate_custom_base_url("https://example.com/v1?key=abc").unwrap_err().contains("?query and #fragment"));
        assert!(validate_custom_base_url("https://example.com/v1#frag").unwrap_err().contains("?query and #fragment"));
    }

    #[test]
    fn url_helpers_work() {
        assert_eq!(join_url("https://api.example.com/v1/", "/chat/completions"), "https://api.example.com/v1/chat/completions");
        assert_eq!(join_url("https://api.example.com/v1", "models"), "https://api.example.com/v1/models");
        assert_eq!(join_url("http://localhost:11434", "/api/tags"), "http://localhost:11434/api/tags");
        assert_eq!(host_of("https://api.groq.com/openai/v1/chat/completions"), "api.groq.com");
        assert_eq!(host_of("http://localhost:11434/api/chat"), "localhost:11434");
        assert_eq!(host_of("not a url"), "the provider");
    }
}
