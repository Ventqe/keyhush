import assert from 'node:assert/strict';
import test from 'node:test';
import { runChat } from '../src/commands/chat.js';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { PROVIDER_IDS } from '../src/providers/catalog.js';
import type {
  ChatRequest,
  ModelInfo,
  ModelListRequest,
  Provider,
  ProviderId,
  Providers,
  TextHandler,
} from '../src/providers/types.js';
import { Secret } from '../src/security/secrets.js';
import { plainStyle } from '../src/ui/style.js';
import { ScriptedInput } from './helpers.js';

function fakeKey(name: string, suffix: string): string {
  return [name, '0123456789abcdef0123456789abcdef', suffix].join('_');
}

function keyStoreFor(keys: Partial<Record<ProviderId, string>>): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

interface RunOptions {
  config?: Config;
  keys?: Partial<Record<ProviderId, string>>;
  lines?: string[];
  models?: Partial<Record<ProviderId, ModelInfo[]>>;
}

async function run(options: RunOptions = {}) {
  let out = '';
  let err = '';
  const saved: Config[] = [];
  const listCalls: ProviderId[] = [];

  const entry = (id: ProviderId): Provider => ({
    id,
    async chat(_request: ChatRequest, onText: TextHandler) {
      onText(`reply from ${id}`);
    },
    async listModels(_request?: ModelListRequest): Promise<ModelInfo[]> {
      listCalls.push(id);
      return options.models?.[id] ?? [];
    },
  });

  const providers = Object.fromEntries(PROVIDER_IDS.map((id) => [id, entry(id)])) as unknown as Providers;
  await runChat({
    config: options.config ?? createDefaultConfig(),
    keys: keyStoreFor(options.keys ?? {}),
    providers,
    saveConfig: async (next) => {
      saved.push(next);
    },
    input: new ScriptedInput(options.lines ?? ['/exit']),
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    style: plainStyle,
    checkOllama: async () => ({ running: false }),
  });
  return { out, err, saved, listCalls };
}

test('/provider list shows the new providers with readable columns and masked keys', async () => {
  const raw = fakeKey('pplx-fake', 'p9q8');
  const result = await run({
    keys: { perplexity: raw },
    lines: ['/provider', '/exit'],
  });

  assert.match(result.out, /^Providers$/m);
  for (const label of ['Alibaba Qwen (DashScope)', 'Perplexity', 'Cohere', 'NVIDIA NIM', 'SiliconFlow']) {
    assert.ok(result.out.includes(label), `missing provider ${label}`);
  }
  const perplexityLine = result.out
    .split('\n')
    .find((line) => line.includes('Perplexity') && line.includes('model:'));
  assert.ok(perplexityLine, 'missing Perplexity row');
  assert.match(perplexityLine, /perplexity\/sonar/);
  assert.match(perplexityLine, /key:\s+\.\.\.p9q8 \(OS keychain\)/);
  assert.ok(!result.out.includes(raw));
  assert.equal(result.err, '');
});

test('/doctor in chat passes for a new cloud provider with a key and listed model', async () => {
  const raw = fakeKey('pplx-fake', 'd1c2');
  const result = await run({
    config: withProvider(createDefaultConfig(), 'perplexity', 'perplexity/sonar'),
    keys: { perplexity: raw },
    models: { perplexity: [{ id: 'perplexity/sonar' }] },
    lines: ['/doctor', '/exit'],
  });

  assert.match(result.out, /pass: Perplexity key - \.\.\.d1c2 \(OS keychain\)/);
  assert.match(result.out, /pass: Perplexity reachable - 1 model listed/);
  assert.match(result.out, /pass: Perplexity model - `perplexity\/sonar` is available/);
  assert.match(result.out, /All checks passed\./);
  assert.ok(!result.out.includes(raw));
  assert.deepEqual(result.listCalls, ['perplexity']);
});

test('/provider switches to a new provider by id or alias and warns when its key is missing', async () => {
  const perplexity = await run({ lines: ['/provider perplexity', '/exit'] });
  assert.equal(perplexity.saved.length, 1);
  assert.equal(perplexity.saved[0]?.provider, 'perplexity');
  assert.equal(perplexity.saved[0]?.models.perplexity, 'perplexity/sonar');
  assert.match(perplexity.out, /Switched to Perplexity \(model: perplexity\/sonar\)/);
  assert.match(perplexity.out, /no API key found for Perplexity/);
  assert.match(perplexity.out, /KEYHUSH_PERPLEXITY_API_KEY or PERPLEXITY_API_KEY/);
  assert.equal(perplexity.err, '');

  const aliases = await run({ lines: ['/provider nim', '/provider kimi', '/exit'] });
  assert.deepEqual(
    aliases.saved.map((config) => config.provider),
    ['nvidia', 'moonshot'],
  );
  assert.equal(aliases.saved[1]?.models.moonshot, 'kimi-k3.1-pro');
  assert.match(aliases.out, /Switched to NVIDIA NIM/);
  assert.match(aliases.out, /Switched to Moonshot AI \(Kimi\)/);
  assert.equal(aliases.err, '');
});

test('/models caps a long model list and reports the total so it stays readable', async () => {
  const raw = fakeKey('cohere-fake', 'm4n5');
  const many = Array.from({ length: 65 }, (_, index) => ({
    id: `command-test-${String(index).padStart(2, '0')}`,
  }));
  const result = await run({
    config: withProvider(createDefaultConfig(), 'cohere', 'command-a-plus-05-2026'),
    keys: { cohere: raw },
    models: { cohere: many },
    lines: ['/models', '/exit'],
  });

  assert.match(result.out, /Cohere models \(65\):/);
  assert.match(result.out, /Showing 60 of 65\. Use \/model <id> to set any model\./);
  const listed = result.out.split('\n').filter((line) => /^  command-test-\d\d$/.test(line));
  assert.equal(listed.length, 60);
  assert.ok(listed.includes('  command-test-00'));
  assert.equal(result.err, '');
});
