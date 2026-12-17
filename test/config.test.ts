import assert from 'node:assert/strict';
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  canSelectProvider,
  createDefaultConfig,
  getActiveModel,
  getCostCap,
  loadConfig,
  saveConfig,
  validateConfig,
  withCostCap,
  withModel,
  withProvider,
} from '../src/config/config.js';
import { ConfigError, ConfigSecurityError } from '../src/errors.js';
import { VERSION } from '../src/version.js';
import { fakeOpenAIKey, makeSafePaths } from './helpers.js';

test('loadConfig returns null when there is no config yet', async (t) => {
  const { paths } = await makeSafePaths(t);
  assert.equal(await loadConfig(paths), null);
});

test('saveConfig writes valid JSON with owner-only permissions and never stores keys', async (t) => {
  const { paths } = await makeSafePaths(t);
  const config = withProvider(createDefaultConfig(), 'groq');
  await saveConfig(paths, config);

  const loaded = await loadConfig(paths);
  assert.deepEqual(loaded, config);
  assert.equal(loaded?.provider, 'groq');
  assert.equal(loaded?.models.groq, 'openai/gpt-oss-120b');

  const text = await readFile(paths.configFile, 'utf8');
  assert.ok(!/api[_-]?key|secret|token/i.test(text));
  assert.ok(!text.includes(fakeOpenAIKey()));

  if (process.platform !== 'win32') {
    assert.equal((await stat(paths.configFile)).mode & 0o777, 0o600);
    assert.equal((await stat(paths.configDir)).mode & 0o700, 0o700);
  }
});

test('loadConfig rejects invalid JSON without echoing the file contents', async (t) => {
  const { paths } = await makeSafePaths(t);
  await saveConfig(paths, createDefaultConfig());
  const marker = 'DO_NOT_PRINT_THIS_MARKER_12345';
  await writeFile(paths.configFile, `{"provider": "${marker}", broken`, { mode: 0o600 });

  await assert.rejects(
    () => loadConfig(paths),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(!error.message.includes(marker));
      assert.ok(error.message.includes('not valid JSON'));
      return true;
    },
  );
});

test('loadConfig refuses a symlinked config file', async (t) => {
  if (process.platform === 'win32') return;
  const { baseDir, paths } = await makeSafePaths(t);
  const target = path.join(baseDir, 'target.json');
  await writeFile(target, JSON.stringify(createDefaultConfig()));
  await mkdir(paths.configDir, { recursive: true, mode: 0o700 });
  await symlink(target, paths.configFile);

  await assert.rejects(() => loadConfig(paths), ConfigSecurityError);
});

test('validateConfig rejects malformed configs', () => {
  assert.throws(() => validateConfig(null), ConfigError);
  assert.throws(() => validateConfig({ version: 2, provider: 'openai', models: {} }), /Unsupported config version/);
  assert.throws(() => validateConfig({ version: 2, provider: 'openai', models: {} }), /unknown provider/i);
  assert.throws(() => validateConfig({ version: 1, provider: 'openai', models: [] }), /models list/);
  assert.throws(() => validateConfig({ version: 1, provider: 'openai', models: { openai: '' } }), /invalid model/i);
  assert.throws(() => validateConfig({ version: 1, provider: 'openai', models: { mystery: 'x' } }), /unknown provider/i);
  assert.throws(
    () => validateConfig({ version: 1, provider: 'custom', models: { custom: 'm' }, customBaseUrl: 'http://example.com/v1' }),
    /custom base URL/i,
  );
});

test('validateConfig cleans and normalizes a valid config', () => {
  const clean = validateConfig({
    version: 1,
    provider: 'custom',
    models: { custom: '  model-one  ', openai: 'gpt-6-luna' },
    customBaseUrl: 'https://api.example.com/v1///',
  });
  assert.equal(clean.models.custom, 'model-one');
  assert.equal(clean.customBaseUrl, 'https://api.example.com/v1');
});

test('withProvider switches providers, keeps history and does not mutate the input', () => {
  const initial = createDefaultConfig();
  const snapshot = JSON.stringify(initial);

  const onGroq = withProvider(initial, 'groq', 'openai/gpt-oss-20b');
  assert.equal(onGroq.provider, 'groq');
  assert.equal(onGroq.models.groq, 'openai/gpt-oss-20b');
  assert.equal(onGroq.models.openai, 'gpt-6-luna');
  assert.equal(JSON.stringify(initial), snapshot);

  const changed = withModel(onGroq, '  qwen/qwen3.8-27b  ');
  assert.equal(changed.models.groq, 'qwen/qwen3.8-27b');

  const back = withProvider(changed, 'openai');
  assert.equal(back.provider, 'openai');
  assert.equal(getActiveModel(back), 'gpt-6-luna');
  assert.equal(back.models.groq, 'qwen/qwen3.8-27b');

  const groqAgain = withProvider(back, 'groq');
  assert.equal(getActiveModel(groqAgain), 'qwen/qwen3.8-27b');
});

test('withProvider fills in a provider default model when none was saved', () => {
  const bare = createDefaultConfig();
  delete bare.models.anthropic;
  const next = withProvider(bare, 'anthropic');
  assert.equal(next.models.anthropic, 'claude-haiku-5-5');
});

test('withModel rejects empty and multi-line model ids', () => {
  const config = createDefaultConfig();
  assert.throws(() => withModel(config, '   '), ConfigError);
  assert.throws(() => withModel(config, 'model\nother'), ConfigError);
});

test('getActiveModel and canSelectProvider enforce custom and Ollama setup', () => {
  const config = createDefaultConfig();
  const custom = withProvider(config, 'custom');
  assert.equal(getActiveModel(custom), null);
  assert.equal(canSelectProvider(custom, 'custom').ok, false);

  const customWithModel = withModel(custom, 'my-model');
  assert.equal(canSelectProvider(customWithModel, 'custom').ok, false);

  customWithModel.customBaseUrl = 'https://api.example.com/v1';
  assert.equal(canSelectProvider(customWithModel, 'custom').ok, true);
  assert.equal(getActiveModel(customWithModel), 'my-model');

  const bare = createDefaultConfig();
  delete bare.models.ollama;
  assert.equal(canSelectProvider(bare, 'ollama').ok, false);
  assert.equal(canSelectProvider(config, 'openai').ok, true);
});

test('validateConfig and withCostCap accept, clean and remove per-provider spend caps', () => {
  const clean = validateConfig({
    version: 1,
    provider: 'openai',
    models: { openai: 'gpt-6-luna' },
    costCaps: { openai: 0.5, groq: 5, openrouter: 1000000 },
  });
  assert.deepEqual(clean.costCaps, { openai: 0.5, groq: 5, openrouter: 1000000 });
  assert.equal(getCostCap(clean, 'openai'), 0.5);
  assert.equal(getCostCap(clean, 'gemini'), undefined);

  const empty = validateConfig({ version: 1, provider: 'openai', models: {}, costCaps: {} });
  assert.equal(empty.costCaps, undefined);

  for (const bad of [
    null,
    [],
    'nope',
    { openai: '0.5' },
    { mystery: 1 },
    { openai: 0 },
    { openai: -1 },
    { openai: 1000000.01 },
    { openai: Number.POSITIVE_INFINITY },
    { openai: Number.NaN },
  ]) {
    assert.throws(
      () => validateConfig({ version: 1, provider: 'openai', models: {}, costCaps: bad }),
      ConfigError,
      `expected invalid costCaps to fail: ${JSON.stringify(bad)}`,
    );
  }

  const base = createDefaultConfig();
  const snapshot = JSON.stringify(base);
  const withCap = withCostCap(base, 'openai', 0.5);
  assert.equal(withCap.costCaps?.openai, 0.5);
  assert.equal(getCostCap(withCap, 'openai'), 0.5);
  assert.equal(JSON.stringify(base), snapshot);
  assert.equal(base.costCaps, undefined);

  const twoCaps = withCostCap(withCap, 'groq', 2);
  assert.equal(twoCaps.costCaps?.openai, 0.5);
  assert.equal(twoCaps.costCaps?.groq, 2);

  const removed = withCostCap(twoCaps, 'openai', undefined);
  assert.equal(getCostCap(removed, 'openai'), undefined);
  assert.equal(getCostCap(removed, 'groq'), 2);

  const zeroRemoved = withCostCap(twoCaps, 'groq', 0);
  assert.equal(getCostCap(zeroRemoved, 'groq'), undefined);
  const negativeRemoved = withCostCap(twoCaps, 'groq', -3);
  assert.equal(getCostCap(negativeRemoved, 'groq'), undefined);

  const none = withCostCap(withCap, 'openai', 0);
  assert.equal(none.costCaps, undefined);
  assert.throws(() => withCostCap(base, 'openai', 1_000_001), ConfigError);
  assert.throws(() => withCostCap(base, 'openai', Number.NaN), ConfigError);
  assert.throws(() => withCostCap(base, 'openai', Number.POSITIVE_INFINITY), ConfigError);
});

test('package.json version and src/version.ts stay in sync with semver', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
    name: string;
    version: string;
  };
  assert.equal(pkg.name, 'keyhush');
  assert.equal(pkg.version, VERSION);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
});
