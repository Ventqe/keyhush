import type { ChatMessage, ProviderId } from '../providers/types.js';
import { lookupPrice, type Currency } from './pricing.js';

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  /** True when tokens were counted locally instead of reported by the provider. */
  estimated: boolean;
}

export interface CostEstimate {
  /** False when the pricing table has no price for this model. */
  known: boolean;
  amount?: number;
  currency: Currency;
  inputTokens: number;
  outputTokens: number;
  free: boolean;
  local: boolean;
  note?: string;
}

/** Rough token count from text length. Always labelled as an estimate. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/** Rough input token count for a message list, including attached images. */
export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += estimateTokens(message.content) + 4;
    total += (message.images?.length ?? 0) * 800;
  }
  return total;
}

/** Rough cost from a known price row and token counts. */
export function estimateCost(
  provider: ProviderId,
  model: string,
  promptTokens: number,
  completionTokens: number,
): CostEstimate {
  // Prompt length chooses the price tier, so pass promptTokens here.
  const price = lookupPrice(provider, model, promptTokens);
  const base = {
    currency: price.currency,
    inputTokens: promptTokens,
    outputTokens: completionTokens,
    free: price.isFree,
    local: price.local,
    ...(price.note ? { note: price.note } : {}),
  };
  if (!price.known) {
    return { known: false, ...base };
  }
  const amount = (promptTokens * price.inputPerMillion + completionTokens * price.outputPerMillion) / 1_000_000;
  return { known: true, amount, ...base };
}

/** Estimate a request before it is sent, with room for the reply tokens. */
export function estimateRequest(
  provider: ProviderId,
  model: string,
  messages: readonly ChatMessage[],
  expectedOutputTokens = 800,
): CostEstimate {
  return estimateCost(provider, model, estimateMessagesTokens(messages), Math.max(0, expectedOutputTokens));
}

/** Plain number plus currency code, for example "0.0012 USD". */
export function formatAmount(amount: number, currency: Currency): string {
  if (!Number.isFinite(amount)) return `0.0000 ${currency}`;
  if (amount === 0) return `0.0000 ${currency}`;
  if (amount > 0 && amount < 0.0001) return `<0.0001 ${currency}`;
  const decimals = amount > 0 && amount < 0.01 ? 6 : 4;
  return `${amount.toFixed(decimals)} ${currency}`;
}

/** Parse a plain positive cap amount like "0.50" or "5". Returns null if invalid. */
export function parseCapAmount(raw: string): number | null {
  const text = raw.trim();
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > 1_000_000) return null;
  return value;
}

export interface CapCheck {
  /** False when there is no cap or the price is unknown. */
  checked: boolean;
  ok: boolean;
  cap?: number;
  spent?: number;
  projected?: number;
  overBy?: number;
  currency?: Currency;
  estimate?: CostEstimate;
}

/** Check a request estimate against a spend cap in the same currency. */
export function checkRequestAgainstCap(input: { cap?: number; spent: number; estimate: CostEstimate }): CapCheck {
  const { cap, spent, estimate } = input;
  if (cap === undefined) return { checked: false, ok: true, estimate };
  if (!estimate.known || estimate.amount === undefined) {
    return { checked: false, ok: true, cap, spent, currency: estimate.currency, estimate };
  }
  const projected = spent + estimate.amount;
  const ok = projected <= cap + 1e-9;
  return {
    checked: true,
    ok,
    cap,
    spent,
    projected,
    ...(ok ? {} : { overBy: projected - cap }),
    currency: estimate.currency,
    estimate,
  };
}

export interface CostTotals {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costByCurrency: Partial<Record<Currency, number>>;
  unknownCostRequests: number;
  freeRequests: number;
  anyEstimatedUsage: boolean;
}

/** Session totals for /cost. Tracks tokens and estimated cost; stores nothing secret. */
export class SessionCostTracker {
  private totals: CostTotals = {
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costByCurrency: {},
    unknownCostRequests: 0,
    freeRequests: 0,
    anyEstimatedUsage: false,
  };
  private costByProvider = new Map<ProviderId, Partial<Record<Currency, number>>>();

  /**
   * Record one call. Currency totals cover the whole session; when `provider`
   * is given, the cost is also stored per provider so spend caps apply to the
   * provider that will take the next request.
   */
  record(usage: TokenUsage, estimate: CostEstimate, provider?: ProviderId): void {
    this.totals.requests += 1;
    this.totals.promptTokens += Math.max(0, usage.promptTokens);
    this.totals.completionTokens += Math.max(0, usage.completionTokens);
    this.totals.totalTokens += Math.max(0, usage.promptTokens) + Math.max(0, usage.completionTokens);
    if (usage.estimated) this.totals.anyEstimatedUsage = true;
    if (estimate.free) this.totals.freeRequests += 1;
    if (estimate.known && estimate.amount !== undefined) {
      const currency = estimate.currency;
      this.totals.costByCurrency[currency] = (this.totals.costByCurrency[currency] ?? 0) + estimate.amount;
      if (provider) {
        const existing = this.costByProvider.get(provider) ?? {};
        existing[currency] = (existing[currency] ?? 0) + estimate.amount;
        this.costByProvider.set(provider, existing);
      }
    } else {
      this.totals.unknownCostRequests += 1;
    }
  }

  getTotals(): CostTotals {
    return {
      ...this.totals,
      costByCurrency: { ...this.totals.costByCurrency },
    };
  }

  /** Total session spend in a currency across all providers (overview only). */
  spentIn(currency: Currency): number {
    return this.totals.costByCurrency[currency] ?? 0;
  }

  /** Session spend for one provider in a currency. Use this for spend caps. */
  spentFor(provider: ProviderId, currency: Currency): number {
    return this.costByProvider.get(provider)?.[currency] ?? 0;
  }

  reset(): void {
    this.totals = {
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costByCurrency: {},
      unknownCostRequests: 0,
      freeRequests: 0,
      anyEstimatedUsage: false,
    };
    this.costByProvider = new Map();
  }
}
