import type { Secret } from '../security/secrets.js';

export type ProviderId =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'deepseek'
  | 'mistral'
  | 'xai'
  | 'together'
  | 'cerebras'
  | 'qwen'
  | 'perplexity'
  | 'cohere'
  | 'fireworks'
  | 'deepinfra'
  | 'novita'
  | 'hyperbolic'
  | 'sambanova'
  | 'nvidia'
  | 'zai'
  | 'moonshot'
  | 'minimax'
  | 'siliconflow'
  | 'ollama'
  | 'lmstudio'
  | 'llamacpp'
  | 'custom';

export interface ImagePart {
  /** File name, shown in the terminal only. */
  name: string;
  /** Detected image type, for example image/png. */
  mimeType: string;
  /** Raw base64 data, without the data: URL prefix. */
  dataBase64: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Local images attached to this message. Sent only to the provider. */
  images?: readonly ImagePart[];
}

export interface ChatUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ModelInfo {
  id: string;
  label?: string;
  free?: boolean;
  note?: string;
  /** Other IDs that the provider accepts for this same model, when listed. */
  aliases?: readonly string[];
}

export interface ProviderAuth {
  apiKey?: Secret;
  baseUrl?: string;
}

export interface ChatRequest extends ProviderAuth {
  model: string;
  messages: readonly ChatMessage[];
  signal?: AbortSignal;
  /** Called when the provider reports token usage for this request. */
  onUsage?: (usage: ChatUsage) => void;
  /** Override the idle timeout for each body read (milliseconds). Used by tests. */
  idleTimeoutMs?: number;
}

export type TextHandler = (text: string) => void;

export interface ModelListRequest extends ProviderAuth {
  signal?: AbortSignal;
  /** Override the idle timeout for each body read (milliseconds). Used by tests. */
  idleTimeoutMs?: number;
}

export interface Provider {
  readonly id: ProviderId;
  chat(request: ChatRequest, onText: TextHandler): Promise<void>;
  listModels(request?: ModelListRequest): Promise<ModelInfo[]>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type Providers = { readonly [K in ProviderId]: Provider };
