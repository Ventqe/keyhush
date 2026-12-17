import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { formatDoctorReport, isSupportedNodeVersion, runDoctor, type DoctorReport } from '../src/doctor.js';
import { KeyStoreError, ProviderError } from '../src/errors.js';
import { PROVIDER_IDS, PROVIDERS } from '../src/providers/catalog.js';
import type {
  ModelInfo,
  ModelListRequest,
  Provider,
  ProviderId,
  Providers,
} from '../src/providers/types.js';
import { Secret } from '../src/security/secrets.js';
import { createStyle, plainStyle } from '../src/ui/style.js';
import { fakeGroqKey, fakeOpenAIKey } from './helpers.js';

type KeyMap = Partial<Record<ProviderId, string>>;

function keyStoreFor(keys: KeyMap, throwFor?: ProviderId): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      if (throwFor === provider) {
        throw new KeyStoreError('The OS keychain is locked or access was denied. Unlock it and try again.');
      }
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

type Handler = (request?: ModelListRequest) => ModelInfo[] | Promise<ModelInfo[]>;

function fakeProviders(handlers: Partial<Record<ProviderId, Handler>> = {}) {
  const listCalls: ProviderId[] = [];
  const providers = Object.fromEntries(
    PROVIDER_IDS.map((id) => {
      const provider: Provider = {
        id,
        async chat() {},
        async listModels(request) {
          listCalls.push(id);
          const handler = handlers[id];
          return handler ? await handler(request) : [];
        },
      };
      return [id, provider];
    }),
  ) as unknown as Providers;
  return { providers, listCalls };
}

function check(report: DoctorReport, name: string) {
  const found = report.checks.find((entry) => entry.name === name);
  assert.ok(found, `missing doctor check: ${name}`);
  return found;
}

async function run(
  options: {
    config?: Config;
    keys?: KeyMap;
    throwFor?: ProviderId;
    handlers?: Partial<Record<ProviderId, Handler>>;
    version?: string;
    nodeVersion?: string;
  } = {},
) {
  const config = options.config ?? withProvider(createDefaultConfig(), 'openai', 'gpt-6-luna');
  const { providers, listCalls } = fakeProviders(options.handlers ?? {});
  const report = await runDoctor({
    config,
    keys: keyStoreFor(options.keys ?? { openai: fakeOpenAIKey() }, options.throwFor),
    providers,
    version: options.version ?? '0.6.0',
    nodeVersion: options.nodeVersion ?? '22.1.0',
  });
  return { report, listCalls };
}

test('isSupportedNodeVersion accepts 20.3.0 and newer and rejects older or invalid values', () => {
  assert.equal(isSupportedNodeVersion('20.3.0'), true);
  assert.equal(isSupportedNodeVersion('v20.3.0'), true);
  assert.equal(isSupportedNodeVersion('v22.1.0'), true);
  assert.equal(isSupportedNodeVersion('24.0.0'), true);
  assert.equal(isSupportedNodeVersion('20.2.9'), false);
  assert.equal(isSupportedNodeVersion('18.19.1'), false);
  assert.equal(isSupportedNodeVersion('v20'), false);
  assert.equal(isSupportedNodeVersion('garbage'), false);
  assert.equal(isSupportedNodeVersion(''), false);
});

test('all checks pass for an active cloud provider with a key and a listed model', async () => {
  const raw = fakeOpenAIKey();
  const { report, listCalls } = await run({
    handlers: { openai: () => [{ id: 'gpt-6-luna', label: 'GPT-6 Luna' }] },
  });

  assert.equal(report.ok, true);
  assert.deepEqual(
    report.checks.map((entry) => entry.name),
    ['keyhush', 'Node.js', 'config', 'OpenAI key', 'OpenAI reachable', 'OpenAI model'],
  );
  assert.match(check(report, 'keyhush').detail, /keyhush 0\.6\.0/);
  assert.match(check(report, 'Node.js').detail, /Node\.js v22\.1\.0/);
  assert.match(check(report, 'config').detail, /valid \(provider: OpenAI, model: gpt-6-luna\)/);
  const keyCheck = check(report, 'OpenAI key');
  assert.equal(keyCheck.ok, true);
  assert.match(keyCheck.detail, /sk-\.\.\.4f2a \(OS keychain\)/);
  assert.ok(!keyCheck.detail.includes(raw));
  assert.match(check(report, 'OpenAI reachable').detail, /1 model listed/);
  assert.match(check(report, 'OpenAI model').detail, /gpt-6-luna.*is available/);
  assert.deepEqual(listCalls, ['openai']);
});

test('a missing key fails the key check and skips the network call', async () => {
  const { report, listCalls } = await run({ keys: {} });

  assert.equal(report.ok, false);
  const keyCheck = check(report, 'OpenAI key');
  assert.equal(keyCheck.ok, false);
  assert.match(keyCheck.detail, /No API key found for OpenAI/);
  assert.match(keyCheck.nextStep ?? '', /keyhush init/);
  assert.match(keyCheck.nextStep ?? '', /OPENAI_API_KEY/);

  const reachable = check(report, 'OpenAI reachable');
  assert.equal(reachable.ok, false);
  assert.match(reachable.detail, /Not checked because the key is missing/);
  assert.match(reachable.nextStep ?? '', /Add the key first/);

  const model = check(report, 'OpenAI model');
  assert.equal(model.ok, false);
  assert.match(model.detail, /Could not check the model because the provider was not reachable/);
  assert.match(model.nextStep ?? '', /Fix the connection or key first/);
  assert.deepEqual(listCalls, []);
});

test('a locked keychain fails the key check safely without printing a key', async () => {
  const { report, listCalls } = await run({ throwFor: 'openai' });
  const keyCheck = check(report, 'OpenAI key');
  assert.equal(keyCheck.ok, false);
  assert.match(keyCheck.detail, /keychain is locked or access was denied/i);
  assert.match(keyCheck.nextStep ?? '', /keyhush init|Unlock/i);
  assert.deepEqual(listCalls, []);
});

test('an unreachable provider fails reachable and model checks with next steps', async () => {
  const { report } = await run({
    handlers: {
      openai: () => {
        throw new ProviderError('OpenAI did not respond in time.', {
          kind: 'timeout',
          hint: 'Check your internet connection and the endpoint, then try again.',
          provider: 'OpenAI',
        });
      },
    },
  });

  assert.equal(report.ok, false);
  const reachable = check(report, 'OpenAI reachable');
  assert.equal(reachable.ok, false);
  assert.match(reachable.detail, /did not respond in time/);
  assert.match(reachable.nextStep ?? '', /internet connection|try again/i);

  const model = check(report, 'OpenAI model');
  assert.equal(model.ok, false);
  assert.match(model.detail, /Could not check the model/);
  assert.match(model.nextStep ?? '', /Fix the connection or key first/);
});

test('a model that the provider does not list fails with the /models next step', async () => {
  const { report } = await run({
    handlers: { openai: () => [{ id: 'some-other-model' }] },
  });

  const model = check(report, 'OpenAI model');
  assert.equal(model.ok, false);
  assert.match(model.detail, /gpt-6-luna.*is not listed by OpenAI/);
  assert.match(model.nextStep ?? '', /Run \/models/);
  assert.equal(report.ok, false);
});

test('a hot model alias counts as a valid model', async () => {
  const config = withProvider(createDefaultConfig(), 'mistral', 'mistral-small-latest');
  const { report } = await run({
    config,
    keys: { mistral: 'mis_key_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456' },
    handlers: {
      mistral: () => [{ id: 'mistral-small-2601', aliases: ['mistral-small-latest', 'mistral-small'] }],
    },
  });

  assert.equal(report.ok, true);
  assert.equal(check(report, 'Mistral model').ok, true);
  assert.match(check(report, 'Mistral model').detail, /mistral-small-latest.*is available/);
});

test('a local provider with a saved model passes with no key needed', async () => {
  const config = withProvider(createDefaultConfig(), 'lmstudio', 'qwen3-8b');
  const { report, listCalls } = await run({
    config,
    keys: {},
    handlers: { lmstudio: () => [{ id: 'qwen3-8b' }] },
  });

  assert.equal(report.ok, true);
  assert.equal(check(report, 'LM Studio (local) key').ok, true);
  assert.match(check(report, 'LM Studio (local) key').detail, /no key needed/);
  assert.match(check(report, 'LM Studio (local) reachable').detail, /1 model listed/);
  assert.equal(check(report, 'LM Studio (local) model').ok, true);
  assert.deepEqual(listCalls, ['lmstudio']);
});

test('a local server that is not running gives a plain fail and next step', async () => {
  const config = withProvider(createDefaultConfig(), 'llamacpp', 'local-model');
  const { report } = await run({
    config,
    keys: {},
    handlers: {
      llamacpp: () => {
        throw new ProviderError('llama.cpp is not running at http://localhost:8080/v1.', {
          kind: 'not_running',
          hint: 'Start llama-server with `--port 8080`, then try again.',
          provider: 'llama.cpp',
        });
      },
    },
  });

  assert.equal(report.ok, false);
  const reachable = check(report, 'llama.cpp (local) reachable');
  assert.equal(reachable.ok, false);
  assert.match(reachable.detail, /llama\.cpp is not running/);
  assert.match(reachable.nextStep ?? '', /llama-server/);
});

test('a second provider with a saved key is checked, but unrelated providers are skipped', async () => {
  const { report, listCalls } = await run({
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey() },
    handlers: {
      openai: () => [{ id: 'gpt-6-luna' }],
      groq: () => [{ id: 'openai/gpt-oss-120b' }],
    },
  });

  assert.equal(report.ok, true);
  assert.equal(check(report, 'Groq key').ok, true);
  assert.equal(check(report, 'Groq reachable').ok, true);
  assert.equal(check(report, 'Groq model').ok, true);
  assert.deepEqual([...listCalls].sort(), ['groq', 'openai']);
  assert.equal(
    report.checks.some((entry) => entry.name.startsWith('Anthropic')),
    false,
  );
});

test('an invalid config and an old Node.js version fail with clear next steps', async () => {
  const custom = withProvider(createDefaultConfig(), 'custom', 'my-model');
  const customRun = await run({ config: custom, keys: {} });
  const configCheck = check(customRun.report, 'config');
  assert.equal(configCheck.ok, false);
  assert.match(configCheck.detail, /No custom endpoint is configured/i);
  assert.match(configCheck.nextStep ?? '', /keyhush init/);
  assert.equal(customRun.report.ok, false);

  const oldNode = await run({
    handlers: { openai: () => [{ id: 'gpt-6-luna' }] },
    nodeVersion: '18.19.0',
  });
  const nodeCheck = check(oldNode.report, 'Node.js');
  assert.equal(nodeCheck.ok, false);
  assert.match(nodeCheck.detail, /too old/i);
  assert.match(nodeCheck.detail, /20\.3 or newer/);
  assert.match(nodeCheck.nextStep ?? '', /nodejs\.org/);
  assert.equal(oldNode.report.ok, false);
});

test('formatDoctorReport shows pass/fail lines, respects plain and NO_COLOR, and never prints a full key', async () => {
  const raw = fakeOpenAIKey();
  const failing = await run({
    keys: { openai: raw },
    handlers: {
      openai: () => {
        throw new ProviderError('OpenAI refused the API key.', {
          kind: 'auth',
          hint: 'Check the key and run `keyhush init` to save a new one.',
          provider: 'OpenAI',
        });
      },
    },
  });
  const report = failing.report;

  const plain = formatDoctorReport(report, plainStyle);
  assert.ok(!plain.includes('\x1b'));
  assert.match(plain, /^Doctor\n/);
  assert.match(plain, /^fail: OpenAI reachable - /m);
  assert.match(plain, /^next: /m);
  assert.match(plain, /Some checks failed/);
  assert.ok(!plain.includes(raw));
  assert.ok(plain.includes('sk-...4f2a'));

  const noColor = createStyle({ isTTY: true }, { NO_COLOR: '1' }, 'hush');
  const noColorText = formatDoctorReport(report, noColor);
  assert.ok(!noColorText.includes('\x1b'));
  assert.match(noColorText, /pass|fail/);

  const accessible = createStyle({ isTTY: true }, {}, 'hush', { accessible: true });
  const accessibleText = formatDoctorReport(report, accessible);
  assert.ok(!accessibleText.includes('\x1b'));

  const styled = createStyle({ isTTY: true }, {}, 'hush');
  const styledText = formatDoctorReport(report, styled);
  assert.ok(styledText.includes('fail'));
  assert.ok(!styledText.includes(raw));

  const passing = await run({ handlers: { openai: () => [{ id: 'gpt-6-luna' }] } });
  const passText = formatDoctorReport(passing.report, plainStyle);
  assert.match(passText, /All checks passed/);
  assert.equal(passing.report.ok, true);
  assert.equal(PROVIDERS.openai.label, 'OpenAI');
});
