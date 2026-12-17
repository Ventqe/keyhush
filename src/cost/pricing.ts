import type { ProviderId } from '../providers/types.js';

/**
 * Rough model prices for keyhush's cost estimates, in USD or GBP per 1 million
 * tokens. These are estimates only and change often: edit this file when a
 * provider changes its prices, or add a row for a model you use.
 * keyhush always labels cost output as an estimate.
 *
 * Default paid model prices were checked against the official provider
 * pricing pages on 2026-12-17 (see PRICING_CHECKED_DATE and
 * test/pricing.test.ts). Prompt-length tiers apply the higher rate to all
 * tokens in the request when the prompt exceeds the threshold.
 */
export type Currency = 'USD' | 'GBP';

export const PRICING_CHECKED_DATE = '2026-12-17';

export interface PriceTier {
  /** The higher price applies when the prompt has MORE tokens than this. */
  abovePromptTokens: number;
  inputPerMillion: number;
  outputPerMillion: number;
  note?: string;
}

export interface PriceEntry {
  provider: ProviderId;
  model: string;
  inputPerMillion: number;
  outputPerMillion: number;
  currency: Currency;
  note?: string;
  /** Prompt-length tiers, checked in order of `abovePromptTokens`. */
  tiers?: readonly PriceTier[];
}

export const PRICING_TABLE: readonly PriceEntry[] = [
  // OpenAI — checked 2026-12-17. gpt-6-luna is $0.10/$0.50 up to 272K
  // prompt tokens, then $0.20/$0.75 applies to the whole request.
  // gpt-6 and gpt-6-mini are not current model IDs and have no rows.
  {
    provider: 'openai',
    model: 'gpt-6-luna',
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    currency: 'USD',
    tiers: [
      {
        abovePromptTokens: 272_000,
        inputPerMillion: 0.2,
        outputPerMillion: 0.75,
        note: 'Long prompt rate over 272K tokens',
      },
    ],
  },

  // Anthropic — checked 2026-12-17. Haiku 5.5 is $0.10/$0.50 up to 100K
  // prompt tokens, then $0.50/$2.50 applies to the whole request.
  // Sonnet 5.5 and Opus 5.5 have flat prices up to 1M context.
  {
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    currency: 'USD',
    tiers: [
      {
        abovePromptTokens: 100_000,
        inputPerMillion: 0.5,
        outputPerMillion: 2.5,
        note: 'Long prompt rate over 100K tokens',
      },
    ],
  },
  { provider: 'anthropic', model: 'claude-sonnet-5-5', inputPerMillion: 2, outputPerMillion: 10, currency: 'USD' },
  { provider: 'anthropic', model: 'claude-opus-5-5', inputPerMillion: 4, outputPerMillion: 20, currency: 'USD' },

  // Google Gemini — checked 2026-12-17. gemini-3.5-pro is not released and
  // gemini-3.5-flash is no longer in the current Gemini API catalog.
  { provider: 'gemini', model: 'gemini-3.5-flash-lite', inputPerMillion: 0.3, outputPerMillion: 2.5, currency: 'USD' },

  // Groq — checked 2026-12-17. Flat prices across the 131K context.
  { provider: 'groq', model: 'openai/gpt-oss-120b', inputPerMillion: 0.33, outputPerMillion: 0.71, currency: 'USD' },
  { provider: 'groq', model: 'openai/gpt-oss-20b', inputPerMillion: 0.17, outputPerMillion: 0.36, currency: 'USD' },

  // OpenRouter free router. Models ending in ":free" are handled as free too.
  { provider: 'openrouter', model: 'openrouter/free', inputPerMillion: 0, outputPerMillion: 0, currency: 'USD', note: 'Free router' },

  // DeepSeek. Peak prices; off-peak prices are half. Checked 2026-12-17.
  { provider: 'deepseek', model: 'deepseek-flash', inputPerMillion: 0.3, outputPerMillion: 1.2, currency: 'USD', note: 'Peak price; off-peak is half' },
  { provider: 'deepseek', model: 'deepseek-v4-pro', inputPerMillion: 1.32, outputPerMillion: 3.96, currency: 'USD', note: 'Peak price; off-peak is half' },

  // Mistral. Standard API prices. Checked 2026-12-17.
  { provider: 'mistral', model: 'mistral-small-latest', inputPerMillion: 0.15, outputPerMillion: 0.6, currency: 'USD' },
  { provider: 'mistral', model: 'mistral-large-latest', inputPerMillion: 0.7, outputPerMillion: 2.1, currency: 'USD' },
  { provider: 'mistral', model: 'ministral-14b-latest', inputPerMillion: 0.2, outputPerMillion: 0.2, currency: 'USD' },
  { provider: 'mistral', model: 'ministral-8b-latest', inputPerMillion: 0.15, outputPerMillion: 0.15, currency: 'USD' },
  { provider: 'mistral', model: 'ministral-3b-latest', inputPerMillion: 0.1, outputPerMillion: 0.1, currency: 'USD' },

  // xAI (Grok). Short context prices; prompts over 200k tokens cost more.
  { provider: 'xai', model: 'grok-4.7', inputPerMillion: 2, outputPerMillion: 6, currency: 'USD', note: 'Short context; long context costs more' },
  { provider: 'xai', model: 'grok-4.6', inputPerMillion: 2, outputPerMillion: 6, currency: 'USD', note: 'Short context; long context costs more' },
  { provider: 'xai', model: 'grok-4.5', inputPerMillion: 2, outputPerMillion: 6, currency: 'USD', note: 'Short context; long context costs more' },
  { provider: 'xai', model: 'grok-4.3', inputPerMillion: 1.25, outputPerMillion: 2.5, currency: 'USD', note: 'Short context; long context costs more' },

  // Together AI serverless models. Checked 2026-12-17.
  { provider: 'together', model: 'MiniMaxAI/MiniMax-M3.1-Flash', inputPerMillion: 0.15, outputPerMillion: 0.6, currency: 'USD' },
  { provider: 'together', model: 'deepseek-ai/DeepSeek-V4.1-Flash', inputPerMillion: 0.3, outputPerMillion: 1.2, currency: 'USD' },
  { provider: 'together', model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', inputPerMillion: 0.24, outputPerMillion: 0.96, currency: 'USD' },
  { provider: 'together', model: 'meta-models/Muse-Glimmer-30B', inputPerMillion: 0.35, outputPerMillion: 1.5, currency: 'USD' },
  { provider: 'together', model: 'Qwen/Qwen3.8-Flash', inputPerMillion: 0.15, outputPerMillion: 0.47, currency: 'USD' },
  { provider: 'together', model: 'Prism-ML/Ternary-Bonsai-27B', inputPerMillion: 0, outputPerMillion: 0, currency: 'USD', note: 'Free model' },

  // Cerebras Inference. Checked 2026-12-17. Other models have no row yet, so /cost says unknown.
  { provider: 'cerebras', model: 'qwen-3.8-27b', inputPerMillion: 0.99, outputPerMillion: 1.49, currency: 'USD' },
  { provider: 'cerebras', model: 'gpt-oss-120b', inputPerMillion: 0.35, outputPerMillion: 0.75, currency: 'USD' },

  // New cloud providers below. Prices checked on 2026-12-17 from official pricing pages.
  // Alibaba Qwen (DashScope international, Singapore pay-as-you-go).
  { provider: 'qwen', model: 'qwen4-max', inputPerMillion: 1.5, outputPerMillion: 4.5, currency: 'USD' },
  { provider: 'qwen', model: 'qwen3.8-max', inputPerMillion: 2, outputPerMillion: 6, currency: 'USD' },

  // Perplexity Orchestrator API.
  { provider: 'perplexity', model: 'perplexity/sonar', inputPerMillion: 0.25, outputPerMillion: 2.5, currency: 'USD' },
  { provider: 'perplexity', model: 'perplexity/hydra-1-flash', inputPerMillion: 0.15, outputPerMillion: 0.5, currency: 'USD' },

  // Cohere. Command A+ has no published paid per-token price (free trial keys and
  // contact sales for production), so its default reports unknown pricing in /cost.
  { provider: 'cohere', model: 'command-a-03-2025', inputPerMillion: 2.5, outputPerMillion: 10, currency: 'USD' },
  { provider: 'cohere', model: 'command-r7b-12-2024', inputPerMillion: 0.0375, outputPerMillion: 0.15, currency: 'USD' },

  // Fireworks AI standard serverless tier.
  { provider: 'fireworks', model: 'accounts/fireworks/models/glm-5p3-flash', inputPerMillion: 0.15, outputPerMillion: 0.5, currency: 'USD' },
  { provider: 'fireworks', model: 'accounts/fireworks/models/deepseek-v4p1-flash-1017', inputPerMillion: 0.3, outputPerMillion: 1.2, currency: 'USD' },

  // DeepInfra standard tier.
  { provider: 'deepinfra', model: 'deepseek-ai/DeepSeek-V4-Flash-0731', inputPerMillion: 0.06, outputPerMillion: 0.18, currency: 'USD' },

  // Novita AI pay-as-you-go.
  { provider: 'novita', model: 'deepseek/deepseek-v4.1-flash', inputPerMillion: 0.3, outputPerMillion: 1.2, currency: 'USD' },

  // Hyperbolic pay-as-you-go.
  { provider: 'hyperbolic', model: 'glm-5.3-flash', inputPerMillion: 0.15, outputPerMillion: 0.5, currency: 'USD' },
  { provider: 'hyperbolic', model: 'deepseek-v4.1-flash', inputPerMillion: 0.3, outputPerMillion: 1.2, currency: 'USD' },

  // SambaNova Cloud developer tier.
  { provider: 'sambanova', model: 'MiniMax-M3.1-Flash', inputPerMillion: 0.3, outputPerMillion: 1.2, currency: 'USD' },
  { provider: 'sambanova', model: 'GLM-5.3', inputPerMillion: 2.8, outputPerMillion: 8.8, currency: 'USD' },
  { provider: 'sambanova', model: 'gpt-oss-120b', inputPerMillion: 0.22, outputPerMillion: 0.59, currency: 'USD' },

  // NVIDIA NIM hosted endpoints: free to prototype with rate limits; no published
  // per-token price. Production use needs NVIDIA AI Enterprise.
  { provider: 'nvidia', model: 'nvidia/nemotron-3-ultra-550b-a55b', inputPerMillion: 0, outputPerMillion: 0, currency: 'USD', note: 'Free hosted prototyping; production needs NVIDIA AI Enterprise' },
  { provider: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b', inputPerMillion: 0, outputPerMillion: 0, currency: 'USD', note: 'Free hosted prototyping; production needs NVIDIA AI Enterprise' },

  // Z.ai pay-as-you-go.
  { provider: 'zai', model: 'glm-5.4', inputPerMillion: 1.4, outputPerMillion: 4.4, currency: 'USD' },
  { provider: 'zai', model: 'glm-5.3-flash', inputPerMillion: 0.15, outputPerMillion: 0.5, currency: 'USD' },
  { provider: 'zai', model: 'glm-5.3', inputPerMillion: 1.4, outputPerMillion: 4.4, currency: 'USD' },

  // Moonshot AI standard pay-as-you-go.
  { provider: 'moonshot', model: 'kimi-k3.1-pro', inputPerMillion: 2, outputPerMillion: 10, currency: 'USD' },
  { provider: 'moonshot', model: 'kimi-k3', inputPerMillion: 3, outputPerMillion: 15, currency: 'USD' },

  // MiniMax pay-as-you-go.
  { provider: 'minimax', model: 'MiniMax-M4', inputPerMillion: 0.8, outputPerMillion: 3.1, currency: 'USD' },
  { provider: 'minimax', model: 'MiniMax-M3.1-Flash', inputPerMillion: 0.15, outputPerMillion: 0.6, currency: 'USD' },

  // SiliconFlow international pay-as-you-go.
  { provider: 'siliconflow', model: 'deepseek-ai/DeepSeek-V4-Flash', inputPerMillion: 0.13, outputPerMillion: 0.28, currency: 'USD' },
  { provider: 'siliconflow', model: 'deepseek-ai/DeepSeek-V4.1-Flash', inputPerMillion: 0.15, outputPerMillion: 0.6, currency: 'USD' },

  // Add your own rows here. Prices are per 1 million tokens. Example GBP row:
  // { provider: 'openai', model: 'gpt-6-luna', inputPerMillion: 1.0, outputPerMillion: 8.0, currency: 'GBP' },
];

/**
 * The currency a provider bills in. A cap entered with /cost cap <amount> is
 * in this currency unless the pricing table says otherwise for the model.
 */
export function providerCurrency(_provider: ProviderId): Currency {
  return 'USD';
}

export interface PriceLookup {
  known: boolean;
  inputPerMillion: number;
  outputPerMillion: number;
  currency: Currency;
  isFree: boolean;
  local: boolean;
  note?: string;
}

function unknownPrice(provider: ProviderId, note: string): PriceLookup {
  return {
    known: false,
    inputPerMillion: 0,
    outputPerMillion: 0,
    currency: providerCurrency(provider),
    isFree: false,
    local: false,
    note,
  };
}

/**
 * Find a rough price for a model. Unknown models return known:false so callers
 * can say plainly that the cost is not known instead of guessing.
 * When `promptTokens` is given, prompt-length tiers select the rate for that
 * prompt size; callers that omit it get the short-prompt rate and its note.
 */
export function lookupPrice(provider: ProviderId, model: string, promptTokens?: number): PriceLookup {
  const id = model.trim();

  if (provider === 'ollama' || provider === 'lmstudio' || provider === 'llamacpp') {
    return {
      known: true,
      inputPerMillion: 0,
      outputPerMillion: 0,
      currency: providerCurrency(provider),
      isFree: true,
      local: true,
      note: 'Runs on this PC',
    };
  }

  if (provider === 'custom') {
    return unknownPrice(provider, 'Pricing for custom endpoints is unknown');
  }

  if (provider === 'openrouter' && (id === 'openrouter/free' || id.endsWith(':free'))) {
    return {
      known: true,
      inputPerMillion: 0,
      outputPerMillion: 0,
      currency: providerCurrency(provider),
      isFree: true,
      local: false,
      note: 'Free model',
    };
  }

  const entry = PRICING_TABLE.find((row) => row.provider === provider && row.model === id);
  if (!entry) {
    return unknownPrice(provider, 'No price in the table for this model');
  }

  let inputPerMillion = entry.inputPerMillion;
  let outputPerMillion = entry.outputPerMillion;
  let note = entry.note;
  if (promptTokens !== undefined && Number.isFinite(promptTokens) && entry.tiers && entry.tiers.length > 0) {
    const tokens = Math.max(0, promptTokens);
    let selected: PriceTier | undefined;
    for (const tier of entry.tiers) {
      if (tokens > tier.abovePromptTokens) selected = tier;
    }
    if (selected) {
      inputPerMillion = selected.inputPerMillion;
      outputPerMillion = selected.outputPerMillion;
      note = selected.note ?? `Long prompt rate over ${selected.abovePromptTokens} tokens`;
    }
  }

  return {
    known: true,
    inputPerMillion,
    outputPerMillion,
    currency: entry.currency,
    isFree: inputPerMillion === 0 && outputPerMillion === 0,
    local: false,
    ...(note ? { note } : {}),
  };
}
