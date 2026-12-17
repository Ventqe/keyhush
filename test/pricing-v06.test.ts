import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateCost } from '../src/cost/cost.js';
import { PRICING_TABLE, lookupPrice } from '../src/cost/pricing.js';

test('pricing table rows are valid and include the v0.6.0 providers', () => {
  assert.ok(PRICING_TABLE.length >= 20);
  for (const row of PRICING_TABLE) {
    assert.ok(row.currency === 'USD' || row.currency === 'GBP', `${row.provider}/${row.model}`);
    assert.ok(Number.isFinite(row.inputPerMillion) && row.inputPerMillion >= 0, `${row.provider}/${row.model}`);
    assert.ok(Number.isFinite(row.outputPerMillion) && row.outputPerMillion >= 0, `${row.provider}/${row.model}`);
    assert.ok(row.model.length > 0);
  }
  for (const provider of ['deepseek', 'mistral', 'xai', 'together', 'cerebras'] as const) {
    assert.ok(
      PRICING_TABLE.some((row) => row.provider === provider),
      `${provider} needs at least one price row`,
    );
  }
});

test('lookupPrice returns documented prices for new cloud models and reports unknowns', () => {
  const known: Array<[Parameters<typeof lookupPrice>[0], string, number, number]> = [
    ['deepseek', 'deepseek-flash', 0.3, 1.2],
    ['deepseek', 'deepseek-v4-pro', 1.32, 3.96],
    ['mistral', 'mistral-small-latest', 0.15, 0.6],
    ['mistral', 'mistral-large-latest', 0.7, 2.1],
    ['xai', 'grok-4.7', 2, 6],
    ['xai', 'grok-4.3', 1.25, 2.5],
    ['together', 'MiniMaxAI/MiniMax-M3.1-Flash', 0.15, 0.6],
    ['cerebras', 'qwen-3.8-27b', 0.99, 1.49],
    ['cerebras', 'gpt-oss-120b', 0.35, 0.75],
  ];
  for (const [provider, model, input, output] of known) {
    const price = lookupPrice(provider, model);
    assert.equal(price.known, true, `${provider}/${model}`);
    assert.equal(price.inputPerMillion, input, `${provider}/${model}`);
    assert.equal(price.outputPerMillion, output, `${provider}/${model}`);
    assert.equal(price.currency, 'USD', `${provider}/${model}`);
    assert.equal(price.isFree, false, `${provider}/${model}`);
    assert.equal(price.local, false, `${provider}/${model}`);
  }

  for (const provider of ['deepseek', 'mistral', 'xai', 'together', 'cerebras'] as const) {
    const unknown = lookupPrice(provider, 'not-a-listed-model');
    assert.equal(unknown.known, false, provider);
    assert.equal(unknown.inputPerMillion, 0, provider);
    assert.equal(unknown.outputPerMillion, 0, provider);
    assert.match(unknown.note ?? '', /No price/i, provider);
  }

  // Cerebras lists more models than it has price rows for; unknown stays unknown, never guessed.
  const cerebrasUnknown = lookupPrice('cerebras', 'inkling-2-small');
  assert.equal(cerebrasUnknown.known, false);

  const togetherFree = lookupPrice('together', 'Prism-ML/Ternary-Bonsai-27B');
  assert.equal(togetherFree.known, true);
  assert.equal(togetherFree.isFree, true);
  assert.equal(togetherFree.inputPerMillion, 0);
  assert.equal(togetherFree.outputPerMillion, 0);
});

test('local providers LM Studio and llama.cpp cost zero like Ollama', () => {
  for (const provider of ['ollama', 'lmstudio', 'llamacpp'] as const) {
    const price = lookupPrice(provider, 'any-local-model');
    assert.equal(price.known, true, provider);
    assert.equal(price.local, true, provider);
    assert.equal(price.isFree, true, provider);
    assert.equal(price.inputPerMillion, 0, provider);
    assert.equal(price.outputPerMillion, 0, provider);
    const cost = estimateCost(provider, 'any-local-model', 12_000, 3_000);
    assert.equal(cost.known, true, provider);
    assert.equal(cost.amount, 0, provider);
    assert.equal(cost.local, true, provider);
    assert.equal(cost.free, true, provider);
  }
});

test('estimateCost uses new provider prices and never guesses unknown ones', () => {
  const estimate = estimateCost('deepseek', 'deepseek-flash', 1_000_000, 1_000_000);
  assert.equal(estimate.known, true);
  assert.equal(estimate.amount, 1.5);
  assert.equal(estimate.currency, 'USD');
  assert.equal(estimate.free, false);

  const xai = estimateCost('xai', 'grok-4.7', 2_000_000, 1_000_000);
  assert.equal(xai.known, true);
  assert.equal(xai.amount, 10);

  const togetherFree = estimateCost('together', 'Prism-ML/Ternary-Bonsai-27B', 5_000, 5_000);
  assert.equal(togetherFree.known, true);
  assert.equal(togetherFree.amount, 0);
  assert.equal(togetherFree.free, true);

  const unknown = estimateCost('cerebras', 'inkling-2-small', 1000, 500);
  assert.equal(unknown.known, false);
  assert.equal(unknown.amount, undefined);
  assert.equal(unknown.currency, 'USD');
});
