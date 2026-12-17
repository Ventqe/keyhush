import type { Providers } from './types.js';
import { createAnthropicProvider } from './anthropic.js';
import { createGeminiProvider } from './gemini.js';
import { createOllamaProvider } from './ollama.js';
import {
  createCustomProvider,
  createGroqProvider,
  createOpenAiProvider,
  createOpenRouterProvider,
} from './openai-compatible.js';

export type { Providers } from './types.js';

/** Build all provider adapters with one shared fetch implementation (replaceable in tests). */
export function createProviders(fetchImpl: typeof fetch = (input, init) => fetch(input, init)): Providers {
  return {
    openai: createOpenAiProvider(fetchImpl),
    anthropic: createAnthropicProvider(fetchImpl),
    gemini: createGeminiProvider(fetchImpl),
    groq: createGroqProvider(fetchImpl),
    openrouter: createOpenRouterProvider(fetchImpl),
    ollama: createOllamaProvider(fetchImpl),
    custom: createCustomProvider(fetchImpl),
  };
}

export { checkOllama, ollamaNotRunningError } from './ollama.js';
export type { OllamaStatus } from './ollama.js';
