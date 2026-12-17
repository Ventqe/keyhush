import type { Providers } from './types.js';
import { createAnthropicProvider } from './anthropic.js';
import { createCohereProvider } from './cohere.js';
import { createGeminiProvider } from './gemini.js';
import { createOllamaProvider } from './ollama.js';
import {
  createCerebrasProvider,
  createCustomProvider,
  createDeepInfraProvider,
  createDeepSeekProvider,
  createFireworksProvider,
  createGroqProvider,
  createHyperbolicProvider,
  createLlamaCppProvider,
  createLmStudioProvider,
  createMiniMaxProvider,
  createMistralProvider,
  createMoonshotProvider,
  createNovitaProvider,
  createNvidiaProvider,
  createOpenAiProvider,
  createOpenRouterProvider,
  createPerplexityProvider,
  createQwenProvider,
  createSambaNovaProvider,
  createSiliconFlowProvider,
  createTogetherProvider,
  createXaiProvider,
  createZaiProvider,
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
    deepseek: createDeepSeekProvider(fetchImpl),
    mistral: createMistralProvider(fetchImpl),
    xai: createXaiProvider(fetchImpl),
    together: createTogetherProvider(fetchImpl),
    cerebras: createCerebrasProvider(fetchImpl),
    qwen: createQwenProvider(fetchImpl),
    perplexity: createPerplexityProvider(fetchImpl),
    cohere: createCohereProvider(fetchImpl),
    fireworks: createFireworksProvider(fetchImpl),
    deepinfra: createDeepInfraProvider(fetchImpl),
    novita: createNovitaProvider(fetchImpl),
    hyperbolic: createHyperbolicProvider(fetchImpl),
    sambanova: createSambaNovaProvider(fetchImpl),
    nvidia: createNvidiaProvider(fetchImpl),
    zai: createZaiProvider(fetchImpl),
    moonshot: createMoonshotProvider(fetchImpl),
    minimax: createMiniMaxProvider(fetchImpl),
    siliconflow: createSiliconFlowProvider(fetchImpl),
    ollama: createOllamaProvider(fetchImpl),
    lmstudio: createLmStudioProvider(fetchImpl),
    llamacpp: createLlamaCppProvider(fetchImpl),
    custom: createCustomProvider(fetchImpl),
  };
}

export { checkOllama, ollamaNotRunningError } from './ollama.js';
export type { OllamaStatus } from './ollama.js';
