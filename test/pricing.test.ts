import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateCost } from '../src/cost/cost.js';
import { PRICING_CHECKED_DATE, PRICING_TABLE, lookupPrice } from '../src/cost/pricing.js';
import { PROVIDERS } from '../src/providers/catalog.js';
import type { ProviderId } from '../src/providers/types.js';

const OFFICIAL_PRICES_CHECKED_ON = '2026-12-17';

test(`official provider prices checked on ${OFFICIAL_PRICES_CHECKED_ON} match the table`, () => {
  assert.equal(PRICING_CHECKED_DATE, OFFICIAL_PRICES_CHECKED_ON);

  const flat: Array<[ProviderId, string, number, number]> = [
    ['anthropic', 'claude-sonnet-5-5', 2, 10],
    ['anthropic', 'claude-opus-5-5', 4, 20],
    ['gemini', 'gemini-3.5-flash-lite', 0.3, 2.5],
    ['groq', 'openai/gpt-oss-120b', 0.33, 0.71],
    ['groq', 'openai/gpt-oss-20b', 0.17, 0.36],
  ];
  for (const [provider, model, input, output] of flat) {
    const price = lookupPrice(provider, model);
    assert.equal(price.known, true, `${provider}/${model}`);
    assert.equal(price.inputPerMillion, input, `${provider}/${model} input`);
    assert.equal(price.outputPerMillion, output, `${provider}/${model} output`);
    assert.equal(price.currency, 'USD', `${provider}/${model}`);
  }

  // Tiered models use the short-prompt price when no prompt size is given.
  const luna = lookupPrice('openai', 'gpt-6-luna');
  assert.equal(luna.known, true);
  assert.equal(luna.inputPerMillion, 0.1);
  assert.equal(luna.outputPerMillion, 0.5);

  const haiku = lookupPrice('anthropic', 'claude-haiku-5-5');
  assert.equal(haiku.known, true);
  assert.equal(haiku.inputPerMillion, 0.1);
  assert.equal(haiku.outputPerMillion, 0.5);

  // Every paid default model has a current row.
  for (const id of ['openai', 'anthropic', 'gemini', 'groq'] as const) {
    const model = PROVIDERS[id].defaultModel ?? '';
    assert.ok(PRICING_TABLE.some((row) => row.provider === id && row.model === model), `${id} default ${model}`);
  }
});

test('prompt-length tiers apply the long rate only above the threshold to all tokens', () => {
  // OpenAI gpt-6-luna: up to 272K is $0.10/$0.50; above 272K is $0.20/$0.75.
  const lunaAtLimit = lookupPrice('openai', 'gpt-6-luna', 272_000);
  assert.equal(lunaAtLimit.inputPerMillion, 0.1);
  assert.equal(lunaAtLimit.outputPerMillion, 0.5);
  const lunaOver = lookupPrice('openai', 'gpt-6-luna', 272_001);
  assert.equal(lunaOver.inputPerMillion, 0.2);
  assert.equal(lunaOver.outputPerMillion, 0.75);
  assert.match(lunaOver.note ?? '', /272K|272000|long prompt/i);

  const lunaCost = estimateCost('openai', 'gpt-6-luna', 272_001, 1_000);
  assert.equal(lunaCost.known, true);
  const expectedLuna = (272_001 * 0.2 + 1_000 * 0.75) / 1_000_000;
  assert.ok(Math.abs((lunaCost.amount ?? 0) - expectedLuna) < 1e-12);

  // Anthropic claude-haiku-5-5: up to 100K is $0.10/$0.50; above is $0.50/$2.50.
  const haikuAtLimit = lookupPrice('anthropic', 'claude-haiku-5-5', 100_000);
  assert.equal(haikuAtLimit.inputPerMillion, 0.1);
  assert.equal(haikuAtLimit.outputPerMillion, 0.5);
  const haikuOver = lookupPrice('anthropic', 'claude-haiku-5-5', 100_001);
  assert.equal(haikuOver.inputPerMillion, 0.5);
  assert.equal(haikuOver.outputPerMillion, 2.5);
  assert.match(haikuOver.note ?? '', /100K|100000|long prompt/i);

  const haikuCost = estimateCost('anthropic', 'claude-haiku-5-5', 100_001, 1_000);
  const expectedHaiku = (100_001 * 0.5 + 1_000 * 2.5) / 1_000_000;
  assert.ok(Math.abs((haikuCost.amount ?? 0) - expectedHaiku) < 1e-12);

  // Short prompts still use the base rate.
  const lunaShort = estimateCost('openai', 'gpt-6-luna', 1_000, 500);
  assert.ok(Math.abs((lunaShort.amount ?? 0) - (1_000 * 0.1 + 500 * 0.5) / 1_000_000) < 1e-12);
});

test('removed or non-existent model rows are not priced', () => {
  for (const [provider, model] of [
    ['openai', 'gpt-6'],
    ['openai', 'gpt-6-mini'],
    ['gemini', 'gemini-3.5-pro'],
    ['gemini', 'gemini-3.5-flash'],
  ] as const) {
    assert.equal(
      PRICING_TABLE.some((row) => row.provider === provider && row.model === model),
      false,
      `${provider}/${model} row should be removed`,
    );
    const price = lookupPrice(provider, model);
    assert.equal(price.known, false, `${provider}/${model} must be unknown`);
  }
});
