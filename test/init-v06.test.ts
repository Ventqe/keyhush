import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { runInit } from '../src/commands/init.js';
import { loadConfig } from '../src/config/config.js';
import { FileKeyStore, KeyStore, type KeychainBackend } from '../src/config/key-store.js';
import { ProviderError } from '../src/errors.js';
import { PROVIDER_IDS, PROVIDERS } from '../src/providers/catalog.js';
import type { ModelInfo, ModelListRequest, Provider, ProviderId, Providers } from '../src/providers/types.js';
import type { Choice, Prompter } from '../src/ui/prompt.js';
import { plainStyle } from '../src/ui/style.js';
import { fakeDeepSeekKey, fakeGroqKey, makeSafePaths } from './helpers.js';

class FakeKeychain implements KeychainBackend {
  readonly values = new Map<ProviderId, string>();
  async get(account: ProviderId): Promise<string | null> {
    return this.values.get(account) ?? null;
  }
  async set(account: ProviderId, value: string): Promise<void> {
    this.values.set(account, value);
  }
  async delete(account: ProviderId): Promise<boolean> {
    return this.values.delete(account);
  }
}

class ScriptedPrompter implements Prompter {
  readonly said: string[] = [];
  private readonly chooseValues: unknown[];
  private readonly secretValues: string[];

  constructor(options: { choose?: unknown[]; secrets?: string[] } = {}) {
    this.chooseValues = [...(options.choose ?? [])];
    this.secretValues = [...(options.secrets ?? [])];
  }

  say(text = ''): void {
    this.said.push(text);
  }

  async ask(_question: string, options: { defaultValue?: string } = {}): Promise<string | null> {
    return options.defaultValue ?? '';
  }

  async askSecret(): Promise<string | null> {
    return this.secretValues.shift() ?? null;
  }

  async choose<T>(_question: string, choices: readonly Choice<T>[], defaultIndex = 0): Promise<T | null> {
    if (this.chooseValues.length > 0) return this.chooseValues.shift() as T;
    return choices[defaultIndex]?.value ?? null;
  }
}

function mockProviders(options: { models?: Partial<Record<ProviderId, ModelInfo[]>>; errors?: Partial<Record<ProviderId, Error>> } = {}) {
  const calls: ProviderId[] = [];
  const entry = (id: ProviderId): Provider => ({
    id,
    async chat() {
      throw new Error('chat is not used in init tests');
    },
    async listModels(_request?: ModelListRequest): Promise<ModelInfo[]> {
      calls.push(id);
      const error = options.errors?.[id];
      if (error) throw error;
      return options.models?.[id] ?? [];
    },
  });
  const providers = Object.fromEntries(PROVIDER_IDS.map((id) => [id, entry(id)])) as unknown as Providers;
  return { providers, calls };
}

async function setup(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const { baseDir, paths } = await makeSafePaths(t);
  const keychain = new FakeKeychain();
  const keys = new KeyStore({ keychain, fileStore: new FileKeyStore(paths), env });
  const readConfig = async () => readConfigFile(paths);
  return { baseDir, paths, keychain, keys, readConfig };
}

async function readConfigFile(paths: Awaited<ReturnType<typeof makeSafePaths>>['paths']) {
  return loadConfig(paths);
}

test('init shows saved keys masked from env and keychain before provider setup', async (t) => {
  const envGroq = fakeGroqKey();
  const deepseekKey = fakeDeepSeekKey();
  const { paths, keychain, keys } = await setup(t, { GROQ_API_KEY: envGroq });
  keychain.values.set('openai', ['sk', 'proj', 'InitScanOpenAiKey1234567890', 'wxyz'].join('-'));

  const { providers } = mockProviders({
    models: { deepseek: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] },
  });
  const prompter = new ScriptedPrompter({ choose: ['deepseek'], secrets: [deepseekKey] });

  const ok = await runInit(
    { existing: null, paths, keys, providers, style: plainStyle, env: { GROQ_API_KEY: envGroq } },
    prompter,
  );
  assert.equal(ok, true);

  const output = prompter.said.join('\n');
  assert.match(output, /Saved API keys/);
  assert.match(output, /Groq/);
  assert.match(output, /gsk_\.\.\.[a-z0-9]{4}/i);
  assert.match(output, /environment variable GROQ_API_KEY/);
  assert.match(output, /OpenAI/);
  assert.match(output, /sk-\.\.\.wxyz/);
  assert.match(output, /OS keychain/);
  assert.match(output, /DeepSeek/);
  assert.match(output, /Setup complete\./);
  assert.ok(!output.includes(envGroq), 'raw env key must not be printed');
  assert.ok(!output.includes(deepseekKey), 'raw pasted key must not be printed');
  assert.ok(!output.includes(keychain.values.get('openai') ?? '__none__'), 'raw keychain key must not be printed');

  const config = await loadConfig(paths);
  assert.equal(config?.provider, 'deepseek');
  assert.equal(config?.models.deepseek, 'deepseek-flash');
  assert.equal(config?.keyScanShown, true);
  assert.equal(keychain.values.get('deepseek'), deepseekKey);
});

test('init skips the saved-key scan with the flag or KEYHUSH_SKIP_KEY_SCAN=1', async (t) => {
  const envGroq = fakeGroqKey();
  const deepseekKey = fakeDeepSeekKey();

  const flagged = await setup(t, { GROQ_API_KEY: envGroq });
  const first = mockProviders({ models: { deepseek: [{ id: 'deepseek-flash' }] } });
  const firstPrompter = new ScriptedPrompter({ choose: ['deepseek'], secrets: [deepseekKey] });
  const okFirst = await runInit(
    {
      existing: null,
      paths: flagged.paths,
      keys: flagged.keys,
      providers: first.providers,
      style: plainStyle,
      env: { GROQ_API_KEY: envGroq },
      skipKeyScan: true,
    },
    firstPrompter,
  );
  assert.equal(okFirst, true);
  const firstOutput = firstPrompter.said.join('\n');
  assert.ok(!firstOutput.includes('Saved API keys'));
  assert.ok(!firstOutput.includes('Checking for saved API keys'));
  assert.equal((await loadConfig(flagged.paths))?.keyScanShown, true);

  const fromEnv = await setup(t, { GROQ_API_KEY: envGroq, KEYHUSH_SKIP_KEY_SCAN: '1' });
  const second = mockProviders({ models: { deepseek: [{ id: 'deepseek-flash' }] } });
  const secondPrompter = new ScriptedPrompter({ choose: ['deepseek'], secrets: [deepseekKey] });
  const okSecond = await runInit(
    {
      existing: null,
      paths: fromEnv.paths,
      keys: fromEnv.keys,
      providers: second.providers,
      style: plainStyle,
      env: { GROQ_API_KEY: envGroq, KEYHUSH_SKIP_KEY_SCAN: '1' },
    },
    secondPrompter,
  );
  assert.equal(okSecond, true);
  assert.ok(!secondPrompter.said.join('\n').includes('Saved API keys'));
});

test('init sets up LM Studio with no key by picking a model from the local server', async (t) => {
  const { paths, keychain, keys } = await setup(t);
  const { providers, calls } = mockProviders({
    models: { lmstudio: [{ id: 'qwen2.5-7b-instruct' }, { id: 'llama-3.2-3b-instruct' }] },
  });
  const prompter = new ScriptedPrompter({ choose: ['lmstudio'] });

  const ok = await runInit({ existing: null, paths, keys, providers, style: plainStyle }, prompter);
  assert.equal(ok, true);
  assert.deepEqual(calls, ['lmstudio']);
  const output = prompter.said.join('\n');
  assert.match(output, /LM Studio \(local\)/);
  assert.match(output, /no key needed/);

  const config = await loadConfig(paths);
  assert.equal(config?.provider, 'lmstudio');
  assert.equal(config?.models.lmstudio, 'qwen2.5-7b-instruct');
  assert.equal(config?.keyScanShown, true);
  assert.equal(keychain.values.size, 0);
});

test('init gives a plain hint when LM Studio is not running or llama.cpp lists no model', async (t) => {
  const lm = await setup(t);
  const notRunning = new ProviderError('LM Studio is not running at http://localhost:1234/v1.', {
    kind: 'not_running',
    hint: 'Start the LM Studio server: open LM Studio, go to the Developer tab, and start the server at http://localhost:1234/v1.',
    provider: 'LM Studio',
  });
  const lmMock = mockProviders({ errors: { lmstudio: notRunning } });
  const lmPrompter = new ScriptedPrompter({ choose: ['lmstudio'] });
  const okLm = await runInit(
    { existing: null, paths: lm.paths, keys: lm.keys, providers: lmMock.providers, style: plainStyle, skipKeyScan: true },
    lmPrompter,
  );
  assert.equal(okLm, false);
  const lmOutput = lmPrompter.said.join('\n');
  assert.match(lmOutput, /LM Studio is not running at http:\/\/localhost:1234\/v1\./);
  assert.match(lmOutput, /Developer tab/);
  assert.equal(await loadConfig(lm.paths), null);

  const llama = await setup(t);
  const llamaMock = mockProviders({ models: { llamacpp: [] } });
  const llamaPrompter = new ScriptedPrompter({ choose: ['llamacpp'] });
  const okLlama = await runInit(
    { existing: null, paths: llama.paths, keys: llama.keys, providers: llamaMock.providers, style: plainStyle, skipKeyScan: true },
    llamaPrompter,
  );
  assert.equal(okLlama, false);
  assert.match(llamaPrompter.said.join('\n'), /did not list a model/);
  assert.equal(await loadConfig(llama.paths), null);
});

test('every cloud provider with a listing flow chooses a default model in init', async (t) => {
  for (const id of ['mistral', 'xai', 'together', 'cerebras'] as const) {
    const { paths, keys } = await setup(t);
    const defaultModel = PROVIDERS[id].defaultModel ?? '';
    assert.ok(defaultModel, `${id} should have a default model`);
    const raw = `test-key-${id}-1234567890`;
    const { providers, calls } = mockProviders({ models: { [id]: [{ id: 'other-model' }, { id: defaultModel }] } });
    const prompter = new ScriptedPrompter({ choose: [id], secrets: [raw] });
    const ok = await runInit(
      { existing: null, paths, keys, providers, style: plainStyle, skipKeyScan: true },
      prompter,
    );
    assert.equal(ok, true, `${id} init should succeed`);
    assert.deepEqual(calls, [id]);
    const config = await loadConfig(paths);
    assert.equal(config?.provider, id);
    assert.equal(config?.models[id], defaultModel);
    assert.match(prompter.said.join('\n'), new RegExp(`Found 2 models at ${PROVIDERS[id].label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.ok(!prompter.said.join('\n').includes(raw));
  }
});
