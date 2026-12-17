import { KeyhushError, ProviderError } from '../errors.js';
import type { Secret } from '../security/secrets.js';
import { PROVIDERS, joinUrl } from './catalog.js';
import {
  asStreamError,
  parseJsonResponse,
  readTextLimited,
  retryBeforeFirstText,
  sendFetch,
  sendFetchWithRetry,
  stopReasonError,
  throwHttpError,
} from './http.js';
import { readSse } from './stream.js';
import type { ChatMessage, ChatUsage, FetchLike, ModelInfo, ModelListRequest, Provider, ProviderId, TextHandler, ChatRequest } from './types.js';

interface CompatConfig {
  id: ProviderId;
  label: string;
  baseUrl: string;
  /** Send stream_options.include_usage. Off for gateways that may reject it. */
  includeStreamOptions: boolean;
  /** True for local servers such as LM Studio and llama.cpp (no key, local hints). */
  local?: boolean;
}

interface CompatParseOptions {
  /** Accept a bare JSON array of model objects as well as { data: [] }. */
  allowArray?: boolean;
  /** Drop obvious non-chat models such as embeddings, image, audio and video. */
  filterNonChat?: boolean;
  /** Keep providers' aliases so model checks accept a hot alias. */
  keepAliases?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireKey(id: ProviderId, label: string, apiKey: Secret | undefined): Secret {
  if (!apiKey) {
    const meta = PROVIDERS[id];
    throw new ProviderError(`No API key found for ${label}.`, {
      kind: 'auth',
      hint: `Run \`keyhush init\` to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`,
    });
  }
  return apiKey;
}

function localNotRunningError(config: CompatConfig, baseUrl: string): ProviderError {
  if (config.id === 'llamacpp') {
    return new ProviderError(`llama.cpp is not running at ${baseUrl}.`, {
      kind: 'not_running',
      hint:
        'Start llama-server with `--port 8080`, or use Custom endpoint with the URL it prints. Recent llama.cpp builds listen on http://localhost:9931/v1 by default.',
      provider: 'llama.cpp',
    });
  }
  return new ProviderError(`${config.label} is not running at ${baseUrl}.`, {
    kind: 'not_running',
    hint: 'Start the LM Studio server: open LM Studio, go to the Developer tab, and start the server at http://localhost:1234/v1.',
    provider: config.label,
  });
}

async function sendCompatFetch(
  config: CompatConfig,
  baseUrl: string,
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  try {
    return config.local
      ? await sendFetch(fetchImpl, config.label, url, init, signal)
      : await sendFetchWithRetry(fetchImpl, config.label, url, init, signal);
  } catch (error) {
    if (config.local && error instanceof ProviderError && error.kind === 'network') {
      throw localNotRunningError(config, baseUrl);
    }
    throw error;
  }
}

function eventError(data: unknown): string | null {
  if (!isRecord(data)) return null;
  if (typeof data.error === 'string' && data.error) return data.error;
  if (isRecord(data.error) && typeof data.error.message === 'string' && data.error.message) return data.error.message;
  return null;
}

function nonStreamContent(data: unknown): string {
  if (!isRecord(data) || !Array.isArray(data.choices)) return '';
  const first = data.choices[0];
  if (!isRecord(first) || !isRecord(first.message)) return '';
  return typeof first.message.content === 'string' ? first.message.content : '';
}

function nonStreamFinishReason(data: unknown): string | undefined {
  if (!isRecord(data) || !Array.isArray(data.choices)) return undefined;
  const first = data.choices[0];
  return isRecord(first) && typeof first.finish_reason === 'string' ? first.finish_reason : undefined;
}

/** Map a chat message to the OpenAI-compatible shape, with image parts when present. */
function apiMessage(message: ChatMessage): Record<string, unknown> {
  if (message.images && message.images.length > 0) {
    return {
      role: message.role,
      content: [
        { type: 'text', text: message.content },
        ...message.images.map((image) => ({
          type: 'image_url',
          image_url: { url: `data:${image.mimeType};base64,${image.dataBase64}` },
        })),
      ],
    };
  }
  return { role: message.role, content: message.content };
}

/** Read an OpenAI-style usage object. Returns null when it is missing or malformed. */
function usageFrom(data: unknown): ChatUsage | null {
  if (!isRecord(data) || !isRecord(data.usage)) return null;
  const raw = data.usage;
  const usage: ChatUsage = {};
  if (typeof raw.prompt_tokens === 'number' && Number.isFinite(raw.prompt_tokens) && raw.prompt_tokens >= 0) {
    usage.promptTokens = raw.prompt_tokens;
  }
  if (typeof raw.completion_tokens === 'number' && Number.isFinite(raw.completion_tokens) && raw.completion_tokens >= 0) {
    usage.completionTokens = raw.completion_tokens;
  }
  if (typeof raw.total_tokens === 'number' && Number.isFinite(raw.total_tokens) && raw.total_tokens >= 0) {
    usage.totalTokens = raw.total_tokens;
  }
  return Object.keys(usage).length > 0 ? usage : null;
}

/**
 * Chat via POST <base>/chat/completions with stream: true.
 * Used by OpenAI, Groq, OpenRouter, DeepSeek, Mistral, xAI, Together AI,
 * Cerebras, LM Studio, llama.cpp and custom OpenAI-compatible endpoints.
 */
export async function openAiCompatibleChat(
  config: CompatConfig,
  fetchImpl: FetchLike,
  request: ChatRequest,
  onText: TextHandler,
): Promise<void> {
  const { id, label } = config;
  const needsKey = PROVIDERS[id].requiresKey;
  const apiKey = config.local ? undefined : needsKey ? requireKey(id, label, request.apiKey) : request.apiKey;
  const base = id === 'custom' || config.local ? request.baseUrl ?? config.baseUrl : config.baseUrl;
  if (!base) {
    throw new ProviderError('No base URL is configured for the custom endpoint.', {
      kind: 'bad_request',
      hint: 'Run `keyhush init` and choose Custom endpoint.',
    });
  }

  const url = joinUrl(base, 'chat/completions');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey.reveal()}`;

  const body: Record<string, unknown> = {
    model: request.model,
    messages: request.messages.map(apiMessage),
    stream: true,
  };
  // Only providers whose docs confirm stream_options get the field; strict
  // gateways can reject unknown body fields.
  if (config.includeStreamOptions && id !== 'custom') body.stream_options = { include_usage: true };

  const runOnce = async (emit: TextHandler): Promise<void> => {
    const response = await sendCompatFetch(
      config,
      base,
      fetchImpl,
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      },
      request.signal,
    );

    if (!response.ok) await throwHttpError(label, response);

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const isEventStream = contentType.includes('text/event-stream');
    const isPlainJsonLike =
      !isEventStream && (contentType.includes('application/json') || contentType.includes('text/plain'));

    if (isPlainJsonLike) {
      // Some gateways ignore stream:true and return one JSON object, sometimes
      // with a text/plain content type. Accept it safely.
      let data: unknown;
      try {
        const text = await readTextLimited(response, 8_000_000, {
          idleTimeoutMs: request.idleTimeoutMs,
          providerLabel: label,
          signal: request.signal,
        });
        data = parseJsonResponse(label, text);
      } catch (error) {
        throw asStreamError(label, error, request.signal);
      }
      const errorMessage = eventError(data);
      if (errorMessage) throw new ProviderError(`${label} reported an error: ${errorMessage}`, { kind: 'stream' });
      const content = nonStreamContent(data);
      if (content) emit(content);
      const usage = usageFrom(data);
      if (usage && request.onUsage) request.onUsage(usage);
      const stopError = stopReasonError(label, nonStreamFinishReason(data));
      if (stopError) throw stopError;
      return;
    }

    let sawDone = false;
    let finishReason: string | undefined;
    try {
      for await (const event of readSse(response.body, {
        idleTimeoutMs: request.idleTimeoutMs,
        providerLabel: label,
        signal: request.signal,
      })) {
        const data = event.data.trim();
        if (!data) continue;
        if (data === '[DONE]') {
          sawDone = true;
          break;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          throw new ProviderError(`${label} sent a streamed event keyhush could not read.`, { kind: 'stream' });
        }

        const errorMessage = eventError(parsed);
        if (errorMessage) throw new ProviderError(`${label} reported an error: ${errorMessage}`, { kind: 'stream' });

        const usage = usageFrom(parsed);
        if (usage && request.onUsage) request.onUsage(usage);

        const choices = isRecord(parsed) && Array.isArray(parsed.choices) ? parsed.choices : [];
        const first = choices[0];
        if (!isRecord(first)) continue;

        // OpenRouter can put an error object on the choice itself.
        if (isRecord(first.error) && typeof first.error.message === 'string') {
          throw new ProviderError(`${label} reported an error: ${first.error.message}`, { kind: 'stream' });
        }

        if (typeof first.finish_reason === 'string' && first.finish_reason) {
          finishReason = first.finish_reason;
        }

        const delta = isRecord(first.delta) ? first.delta : null;
        const text = delta?.content;
        if (typeof text === 'string' && text.length > 0) emit(text);
      }
    } catch (error) {
      throw asStreamError(label, error, request.signal);
    }

    if (!sawDone) {
      throw new ProviderError(`${label} connection closed before the reply finished.`, {
        kind: 'interrupted',
        hint: 'Check your connection and try again.',
        provider: label,
      });
    }
    const stopError = stopReasonError(label, finishReason);
    if (stopError) throw stopError;
  };

  await retryBeforeFirstText(request.signal, runOnce, onText);
}

/** GET a JSON document with optional Bearer auth. */
async function fetchModelsJson(
  config: CompatConfig,
  baseUrl: string,
  fetchImpl: FetchLike,
  url: string,
  apiKey: Secret | undefined,
  signal: AbortSignal | undefined,
  idleTimeoutMs?: number,
): Promise<unknown> {
  const label = config.label;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey.reveal()}`;

  const response = await sendCompatFetch(config, baseUrl, fetchImpl, url, { method: 'GET', headers }, signal);
  if (!response.ok) await throwHttpError(label, response);

  let text: string;
  try {
    text = await readTextLimited(response, 8_000_000, {
      idleTimeoutMs,
      providerLabel: label,
      signal,
    });
  } catch (error) {
    throw asStreamError(label, error, signal);
  }
  return parseJsonResponse(label, text);
}

const NON_CHAT_MODEL =
  /(?:^|[/_.-])(?:embed(?:ding|dings|qa)?|rerank(?:er)?|moderation|whisper|tts|transcribe|transcription|speech|audio|image|images|imagine|video|voice|dall-e|flux|sdxl|stable-diffusion|clip|bge|ocr|guard|safety)(?:$|[/_.-])/i;

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0).map((entry) => entry.trim());
  return list.length > 0 ? list : undefined;
}

/**
 * Parse the { data: [{ id }] } shape used by OpenAI, Groq and most
 * OpenAI-compatible gateways. Optional parsing handles bare arrays (older
 * Together listings), non-chat filtering, display names and aliases.
 */
export function parseOpenAiStyleModels(json: unknown, options: CompatParseOptions = {}): ModelInfo[] {
  const list = isRecord(json) && Array.isArray(json.data) ? json.data : options.allowArray && Array.isArray(json) ? json : null;
  if (!list) {
    throw new ProviderError('The endpoint returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of list) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!id || seen.has(id)) continue;
    if (options.filterNonChat && NON_CHAT_MODEL.test(id)) continue;
    if (isRecord(entry.capabilities) && entry.capabilities.completion_chat === false) continue;
    seen.add(id);
    const model: ModelInfo = { id };
    const label =
      typeof entry.name === 'string'
        ? entry.name.trim()
        : typeof entry.display_name === 'string'
          ? entry.display_name.trim()
          : typeof entry.title === 'string'
            ? entry.title.trim()
            : '';
    if (label) model.label = label;
    if (options.keepAliases === true) {
      const aliases = stringList(entry.aliases);
      if (aliases) model.aliases = aliases;
    }
    models.push(model);
  }
  return models;
}

/**
 * Parse OpenRouter's model catalog. A model is free only when prompt,
 * completion AND request prices are all zero. openrouter/auto-style routers
 * use -1 and free variants such as :free use 0, as documented by OpenRouter.
 */
export function parseOpenRouterModels(json: unknown): ModelInfo[] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new ProviderError('OpenRouter returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of json.data) {
    if (!isRecord(entry) || typeof entry.id !== 'string') continue;
    const id = entry.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    let free = id.endsWith(':free');
    if (isRecord(entry.pricing)) {
      const prompt = Number(entry.pricing.prompt);
      const completion = Number(entry.pricing.completion);
      const request = entry.pricing.request === undefined ? 0 : Number(entry.pricing.request);
      free = Number.isFinite(prompt) && prompt === 0 && Number.isFinite(completion) && completion === 0 && Number.isFinite(request) && request === 0;
    }

    const model: ModelInfo = { id, free };
    if (typeof entry.name === 'string' && entry.name.trim()) model.label = entry.name.trim();
    models.push(model);
  }
  return models;
}

/**
 * Parse Fireworks AI's documented Gateway model list:
 * GET https://api.fireworks.ai/v1/accounts/fireworks/models
 * Returns { models: [{ name, displayName, supportsServerless, ... }] }.
 * Checked 2026-12-17. Model ids are full resource names such as
 * accounts/fireworks/models/glm-5p3-flash.
 */
export function parseFireworksModels(json: unknown): ModelInfo[] {
  if (!isRecord(json) || !(Array.isArray(json.models) || Array.isArray(json.data))) {
    throw new ProviderError('Fireworks AI returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const list = Array.isArray(json.models) ? json.models : (json.data as unknown[]);
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    if (entry.supportsServerless === false) continue;
    const rawId = typeof entry.name === 'string' ? entry.name : typeof entry.id === 'string' ? entry.id : '';
    const id = rawId.trim();
    if (!id || seen.has(id) || NON_CHAT_MODEL.test(id)) continue;
    seen.add(id);
    const model: ModelInfo = { id };
    const label = typeof entry.displayName === 'string' ? entry.displayName.trim() : '';
    if (label) model.label = label;
    models.push(model);
  }
  return models;
}

/**
 * Parse Alibaba Qwen / DashScope's documented model list:
 * GET https://dashscope-intl.aliyuncs.com/api/v1/models
 * Returns { output: { models: [{ model, name, inference_metadata, ... }] } }.
 * Also accepts an OpenAI-style { data: [] } list. Checked 2026-12-17.
 */
export function parseQwenModels(json: unknown): ModelInfo[] {
  if (!isRecord(json)) {
    throw new ProviderError('Alibaba Qwen returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const list = isRecord(json.output) && Array.isArray(json.output.models)
    ? json.output.models
    : Array.isArray(json.data)
      ? json.data
      : null;
  if (!list) {
    throw new ProviderError('Alibaba Qwen returned a model list in an unexpected format.', { kind: 'stream' });
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const rawId = typeof entry.model === 'string' ? entry.model : typeof entry.id === 'string' ? entry.id : '';
    const id = rawId.trim();
    if (!id || seen.has(id) || NON_CHAT_MODEL.test(id)) continue;
    // Drop models that explicitly produce something other than text (image, video, audio).
    if (isRecord(entry.inference_metadata)) {
      const out = entry.inference_metadata.response_modality;
      if (Array.isArray(out) && out.length > 0 && !out.some((item) => typeof item === 'string' && item.toLowerCase() === 'text')) {
        continue;
      }
    }
    seen.add(id);
    const model: ModelInfo = { id };
    const label =
      typeof entry.name === 'string'
        ? entry.name.trim()
        : typeof entry.display_name === 'string'
          ? entry.display_name.trim()
          : '';
    if (label) model.label = label;
    models.push(model);
  }
  return models;
}

export function createOpenAiProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'openai', { includeStreamOptions: true });
}

export function createGroqProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'groq', { includeStreamOptions: true });
}

export function createDeepSeekProvider(fetchImpl: FetchLike): Provider {
  // DeepSeek documents stream_options.include_usage on /chat/completions.
  return makeCompatProvider(fetchImpl, 'deepseek', { includeStreamOptions: true });
}

export function createMistralProvider(fetchImpl: FetchLike): Provider {
  // Mistral listings include embeddings and audio models, and aliases.
  return makeCompatProvider(fetchImpl, 'mistral', {
    includeStreamOptions: false,
    parse: { filterNonChat: true, keepAliases: true },
  });
}

export function createXaiProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'xai', {
    includeStreamOptions: true,
    parse: { filterNonChat: true, keepAliases: true },
  });
}

export function createTogetherProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'together', {
    includeStreamOptions: false,
    parse: { allowArray: true, filterNonChat: true },
  });
}

export function createCerebrasProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'cerebras', {
    includeStreamOptions: true,
    parse: { filterNonChat: true },
  });
}

export function createQwenProvider(fetchImpl: FetchLike): Provider {
  // DashScope has no documented OpenAI-style /models path; its model list lives
  // at /api/v1/models on the same host and returns { output: { models: [] } }.
  return makeCompatProvider(fetchImpl, 'qwen', {
    includeStreamOptions: true,
    modelsUrl: 'https://dashscope-intl.aliyuncs.com/api/v1/models',
    parseModels: parseQwenModels,
  });
}

export function createPerplexityProvider(fetchImpl: FetchLike): Provider {
  // Perplexity Orchestrator is OpenAI-compatible and documents stream_options.include_usage.
  return makeCompatProvider(fetchImpl, 'perplexity', {
    includeStreamOptions: true,
    parse: { filterNonChat: true },
  });
}

export function createFireworksProvider(fetchImpl: FetchLike): Provider {
  // Chat uses /inference/v1; the documented model list is the Gateway list under /v1.
  return makeCompatProvider(fetchImpl, 'fireworks', {
    includeStreamOptions: true,
    modelsUrl: 'https://api.fireworks.ai/v1/accounts/fireworks/models?filter=supports_serverless%3Dtrue&pageSize=200',
    parseModels: parseFireworksModels,
  });
}

export function createDeepInfraProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'deepinfra', {
    includeStreamOptions: true,
    parse: { filterNonChat: true },
  });
}

export function createNovitaProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'novita', {
    includeStreamOptions: true,
    parse: { filterNonChat: true },
  });
}

export function createHyperbolicProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'hyperbolic', {
    includeStreamOptions: true,
    parse: { filterNonChat: true },
  });
}

export function createSambaNovaProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'sambanova', {
    includeStreamOptions: true,
    parse: { filterNonChat: true },
  });
}

export function createNvidiaProvider(fetchImpl: FetchLike): Provider {
  // stream_options is only documented per model on hosted NIM; leave it out.
  return makeCompatProvider(fetchImpl, 'nvidia', {
    includeStreamOptions: false,
    parse: { filterNonChat: true },
  });
}

export function createZaiProvider(fetchImpl: FetchLike): Provider {
  // Z.ai documents that usage returns in the last chunk by default; no stream_options.
  return makeCompatProvider(fetchImpl, 'zai', {
    includeStreamOptions: false,
    parse: { filterNonChat: true },
  });
}

export function createMoonshotProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'moonshot', {
    includeStreamOptions: true,
    parse: { filterNonChat: true },
  });
}

export function createMiniMaxProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'minimax', {
    includeStreamOptions: true,
    parse: { filterNonChat: true },
  });
}

export function createSiliconFlowProvider(fetchImpl: FetchLike): Provider {
  // SiliconFlow filters chat models with ?sub_type=chat. stream_options is not documented.
  return makeCompatProvider(fetchImpl, 'siliconflow', {
    includeStreamOptions: false,
    modelsUrl: 'models?sub_type=chat',
    parse: { filterNonChat: true },
  });
}

export function createLmStudioProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'lmstudio', {
    includeStreamOptions: false,
    local: true,
    parse: { filterNonChat: true },
  });
}

export function createLlamaCppProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'llamacpp', {
    includeStreamOptions: false,
    local: true,
    parse: { filterNonChat: true },
  });
}

export function createOpenRouterProvider(fetchImpl: FetchLike): Provider {
  const config: CompatConfig = {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: PROVIDERS.openrouter.baseUrl ?? '',
    includeStreamOptions: true,
  };
  return {
    id: 'openrouter',
    chat: (request, onText) => openAiCompatibleChat(config, fetchImpl, request, onText),
    listModels: async (request: ModelListRequest = {}) => {
      // The catalog is public. Do not send the key here; it is only needed for chat.
      const url = `${config.baseUrl}/models?endpoints=/api/v1/chat/completions`;
      const json = await fetchModelsJson(
        config,
        config.baseUrl,
        fetchImpl,
        url,
        undefined,
        request.signal,
        request.idleTimeoutMs,
      );
      return parseOpenRouterModels(json);
    },
  };
}

export function createCustomProvider(fetchImpl: FetchLike): Provider {
  return makeCompatProvider(fetchImpl, 'custom', { includeStreamOptions: false });
}

const PROVIDER_MESSAGE_LABELS: Partial<Record<ProviderId, string>> = {
  xai: 'xAI',
  lmstudio: 'LM Studio',
  custom: 'Custom endpoint',
};

function messageLabel(id: ProviderId): string {
  return PROVIDER_MESSAGE_LABELS[id] ?? PROVIDERS[id].label;
}

function makeCompatProvider(
  fetchImpl: FetchLike,
  id: ProviderId,
  options: {
    includeStreamOptions: boolean;
    local?: boolean;
    parse?: CompatParseOptions;
    /** Override the model-list URL (absolute) or path relative to the base URL. */
    modelsUrl?: string;
    /** Custom parser for the model-list response. */
    parseModels?: (json: unknown) => ModelInfo[];
  },
): Provider {
  const label = messageLabel(id);
  const config: CompatConfig = {
    id,
    label,
    baseUrl: PROVIDERS[id].baseUrl ?? '',
    includeStreamOptions: options.includeStreamOptions,
    local: options.local,
  };
  const parse = options.parse ?? {};

  const keyFor = (apiKey: Secret | undefined): Secret | undefined => {
    if (config.local) return undefined;
    if (PROVIDERS[id].requiresKey) return requireKey(id, label, apiKey);
    return apiKey;
  };

  return {
    id,
    chat: (request, onText) => openAiCompatibleChat(config, fetchImpl, request, onText),
    listModels: async (request: ModelListRequest = {}) => {
      const apiKey = keyFor(request.apiKey);
      const base = id === 'custom' || config.local ? request.baseUrl ?? config.baseUrl : config.baseUrl;
      if (!base) {
        throw new ProviderError('No base URL is configured for the custom endpoint.', {
          kind: 'bad_request',
          hint: 'Run `keyhush init` and choose Custom endpoint.',
        });
      }
      const modelListUrl = options.modelsUrl
        ? /^https?:\/\//.test(options.modelsUrl)
          ? options.modelsUrl
          : joinUrl(base, options.modelsUrl)
        : joinUrl(base, 'models');
      const json = await fetchModelsJson(
        config,
        base,
        fetchImpl,
        modelListUrl,
        apiKey,
        request.signal,
        request.idleTimeoutMs,
      );
      return options.parseModels ? options.parseModels(json) : parseOpenAiStyleModels(json, parse);
    },
  };
}

// Re-exported so adapters/tests can share the exact retry-safe abort error type.
export { KeyhushError };
