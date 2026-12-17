import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { runInit } from '../src/commands/init.js';
import { loadConfig } from '../src/config/config.js';
import { FileKeyStore, KeyStore, type KeychainBackend } from '../src/config/key-store.js';
import { PROVIDER_IDS, PROVIDERS } from '../src/providers/catalog.js';
import type { ModelInfo, ModelListRequest, Provider, ProviderId, Providers } from '../src/providers/types.js';
import { getCompletion } from '../src/ui/completion.js';
import type { Choice, Prompter } from '../src/ui/prompt.js';
import { plainStyle } from '../src/ui/style.js';
import { makeSafePaths } from './helpers.js';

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

interface RecordedChoice {
  question: string;
  labels: string[];
  hints: string[];
  count: number;
}

class ScriptedPrompter implements Prompter {
  readonly said: string[] = [];
  readonly recordedChoices: RecordedChoice[] = [];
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

  async choose<T>(question: string, choices: readonly Choice<T>[], defaultIndex = 0): Promise<T | null> {
    this.recordedChoices.push({
      question,
      labels: choices.map((choice) => choice.label),
      hints: choices.map((choice) => choice.hint ?? ''),
      count: choices.length,
    });
    if (this.chooseValues.length > 0) return this.chooseValues.shift() as T;
    return choices[defaultIndex]?.value ?? null;
  }
}

function mockProviders(options: { models?: Partial<Record<ProviderId, ModelInfo[]>> } = {}) {
  const calls: ProviderId[] = [];
  const entry = (id: ProviderId): Provider => ({
    id,
    async chat() {
      throw new Error('chat is not used in init tests');
    },
    async listModels(_request?: ModelListRequest): Promise<ModelInfo[]> {
      calls.push(id);
      return options.models?.[id] ?? [];
    },
  });
  const providers = Object.fromEntries(PROVIDER_IDS.map((id) => [id, entry(id)])) as unknown as Providers;
  return { providers, calls };
}

async function setup(t: TestContext) {
  const { paths } = await makeSafePaths(t);
  const keychain = new FakeKeychain();
  const keys = new KeyStore({ keychain, fileStore: new FileKeyStore(paths), env: {} });
  return { paths, keychain, keys };
}

const NEW_CLOUD_IDS: readonly ProviderId[] = [
  'qwen',
  'perplexity',
  'cohere',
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

test('init main provider menu stays short and puts popular providers first', async (t) => {
  const { paths, keys } = await setup(t);
  const { providers } = mockProviders();
  const prompter = new ScriptedPrompter({ choose: [null] });

  const ok = await runInit({ existing: null, paths, keys, providers, style: plainStyle, skipKeyScan: true }, prompter);
  assert.equal(ok, false);

  const menu = prompter.recordedChoices[0];
  assert.ok(menu);
  assert.equal(menu.question, 'Choose a provider:');
  assert.ok(menu.count <= 12, `main menu should be short, got ${menu.count} choices`);
  assert.equal(menu.labels[0], 'OpenAI');
  assert.ok(menu.labels.includes('Alibaba Qwen (DashScope)'));
  assert.ok(menu.labels.includes('More cloud providers'));
  assert.ok(menu.labels.includes('Local models (no key)'));
  assert.ok(menu.labels.includes('Custom endpoint'));
  assert.match(menu.hints[menu.labels.indexOf('More cloud providers')] ?? '', /14 providers/);
});

test('init picks a provider from the More cloud providers submenu and saves its default model', async (t) => {
  const { paths, keychain, keys } = await setup(t);
  const defaultModel = PROVIDERS.perplexity.defaultModel ?? '';
  const raw = `test-key-perplexity-${'0123456789'}`;
  const { providers, calls } = mockProviders({
    models: { perplexity: [{ id: 'other-model' }, { id: defaultModel }] },
  });
  const prompter = new ScriptedPrompter({ choose: ['more-providers', 'perplexity'], secrets: [raw] });

  const ok = await runInit({ existing: null, paths, keys, providers, style: plainStyle, skipKeyScan: true }, prompter);
  assert.equal(ok, true);

  const mainMenu = prompter.recordedChoices[0];
  const moreMenu = prompter.recordedChoices[1];
  assert.ok(mainMenu);
  assert.ok(moreMenu);
  assert.equal(mainMenu.count <= 12, true);
  assert.equal(moreMenu.question, 'Choose a cloud provider:');
  assert.equal(moreMenu.count, 14);
  assert.ok(moreMenu.labels.includes('Perplexity'));
  assert.deepEqual(calls, ['perplexity']);

  const config = await loadConfig(paths);
  assert.equal(config?.provider, 'perplexity');
  assert.equal(config?.models.perplexity, defaultModel);
  assert.equal(keychain.values.get('perplexity'), raw);
  assert.match(prompter.said.join('\n'), /Found 2 models at Perplexity\./);
  assert.ok(!prompter.said.join('\n').includes(raw));
});

test('init chooses a default model for every new cloud provider', async (t) => {
  for (const id of NEW_CLOUD_IDS) {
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
    assert.deepEqual(calls, [id], `${id} should list models`);
    const config = await loadConfig(paths);
    assert.equal(config?.provider, id);
    assert.equal(config?.models[id], defaultModel);
    assert.ok(!prompter.said.join('\n').includes(raw));
  }
});

test('Tab completion includes the new provider ids', () => {
  assert.equal(getCompletion('/provider perp', 14).line, '/provider perplexity ');
  assert.equal(getCompletion('/provider cobe', 14).matched, false);
  assert.equal(getCompletion('/provider cohe', 14).line, '/provider cohere ');
  const all = getCompletion('/provider ', 10);
  assert.equal(all.matched, true);
  for (const id of NEW_CLOUD_IDS) {
    assert.ok(all.suggestions.includes(id), `${id} should be in provider suggestions`);
  }
});
