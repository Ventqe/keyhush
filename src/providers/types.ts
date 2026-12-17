import type { Secret } from '../security/secrets.js';

export type ProviderId = 'openai' | 'anthropic' | 'gemini' | 'groq' | 'openrouter' | 'ollama' | 'custom';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ModelInfo {
  id: string;
  label?: string;
  free?: boolean;
  note?: string;
}

export interface ProviderAuth {
  apiKey?: Secret;
  baseUrl?: string;
}

export interface ChatRequest extends ProviderAuth {
  model: string;
  messages: readonly ChatMessage[];
  signal?: AbortSignal;
}

export type TextHandler = (text: string) => void;

export interface ModelListRequest extends ProviderAuth {
  signal?: AbortSignal;
}

export interface Provider {
  readonly id: ProviderId;
  chat(request: ChatRequest, onText: TextHandler): Promise<void>;
  listModels(request?: ModelListRequest): Promise<ModelInfo[]>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type Providers = { readonly [K in ProviderId]: Provider };
