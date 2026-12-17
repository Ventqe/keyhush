import assert from 'node:assert/strict';
import test from 'node:test';
import { runChat } from '../src/commands/chat.js';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { ProviderError } from '../src/errors.js';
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
import { ScriptedInput, fakeGroqKey, fakeOpenAIKey } from './helpers.js';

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
  errors?: Partial<Record<ProviderId, Error>>;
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
      const error = options.errors?.[id];
      if (error) throw error;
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

test('/doctor in chat prints pass/fail lines for keyhush, config and the active provider', async () => {
  const raw = fakeOpenAIKey();
  const result = await run({
    config: withProvider(createDefaultConfig(), 'openai', 'gpt-6-luna'),
    keys: { openai: raw },
    models: { openai: [{ id: 'gpt-6-luna' }] },
    lines: ['/doctor', '/exit'],
  });

  assert.match(result.out, /Doctor/);
  assert.match(result.out, /pass: keyhush - keyhush 0\.6\.0/);
  assert.match(result.out, /pass: Node\.js -/);
  assert.match(result.out, /pass: config - valid \(provider: OpenAI, model: gpt-6-luna\)/);
  assert.match(result.out, /pass: OpenAI key - sk-\.\.\.4f2a \(OS keychain\)/);
  assert.match(result.out, /pass: OpenAI reachable - 1 model listed/);
  assert.match(result.out, /pass: OpenAI model - `gpt-6-luna` is available/);
  assert.match(result.out, /All checks passed\./);
  assert.ok(!result.out.includes(raw));
  assert.ok(!result.out.includes('\x1b'));
});

test('/doctor reports a missing key, skips the network call, and gives a next step', async () => {
  const result = await run({
    config: withProvider(createDefaultConfig(), 'groq', 'openai/gpt-oss-120b'),
    lines: ['/doctor', '/exit'],
  });

  assert.match(result.out, /fail: Groq key - No API key found for Groq\./);
  assert.match(result.out, /Run `keyhush init` to save one, or set KEYHUSH_GROQ_API_KEY or GROQ_API_KEY\./);
  assert.match(result.out, /fail: Groq reachable - Not checked because the key is missing\./);
  assert.match(result.out, /fail: Groq model - Could not check the model because the provider was not reachable\./);
  assert.match(result.out, /Some checks failed\./);
  assert.equal(result.listCalls.includes('groq'), false);
});

test('/doctor shows unreachable and invalid-model failures with next steps', async () => {
  const raw = fakeGroqKey();
  const offline = await run({
    config: withProvider(createDefaultConfig(), 'groq', 'openai/gpt-oss-120b'),
    keys: { groq: raw },
    errors: {
      groq: new ProviderError('Groq returned HTTP 503', {
        kind: 'server',
        status: 503,
        hint: 'The provider had a server problem. Try again soon.',
        provider: 'Groq',
      }),
    },
    lines: ['/doctor', '/exit'],
  });
  assert.match(offline.out, /pass: Groq key - gsk_\.\.\./);
  assert.match(offline.out, /fail: Groq reachable -/);
  assert.match(offline.out, /The provider had a server problem\. Try again soon\./);
  assert.match(offline.out, /fail: Groq model - Could not check the model/);
  assert.ok(!offline.out.includes(raw));

  const wrongModel = await run({
    config: withProvider(createDefaultConfig(), 'groq', 'not-a-model'),
    keys: { groq: raw },
    models: { groq: [{ id: 'openai/gpt-oss-120b' }] },
    lines: ['/doctor', '/exit'],
  });
  assert.match(wrongModel.out, /fail: Groq model - Model `not-a-model` is not listed by Groq\./);
  assert.match(wrongModel.out, /Run \/models to list models, then set one with \/model <id>\./);
});

test('/doctor checks a configured local provider without a key', async () => {
  const result = await run({
    config: withProvider(createDefaultConfig(), 'lmstudio', 'qwen2.5-7b-instruct'),
    models: { lmstudio: [{ id: 'qwen2.5-7b-instruct' }] },
    lines: ['/doctor', '/exit'],
  });
  assert.match(result.out, /pass: LM Studio \(local\) key - no key needed/);
  assert.match(result.out, /pass: LM Studio \(local\) reachable - 1 model listed/);
  assert.match(result.out, /pass: LM Studio \(local\) model - `qwen2\.5-7b-instruct` is available/);
  assert.match(result.out, /All checks passed\./);
  assert.deepEqual(result.listCalls, ['lmstudio']);
});

test('/provider lmstudio shows a plain hint when the local server is not running', async () => {
  const result = await run({
    errors: {
      lmstudio: new ProviderError('LM Studio is not running at http://localhost:1234/v1.', {
        kind: 'not_running',
        hint: 'Start the LM Studio server: open LM Studio, go to the Developer tab, and start the server at http://localhost:1234/v1.',
        provider: 'LM Studio',
      }),
    },
    lines: ['/provider lmstudio', '/exit'],
  });
  assert.equal(result.saved.length, 0);
  assert.match(result.err, /LM Studio is not running at http:\/\/localhost:1234\/v1\./);
  assert.match(result.err, /Developer tab/);
});

test('/provider llamacpp picks the first loaded model and switches with no key', async () => {
  const result = await run({
    models: { llamacpp: [{ id: 'zeta.gguf' }, { id: 'alpha.gguf' }] },
    lines: ['/provider llamacpp', '/exit'],
  });
  assert.equal(result.saved.length, 1);
  assert.equal(result.saved[0]?.provider, 'llamacpp');
  assert.equal(result.saved[0]?.models.llamacpp, 'alpha.gguf');
  assert.match(result.out, /Using local model alpha\.gguf\./);
  assert.match(result.out, /Switched to llama\.cpp \(local\) \(model: alpha\.gguf\)/);
  assert.equal(result.err, '');
});

test('/models lists local LM Studio models and never asks for a key', async () => {
  const result = await run({
    config: withProvider(createDefaultConfig(), 'lmstudio', 'qwen2.5-7b-instruct'),
    models: { lmstudio: [{ id: 'qwen2.5-7b-instruct' }, { id: 'llama-3.2-3b-instruct' }] },
    lines: ['/models', '/exit'],
  });
  assert.match(result.out, /LM Studio \(local\) models \(2\):/);
  assert.match(result.out, /qwen2\.5-7b-instruct/);
  assert.match(result.out, /llama-3\.2-3b-instruct/);
  assert.equal(result.err, '');
});

test('/provider list shows no key needed for LM Studio and llama.cpp', async () => {
  const result = await run({ lines: ['/provider', '/exit'] });
  assert.match(result.out, /LM Studio \(local\)/);
  assert.match(result.out, /llama\.cpp \(local\)/);
  const lines = result.out.split('\n').filter((line) => line.includes('LM Studio (local)') || line.includes('llama.cpp (local)'));
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /no key needed/);
});
