import type { ProviderId } from '../providers/types.js';

/**
 * Rough model prices for keyhush's cost estimates, in USD or GBP per 1 million
 * tokens. These are estimates only and change often: edit this file when a
 * provider changes its prices, or add a row for a model you use.
 * keyhush always labels cost output as an estimate.
 */
export type Currency = 'USD' | 'GBP';

export interface PriceEntry {
  provider: ProviderId;
  model: string;
  inputPerMillion: number;
  outputPerMillion: number;
  currency: Currency;
  note?: string;
}

export const PRICING_TABLE: readonly PriceEntry[] = [
  // OpenAI
  { provider: 'openai', model: 'gpt-6-luna', inputPerMillion: 0.2, outputPerMillion: 0.8, currency: 'USD' },
  { provider: 'openai', model: 'gpt-6', inputPerMillion: 1.25, outputPerMillion: 10, currency: 'USD' },
  { provider: 'openai', model: 'gpt-6-mini', inputPerMillion: 0.25, outputPerMillion: 2, currency: 'USD' },

  // Anthropic
  { provider: 'anthropic', model: 'claude-haiku-5-5', inputPerMillion: 1, outputPerMillion: 5, currency: 'USD' },
  { provider: 'anthropic', model: 'claude-sonnet-5-5', inputPerMillion: 3, outputPerMillion: 15, currency: 'USD' },
  { provider: 'anthropic', model: 'claude-opus-5-5', inputPerMillion: 15, outputPerMillion: 75, currency: 'USD' },

  // Google Gemini
  { provider: 'gemini', model: 'gemini-3.5-flash-lite', inputPerMillion: 0.1, outputPerMillion: 0.4, currency: 'USD' },
  { provider: 'gemini', model: 'gemini-3.5-flash', inputPerMillion: 0.3, outputPerMillion: 2.5, currency: 'USD' },
  { provider: 'gemini', model: 'gemini-3.5-pro', inputPerMillion: 1.25, outputPerMillion: 10, currency: 'USD' },

  // Groq
  { provider: 'groq', model: 'openai/gpt-oss-120b', inputPerMillion: 0.15, outputPerMillion: 0.75, currency: 'USD' },
  { provider: 'groq', model: 'openai/gpt-oss-20b', inputPerMillion: 0.1, outputPerMillion: 0.5, currency: 'USD' },

  // OpenRouter free router. Models ending in ":free" are handled as free too.
  { provider: 'openrouter', model: 'openrouter/free', inputPerMillion: 0, outputPerMillion: 0, currency: 'USD', note: 'Free router' },

  // Add your own rows here. Prices are per 1 million tokens. Example GBP row:
  // { provider: 'openai', model: 'gpt-6', inputPerMillion: 1.0, outputPerMillion: 8.0, currency: 'GBP' },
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
 */
export function lookupPrice(provider: ProviderId, model: string): PriceLookup {
  const id = model.trim();

  if (provider === 'ollama') {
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

  return {
    known: true,
    inputPerMillion: entry.inputPerMillion,
    outputPerMillion: entry.outputPerMillion,
    currency: entry.currency,
    isFree: entry.inputPerMillion === 0 && entry.outputPerMillion === 0,
    local: false,
    ...(entry.note ? { note: entry.note } : {}),
  };
}
