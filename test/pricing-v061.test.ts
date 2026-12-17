import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateCost } from '../src/cost/cost.js';
import { PRICING_TABLE, lookupPrice } from '../src/cost/pricing.js';
import type { ProviderId } from '../src/providers/types.js';

const NEW_PROVIDERS: readonly ProviderId[] = [
  'perplexity',
  'cohere',
  'qwen',
  'fireworks',
  'deepinfra',
  'novita',
  'hyperbolic',
  'sambanova',
  'nvidia',
  'zai',
  'moonshot',
  'minimax',
  'siliconflow',
];

test('pricing table has valid rows for every new v0.6.1 provider', () => {
  for (const provider of NEW_PROVIDERS) {
    const rows = PRICING_TABLE.filter((row) => row.provider === provider);
    assert.ok(rows.length >= 1, `${provider} needs at least one price row`);
    for (const row of rows) {
      assert.ok(row.currency === 'USD' || row.currency === 'GBP', `${provider}/${row.model}`);
      assert.ok(Number.isFinite(row.inputPerMillion) && row.inputPerMillion >= 0, `${provider}/${row.model}`);
      assert.ok(Number.isFinite(row.outputPerMillion) && row.outputPerMillion >= 0, `${provider}/${row.model}`);
      assert.ok(row.model.length > 0, provider);
    }
  }
});

test('lookupPrice returns documented prices for new cloud models', () => {
  const known: Array<[ProviderId, string, number, number]> = [
    ['perplexity', 'perplexity/sonar', 0.25, 2.5],
    ['cohere', 'command-a-03-2025', 2.5, 10],
    ['qwen', 'qwen4-max', 1.5, 4.5],
    ['fireworks', 'accounts/fireworks/models/glm-5p3-flash', 0.15, 0.5],
    ['deepinfra', 'deepseek-ai/DeepSeek-V4-Flash-0731', 0.06, 0.18],
    ['novita', 'deepseek/deepseek-v4.1-flash', 0.3, 1.2],
    ['hyperbolic', 'glm-5.3-flash', 0.15, 0.5],
    ['sambanova', 'MiniMax-M3.1-Flash', 0.3, 1.2],
    ['zai', 'glm-5.4', 1.4, 4.4],
    ['moonshot', 'kimi-k3.1-pro', 2, 10],
    ['minimax', 'MiniMax-M4', 0.8, 3.1],
    ['siliconflow', 'deepseek-ai/DeepSeek-V4-Flash', 0.13, 0.28],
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
});

test('NVIDIA hosted prototyping rows are clearly marked free with a production note', () => {
  for (const model of ['nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/nemotron-3.5-lightning-30b-a3b']) {
    const price = lookupPrice('nvidia', model);
    assert.equal(price.known, true, model);
    assert.equal(price.inputPerMillion, 0, model);
    assert.equal(price.outputPerMillion, 0, model);
    assert.equal(price.isFree, true, model);
    assert.equal(price.local, false, model);
    assert.match(price.note ?? '', /Free hosted prototyping/i, model);
    assert.match(price.note ?? '', /NVIDIA AI Enterprise/i, model);
  }
});

test('Cohere default model has no published price and reports unknown instead of guessing', () => {
  const price = lookupPrice('cohere', 'command-a-plus-05-2026');
  assert.equal(price.known, false);
  assert.equal(price.inputPerMillion, 0);
  assert.equal(price.outputPerMillion, 0);
  assert.equal(price.isFree, false);
  assert.match(price.note ?? '', /No price/i);

  const cost = estimateCost('cohere', 'command-a-plus-05-2026', 1_000_000, 1_000_000);
  assert.equal(cost.known, false);
  assert.equal(cost.amount, undefined);
  assert.equal(cost.currency, 'USD');
});

test('unknown models for new providers report unknown pricing instead of guessing', () => {
  for (const provider of NEW_PROVIDERS) {
    const unknown = lookupPrice(provider, 'not-a-listed-model');
    assert.equal(unknown.known, false, provider);
    assert.equal(unknown.inputPerMillion, 0, provider);
    assert.equal(unknown.outputPerMillion, 0, provider);
    assert.equal(unknown.isFree, false, provider);
    assert.match(unknown.note ?? '', /No price/i, provider);
  }
});

test('estimateCost uses new provider prices and never guesses unknown ones', () => {
  const perplexity = estimateCost('perplexity', 'perplexity/sonar', 1_000_000, 1_000_000);
  assert.equal(perplexity.known, true);
  assert.equal(perplexity.amount, 2.75);
  assert.equal(perplexity.currency, 'USD');
  assert.equal(perplexity.free, false);

  const qwen = estimateCost('qwen', 'qwen4-max', 1_000_000, 1_000_000);
  assert.equal(qwen.known, true);
  assert.equal(qwen.amount, 6);

  const nvidia = estimateCost('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b', 1_000_000, 1_000_000);
  assert.equal(nvidia.known, true);
  assert.equal(nvidia.amount, 0);
  assert.equal(nvidia.free, true);

  const unknown = estimateCost('siliconflow', 'not-a-listed-model', 1000, 500);
  assert.equal(unknown.known, false);
  assert.equal(unknown.amount, undefined);
  assert.equal(unknown.currency, 'USD');
});
