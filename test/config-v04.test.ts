import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  createDefaultConfig,
  loadConfig,
  saveConfig,
  validateConfig,
  withCompareModels,
  withCostCap,
  withDuoModels,
  withSwarmModels,
  withTheme,
} from '../src/config/config.js';
import { ConfigError } from '../src/errors.js';
import { fakeOpenAIKey, makeSafePaths } from './helpers.js';

function rawConfig(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    provider: 'groq',
    models: { groq: 'openai/gpt-oss-120b' },
    ...extra,
  };
}

const comparePairFixed = ['groq:openai/gpt-oss-120b', 'openrouter:meta-llama/llama-3.3-70b-instruct'];

test('validateConfig accepts and normalizes multi-model settings', () => {
  const clean = validateConfig(
    rawConfig({
      multi: {
        compare: [' groq:openai/gpt-oss-120b ', ' openrouter:meta-llama/llama-3.3-70b-instruct'],
        duo: ['openai:gpt-6-luna', 'anthropic:claude-haiku-5-5'],
        swarm: ['groq:openai/gpt-oss-120b', 'openrouter:openrouter/free', 'ollama:qwen3:8b'],
        swarmMerger: ' ollama:gemma4 ',
      },
    }),
  );

  assert.deepEqual(clean.multi, {
    compare: ['groq:openai/gpt-oss-120b', 'openrouter:meta-llama/llama-3.3-70b-instruct'],
    duo: ['openai:gpt-6-luna', 'anthropic:claude-haiku-5-5'],
    swarm: ['groq:openai/gpt-oss-120b', 'openrouter:openrouter/free', 'ollama:qwen3:8b'],
    swarmMerger: 'ollama:gemma4',
  });

  const partial = validateConfig(rawConfig({ multi: { compare: comparePairFixed } }));
  assert.deepEqual(partial.multi, { compare: comparePairFixed });

  const empty = validateConfig(rawConfig({ multi: {} }));
  assert.equal(empty.multi, undefined);

  const missing = validateConfig(rawConfig());
  assert.equal(missing.multi, undefined);
});

test('validateConfig rejects malformed multi-model settings', () => {
  const badValues: unknown[] = [
    null,
    [],
    'nope',
    42,
    { extra: ['groq:a'] },
    { compare: 'groq:a' },
    { compare: [] },
    { compare: ['groq:a'] },
    { compare: ['groq:a', 'groq:b', 'groq:c'] },
    { duo: ['groq:a'] },
    { duo: ['groq:a', 'groq:b', 'groq:c'] },
    { swarm: ['groq:a', 'groq:b'] },
    { swarm: ['groq:a', 'groq:b', 'groq:c', 7] },
    { swarmMerger: ['groq:a'] },
    { compare: [123, 'groq:b'] },
    { compare: ['groq:', 'groq:b'] },
    { compare: ['groq:   ', 'groq:b'] },
    { compare: ['unknown:model', 'groq:b'] },
    { compare: ['claude:model', 'groq:b'] },
    { compare: ['model-without-provider', 'groq:b'] },
    { compare: ['GROQ:model', 'groq:b'] },
    { compare: ['groq:bad\nmodel', 'groq:b'] },
    { compare: ['groq:bad\u0000model', 'groq:b'] },
    { swarm: ['groq:a', 'openrouter:b', 'ollama:' + 'x'.repeat(301)] },
  ];

  for (const multi of badValues) {
    assert.throws(
      () => validateConfig(rawConfig({ multi })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /multi-model|provider:model/i);
        return true;
      },
      `expected invalid multi to fail: ${JSON.stringify(multi)}`,
    );
  }

  const maxLength = validateConfig(
    rawConfig({ multi: { swarm: ['groq:a', 'openrouter:b', 'ollama:' + 'x'.repeat(300)] } }),
  );
  assert.equal(maxLength.multi?.swarm?.[2]?.length, 'ollama:'.length + 300);
});

test('withCompareModels, withDuoModels and withSwarmModels preserve other fields and do not mutate', () => {
  const base = withCostCap(withTheme(createDefaultConfig(), 'dark'), 'openai', 0.5);
  base.customBaseUrl = 'https://api.example.com/v1';
  base.models.groq = 'qwen/qwen3.8-27b';
  const snapshot = JSON.stringify(base);

  const compared = withCompareModels(base, [' groq:openai/gpt-oss-120b ', 'openrouter:meta-llama/llama-3.3-70b-instruct']);
  assert.deepEqual(compared.multi, { compare: comparePairFixed });
  assert.equal(compared.theme, 'dark');
  assert.equal(compared.costCaps?.openai, 0.5);
  assert.equal(compared.customBaseUrl, 'https://api.example.com/v1');
  assert.equal(compared.models.groq, 'qwen/qwen3.8-27b');
  assert.equal(JSON.stringify(base), snapshot);
  assert.equal(base.multi, undefined);

  const comparedSnapshot = JSON.stringify(compared);
  const duo = withDuoModels(compared, ['openai:gpt-6-luna', 'anthropic:claude-haiku-5-5']);
  assert.deepEqual(duo.multi, {
    compare: comparePairFixed,
    duo: ['openai:gpt-6-luna', 'anthropic:claude-haiku-5-5'],
  });
  assert.equal(JSON.stringify(compared), comparedSnapshot);

  const duoSnapshot = JSON.stringify(duo);
  const swarm = withSwarmModels(
    duo,
    ['groq:openai/gpt-oss-120b', 'openrouter:openrouter/free', 'ollama:qwen3:8b'],
    'openai:gpt-6-luna',
  );
  assert.deepEqual(swarm.multi, {
    compare: comparePairFixed,
    duo: ['openai:gpt-6-luna', 'anthropic:claude-haiku-5-5'],
    swarm: ['groq:openai/gpt-oss-120b', 'openrouter:openrouter/free', 'ollama:qwen3:8b'],
    swarmMerger: 'openai:gpt-6-luna',
  });
  assert.equal(JSON.stringify(duo), duoSnapshot);

  const swarmSnapshot = JSON.stringify(swarm);
  const reset = withSwarmModels(swarm, ['groq:a', 'openrouter:b', 'custom:c']);
  assert.equal(reset.multi?.swarmMerger, undefined);
  assert.deepEqual(reset.multi, {
    compare: comparePairFixed,
    duo: ['openai:gpt-6-luna', 'anthropic:claude-haiku-5-5'],
    swarm: ['groq:a', 'openrouter:b', 'custom:c'],
  });
  assert.equal(JSON.stringify(swarm), swarmSnapshot);
});

test('multi-model helpers reject invalid inputs without changing the config', () => {
  const base = createDefaultConfig();
  const snapshot = JSON.stringify(base);

  assert.throws(() => withCompareModels(base, ['groq:a']), ConfigError);
  assert.throws(() => withCompareModels(base, ['groq:a', 'groq:b', 'groq:c']), ConfigError);
  assert.throws(() => withCompareModels(base, ['groq:a', 'claude:b']), ConfigError);
  assert.throws(() => withCompareModels(base, ['groq:a\nb', 'groq:c']), ConfigError);
  assert.throws(() => withDuoModels(base, ['groq:a']), ConfigError);
  assert.throws(() => withDuoModels(base, ['groq:a', 'groq:b', 'groq:c']), ConfigError);
  assert.throws(() => withSwarmModels(base, ['groq:a', 'groq:b']), ConfigError);
  assert.throws(() => withSwarmModels(base, ['groq:a', 'groq:b', 'groq:c'], 'bad merger'), ConfigError);
  assert.equal(JSON.stringify(base), snapshot);
});

test('saved config round-trips multi-model settings without keys or secrets', async (t) => {
  const { paths } = await makeSafePaths(t);
  const config = withSwarmModels(
    withDuoModels(
      withCompareModels(createDefaultConfig(), ['groq:openai/gpt-oss-120b', 'openrouter:meta-llama/llama-3.3-70b-instruct']),
      ['openai:gpt-6-luna', 'anthropic:claude-haiku-5-5'],
    ),
    ['groq:openai/gpt-oss-120b', 'openrouter:openrouter/free', 'ollama:gemma4'],
    'openai:gpt-6-luna',
  );

  await saveConfig(paths, config);
  const loaded = await loadConfig(paths);
  assert.deepEqual(loaded, config);

  const text = await readFile(paths.configFile, 'utf8');
  assert.ok(!/api[_-]?key|secret|token/i.test(text));
  assert.ok(!text.includes(fakeOpenAIKey()));
  assert.ok(text.includes('"multi"'));
});
