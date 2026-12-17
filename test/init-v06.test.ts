import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { runInit } from '../src/commands/init.js';
import { createDefaultConfig, loadConfig } from '../src/config/config.js';
import { FileKeyStore, KeyStore, type KeychainBackend } from '../src/config/key-store.js';
import { ProviderError } from '../src/errors.js';
import { LOCAL_PROVIDER_IDS, POPULAR_PROVIDER_IDS, PROVIDER_IDS, PROVIDERS } from '../src/providers/catalog.js';
import type { ModelInfo, ModelListRequest, Provider, ProviderId, Providers } from '../src/providers/types.js';
import type { Choice, Prompter } from '../src/ui/prompt.js';
import { plainStyle } from '../src/ui/style.js';
import { fakeDeepSeekKey, fakeGroqKey, fakeOpenAIKey, makeSafePaths } from './helpers.js';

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
  readonly events: string[] = [];
  readonly defaultIndexes: number[] = [];
  private readonly chooseValues: unknown[];
  private readonly secretValues: string[];
  private readonly answerValues: string[];

  constructor(options: { choose?: unknown[]; secrets?: string[]; answers?: string[] } = {}) {
    this.chooseValues = [...(options.choose ?? [])];
    this.secretValues = [...(options.secrets ?? [])];
    this.answerValues = [...(options.answers ?? [])];
  }

  say(text = ''): void {
    this.said.push(text);
    this.events.push(`say:${text}`);
  }

  async ask(_question: string, options: { defaultValue?: string } = {}): Promise<string | null> {
    if (this.answerValues.length > 0) return this.answerValues.shift() ?? null;
    return options.defaultValue ?? '';
  }

  async askSecret(question: string): Promise<string | null> {
    this.events.push(`secret:${question}`);
    return this.secretValues.shift() ?? null;
  }

  async choose<T>(question: string, choices: readonly Choice<T>[], defaultIndex = 0): Promise<T | null> {
    this.defaultIndexes.push(defaultIndex);
    this.events.push(`choose:${question}`);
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

test('fresh setup defaults to Groq, or Ollama when it is running; saved setup stays on its provider', async (t) => {
  const groq = await setup(t);
  const groqMock = mockProviders({ models: { groq: [{ id: 'openai/gpt-oss-120b' }] } });
  const groqPrompter = new ScriptedPrompter({ choose: ['groq'], secrets: [fakeGroqKey()] });
  const groqOk = await runInit(
    {
      existing: null,
      paths: groq.paths,
      keys: groq.keys,
      providers: groqMock.providers,
      style: plainStyle,
      skipKeyScan: true,
      checkOllama: async () => ({ running: false }),
    },
    groqPrompter,
  );
  assert.equal(groqOk, true);
  assert.equal(groqPrompter.defaultIndexes[0], PROVIDER_IDS.indexOf('groq'));

  const ollama = await setup(t);
  const ollamaMock = mockProviders({ models: { ollama: [{ id: 'gemma4' }] } });
  const ollamaPrompter = new ScriptedPrompter();
  const ollamaOk = await runInit(
    {
      existing: null,
      paths: ollama.paths,
      keys: ollama.keys,
      providers: ollamaMock.providers,
      style: plainStyle,
      skipKeyScan: true,
      checkOllama: async () => ({ running: true }),
    },
    ollamaPrompter,
  );
  assert.equal(ollamaOk, true);
  // The grouped menu highlights "Local models (no key)", then Ollama inside it.
  assert.equal(ollamaPrompter.defaultIndexes[0], POPULAR_PROVIDER_IDS.length + 1);
  assert.equal(ollamaPrompter.defaultIndexes[1], LOCAL_PROVIDER_IDS.indexOf('ollama'));
  assert.equal((await loadConfig(ollama.paths))?.provider, 'ollama');

  const saved = await setup(t);
  const savedMock = mockProviders({ models: { deepseek: [{ id: 'deepseek-flash' }] } });
  const base = createDefaultConfig();
  const existing = { ...base, provider: 'deepseek' as const, models: { ...base.models, deepseek: 'deepseek-flash' } };
  const savedPrompter = new ScriptedPrompter({ choose: ['deepseek'], secrets: [fakeDeepSeekKey()] });
  const savedOk = await runInit(
    {
      existing,
      paths: saved.paths,
      keys: saved.keys,
      providers: savedMock.providers,
      style: plainStyle,
      skipKeyScan: true,
      checkOllama: async () => ({ running: true }),
    },
    savedPrompter,
  );
  assert.equal(savedOk, true);
  assert.equal(savedPrompter.defaultIndexes[0], PROVIDER_IDS.indexOf('deepseek'));
});

test('init prints the key link before the hidden key prompt and marks unverified keys not checked', async (t) => {
  const groq = await setup(t);
  const groqMock = mockProviders({ models: { groq: [{ id: 'openai/gpt-oss-120b' }] } });
  const groqPrompter = new ScriptedPrompter({ choose: ['groq'], secrets: [fakeGroqKey()] });
  const groqOk = await runInit(
    { existing: null, paths: groq.paths, keys: groq.keys, providers: groqMock.providers, style: plainStyle, skipKeyScan: true },
    groqPrompter,
  );
  assert.equal(groqOk, true);
  const linkIndex = groqPrompter.events.findIndex((event) => event.includes('Get a key here: https://console.groq.com/keys'));
  const secretIndex = groqPrompter.events.findIndex((event) => event.startsWith('secret:'));
  assert.ok(linkIndex >= 0, 'Groq key link should be shown');
  assert.ok(secretIndex > linkIndex, 'key link should appear before the hidden key prompt');
  assert.ok(!groqPrompter.said.join('\n').includes('not checked'), 'a successful model list checks the key');

  const openai = await setup(t);
  const openaiMock = mockProviders();
  const openaiPrompter = new ScriptedPrompter({ choose: ['openai'], secrets: [fakeOpenAIKey()] });
  const openaiOk = await runInit(
    { existing: null, paths: openai.paths, keys: openai.keys, providers: openaiMock.providers, style: plainStyle, skipKeyScan: true },
    openaiPrompter,
  );
  assert.equal(openaiOk, true);
  const openaiOutput = openaiPrompter.said.join('\n');
  assert.match(openaiOutput, /Get a key here: https:\/\/platform\.openai\.com\/api-keys/);
  assert.match(openaiOutput, /not checked/);
  assert.match(openaiOutput, /Setup complete\./);
});

test('init discards a key that the model list rejects and does not save config or say Setup complete', async (t) => {
  const { paths, keychain, keys } = await setup(t);
  const authError = new ProviderError('Groq returned HTTP 401: invalid api key', {
    kind: 'auth',
    status: 401,
    provider: 'Groq',
  });
  const { providers } = mockProviders({ errors: { groq: authError } });
  const prompter = new ScriptedPrompter({ choose: ['groq'], secrets: [fakeGroqKey()] });
  const ok = await runInit(
    { existing: null, paths, keys, providers, style: plainStyle, skipKeyScan: true },
    prompter,
  );
  assert.equal(ok, false);
  assert.equal(await loadConfig(paths), null);
  assert.equal(keychain.values.has('groq'), false);
  assert.equal(await keys.get('groq'), null);
  const output = prompter.said.join('\n');
  assert.ok(!output.includes('Setup complete'));
  assert.match(output, /refused the API key/i);
  assert.match(output, /not saved/i);
});

test('a non-auth listing failure keeps the key, allows manual model entry and labels the key not checked', async (t) => {
  const { paths, keychain, keys } = await setup(t);
  const networkError = new ProviderError('Cannot reach Groq.', {
    kind: 'network',
    hint: 'Check your internet connection and the endpoint, then try again.',
    provider: 'Groq',
  });
  const { providers } = mockProviders({ errors: { groq: networkError } });
  const key = fakeGroqKey();
  const prompter = new ScriptedPrompter({ choose: ['groq'], secrets: [key] });
  const ok = await runInit(
    { existing: null, paths, keys, providers, style: plainStyle, skipKeyScan: true },
    prompter,
  );
  assert.equal(ok, true);
  assert.equal(keychain.values.get('groq'), key);
  const config = await loadConfig(paths);
  assert.equal(config?.provider, 'groq');
  const output = prompter.said.join('\n');
  assert.match(output, /not checked/);
  assert.match(output, /Setup complete\./);
});

test('init model entry strips quotes and rejects whitespace and control characters', async (t) => {
  const { paths, keys } = await setup(t);
  const { providers } = mockProviders({ models: { openai: [] } });
  const prompter = new ScriptedPrompter({
    choose: ['openai'],
    secrets: [fakeOpenAIKey()],
    answers: ['bad model', 'bad\u0007model', '"gpt-6-luna"'],
  });
  const ok = await runInit(
    { existing: null, paths, keys, providers, style: plainStyle, skipKeyScan: true },
    prompter,
  );
  assert.equal(ok, true);
  const config = await loadConfig(paths);
  assert.equal(config?.models.openai, 'gpt-6-luna');
  const output = prompter.said.join('\n');
  assert.ok((output.match(/Model IDs cannot contain spaces, line breaks or control characters/g) ?? []).length >= 2);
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
