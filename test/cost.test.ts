import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SessionCostTracker,
  checkRequestAgainstCap,
  estimateCost,
  estimateMessagesTokens,
  estimateRequest,
  estimateTokens,
  formatAmount,
  parseCapAmount,
  type CostEstimate,
} from '../src/cost/cost.js';
import { PRICING_TABLE, lookupPrice, providerCurrency } from '../src/cost/pricing.js';
import type { ChatMessage } from '../src/providers/types.js';

test('pricing table has editable rows with valid currency and numeric prices', () => {
  assert.ok(PRICING_TABLE.length >= 8);
  for (const row of PRICING_TABLE) {
    assert.ok(row.currency === 'USD' || row.currency === 'GBP');
    assert.ok(Number.isFinite(row.inputPerMillion) && row.inputPerMillion >= 0);
    assert.ok(Number.isFinite(row.outputPerMillion) && row.outputPerMillion >= 0);
  }
  assert.equal(providerCurrency('openai'), 'USD');
});

test('lookupPrice handles known, unknown, free, Ollama and custom models', () => {
  const known = lookupPrice('openai', 'gpt-6-luna');
  assert.equal(known.known, true);
  assert.equal(known.currency, 'USD');
  assert.ok(known.inputPerMillion > 0);
  assert.ok(known.outputPerMillion > 0);
  assert.equal(known.isFree, false);

  assert.equal(lookupPrice('openai', '  gpt-6-luna  ').known, true);
  assert.equal(lookupPrice('openai', 'not-a-real-model').known, false);
  assert.equal(lookupPrice('anthropic', 'claude-haiku-5-5').known, true);
  assert.equal(lookupPrice('gemini', 'gemini-3.5-flash-lite').known, true);
  assert.equal(lookupPrice('groq', 'openai/gpt-oss-120b').known, true);

  const freeRouter = lookupPrice('openrouter', 'openrouter/free');
  assert.equal(freeRouter.known, true);
  assert.equal(freeRouter.isFree, true);
  assert.equal(freeRouter.inputPerMillion, 0);
  assert.equal(freeRouter.outputPerMillion, 0);

  const freeModel = lookupPrice('openrouter', 'some/model:free');
  assert.equal(freeModel.known, true);
  assert.equal(freeModel.isFree, true);

  const paidUnknown = lookupPrice('openrouter', 'some/paid-model');
  assert.equal(paidUnknown.known, false);

  const ollama = lookupPrice('ollama', 'gemma4');
  assert.equal(ollama.known, true);
  assert.equal(ollama.local, true);
  assert.equal(ollama.isFree, true);
  assert.equal(ollama.inputPerMillion, 0);

  const custom = lookupPrice('custom', 'my-model');
  assert.equal(custom.known, false);
  assert.equal(custom.local, false);
});

test('token estimates are deterministic and include a rough image allowance', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens('a'.repeat(400)), 100);

  const plain: ChatMessage[] = [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi there' },
  ];
  const plainTokens = estimateMessagesTokens(plain);
  assert.equal(plainTokens, estimateTokens('Hello') + 4 + estimateTokens('Hi there') + 4);

  const withImage: ChatMessage[] = [
    { role: 'user', content: 'Look', images: [{ name: 'a.png', mimeType: 'image/png', dataBase64: 'AAAA' }] },
  ];
  assert.equal(estimateMessagesTokens(withImage), estimateTokens('Look') + 4 + 800);
});

test('estimateCost and estimateRequest use prices, report unknown pricing, and keep free models free', () => {
  const messages: ChatMessage[] = [{ role: 'user', content: 'a'.repeat(400) }];
  const estimate = estimateRequest('openai', 'gpt-6-luna', messages, 200);
  assert.equal(estimate.known, true);
  assert.equal(estimate.inputTokens, 104);
  assert.equal(estimate.outputTokens, 200);
  const price = lookupPrice('openai', 'gpt-6-luna');
  const expected = (104 * price.inputPerMillion + 200 * price.outputPerMillion) / 1_000_000;
  assert.ok(Math.abs((estimate.amount ?? 0) - expected) < 1e-12);

  const defaultOutput = estimateRequest('openai', 'gpt-6-luna', messages);
  assert.equal(defaultOutput.outputTokens, 800);

  const unknown = estimateCost('custom', 'my-model', 1000, 500);
  assert.equal(unknown.known, false);
  assert.equal(unknown.amount, undefined);
  assert.equal(unknown.currency, 'USD');

  const free = estimateCost('openrouter', 'anything:free', 1000, 500);
  assert.equal(free.known, true);
  assert.equal(free.amount, 0);
  assert.equal(free.free, true);

  const local = estimateCost('ollama', 'gemma4', 1000, 500);
  assert.equal(local.known, true);
  assert.equal(local.amount, 0);
  assert.equal(local.local, true);
  assert.equal(local.currency, 'USD');
});

test('formatAmount prints plain numbers with a currency code', () => {
  assert.equal(formatAmount(0, 'USD'), '0.0000 USD');
  assert.equal(formatAmount(0.0012, 'USD'), '0.001200 USD');
  assert.equal(formatAmount(0.0525, 'GBP'), '0.0525 GBP');
  assert.equal(formatAmount(1.5, 'USD'), '1.5000 USD');
  assert.equal(formatAmount(0.00001, 'USD'), '<0.0001 USD');
});

test('parseCapAmount accepts only plain positive amounts', () => {
  assert.equal(parseCapAmount('0.50'), 0.5);
  assert.equal(parseCapAmount('5'), 5);
  assert.equal(parseCapAmount('.5'), 0.5);
  assert.equal(parseCapAmount('  12.75  '), 12.75);
  assert.equal(parseCapAmount('1000000'), 1_000_000);

  for (const bad of ['', '0', '-1', '1e3', '$0.50', '0,50', 'abc', 'Infinity', 'NaN', '1000000.01', '0.50 USD']) {
    assert.equal(parseCapAmount(bad), null, `expected null for ${JSON.stringify(bad)}`);
  }
});

test('checkRequestAgainstCap allows requests under or equal to the cap and flags ones over it', () => {
  const estimate = estimateCost('openai', 'gpt-6-luna', 1_000_000, 1_000_000);
  const amount = estimate.amount ?? 0;
  assert.ok(amount > 0);

  const noCap = checkRequestAgainstCap({ spent: 100, estimate });
  assert.equal(noCap.checked, false);
  assert.equal(noCap.ok, true);

  const under = checkRequestAgainstCap({ cap: amount + 1, spent: 0, estimate });
  assert.equal(under.checked, true);
  assert.equal(under.ok, true);
  assert.equal(under.overBy, undefined);

  const equal = checkRequestAgainstCap({ cap: amount, spent: 0, estimate });
  assert.equal(equal.ok, true);

  const over = checkRequestAgainstCap({ cap: amount + 0.25, spent: 0.5, estimate });
  assert.equal(over.checked, true);
  assert.equal(over.ok, false);
  assert.ok((over.overBy ?? 0) > 0.24 && (over.overBy ?? 0) < 0.26);
  assert.ok((over.projected ?? 0) > (over.cap ?? 0));
  assert.equal(over.currency, 'USD');

  const unknownEstimate = estimateCost('custom', 'my-model', 100, 100);
  const unknown = checkRequestAgainstCap({ cap: 0.01, spent: 0, estimate: unknownEstimate });
  assert.equal(unknown.checked, false);
  assert.equal(unknown.ok, true);
});

test('SessionCostTracker totals tokens and costs per currency, then resets', () => {
  const tracker = new SessionCostTracker();
  assert.deepEqual(tracker.getTotals(), {
    requests: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costByCurrency: {},
    unknownCostRequests: 0,
    freeRequests: 0,
    anyEstimatedUsage: false,
  });
  assert.equal(tracker.spentIn('USD'), 0);

  const usd = estimateCost('openai', 'gpt-6-luna', 1_000, 500);
  tracker.record({ promptTokens: 1_000, completionTokens: 500, estimated: true }, usd);

  const gbp: CostEstimate = {
    known: true,
    amount: 0.25,
    currency: 'GBP',
    inputTokens: 10,
    outputTokens: 5,
    free: false,
    local: false,
  };
  tracker.record({ promptTokens: 10, completionTokens: 5, estimated: false }, gbp);

  tracker.record({ promptTokens: 20, completionTokens: 10, estimated: false }, estimateCost('custom', 'm', 20, 10));
  tracker.record({ promptTokens: 30, completionTokens: 15, estimated: false }, estimateCost('openrouter', 'x:free', 30, 15));

  const totals = tracker.getTotals();
  assert.equal(totals.requests, 4);
  assert.equal(totals.promptTokens, 1_060);
  assert.equal(totals.completionTokens, 530);
  assert.equal(totals.totalTokens, 1_590);
  assert.equal(totals.anyEstimatedUsage, true);
  assert.equal(totals.unknownCostRequests, 1);
  assert.equal(totals.freeRequests, 1);
  assert.ok(Math.abs((totals.costByCurrency.USD ?? 0) - (usd.amount ?? 0)) < 1e-12);
  assert.equal(totals.costByCurrency.GBP, 0.25);
  assert.ok(Math.abs(tracker.spentIn('USD') - (usd.amount ?? 0)) < 1e-12);
  assert.equal(tracker.spentIn('GBP'), 0.25);

  // Returned totals are copies; mutating them does not change the tracker.
  totals.promptTokens = 99;
  assert.equal(tracker.getTotals().promptTokens, 1_060);

  tracker.reset();
  assert.equal(tracker.getTotals().requests, 0);
  assert.equal(tracker.spentIn('USD'), 0);
  assert.equal(tracker.spentIn('GBP'), 0);
});

test('SessionCostTracker keeps per-provider spend for caps while currency totals cover the session', () => {
  const tracker = new SessionCostTracker();
  const openai = estimateCost('openai', 'gpt-6-luna', 1_000_000, 1_000_000);
  const anthropic = estimateCost('anthropic', 'claude-sonnet-5-5', 200_000, 100_000);

  tracker.record({ promptTokens: 1_000_000, completionTokens: 1_000_000, estimated: false }, openai, 'openai');
  tracker.record({ promptTokens: 200_000, completionTokens: 100_000, estimated: false }, anthropic, 'anthropic');
  tracker.record(
    { promptTokens: 10_000, completionTokens: 5_000, estimated: false },
    estimateCost('openai', 'gpt-6-luna', 10_000, 5_000),
    'openai',
  );

  const openaiAmount = (openai.amount ?? 0) + (10_000 * 0.1 + 5_000 * 0.5) / 1_000_000;
  assert.ok(Math.abs(tracker.spentFor('openai', 'USD') - openaiAmount) < 1e-12);
  assert.ok(Math.abs(tracker.spentFor('anthropic', 'USD') - (anthropic.amount ?? 0)) < 1e-12);
  assert.equal(tracker.spentFor('gemini', 'USD'), 0);
  assert.ok(Math.abs(tracker.spentIn('USD') - (openaiAmount + (anthropic.amount ?? 0))) < 1e-12);

  // A cap check on one provider uses only that provider's spend.
  const nextOpenai = estimateCost('openai', 'gpt-6-luna', 1_000, 500);
  const cap = openaiAmount + 0.000001;
  const openaiCheck = checkRequestAgainstCap({ cap, spent: tracker.spentFor('openai', 'USD'), estimate: nextOpenai });
  assert.equal(openaiCheck.checked, true);
  assert.equal(openaiCheck.ok, false);
  const anthropicCheck = checkRequestAgainstCap({
    cap: 5,
    spent: tracker.spentFor('anthropic', 'USD'),
    estimate: nextOpenai,
  });
  assert.equal(anthropicCheck.ok, true);

  tracker.reset();
  assert.equal(tracker.spentFor('openai', 'USD'), 0);
  assert.equal(tracker.spentFor('anthropic', 'USD'), 0);
  assert.equal(tracker.spentIn('USD'), 0);
});
