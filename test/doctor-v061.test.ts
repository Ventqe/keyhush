import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { runDoctor, type DoctorReport } from '../src/doctor.js';
import { PROVIDER_IDS } from '../src/providers/catalog.js';
import type {
  ModelInfo,
  ModelListRequest,
  Provider,
  ProviderId,
  Providers,
} from '../src/providers/types.js';
import { Secret } from '../src/security/secrets.js';

type KeyMap = Partial<Record<ProviderId, string>>;

function fakeKey(name: string, suffix: string): string {
  return [name, '0123456789abcdef0123456789abcdef', suffix].join('_');
}

function keyStoreFor(keys: KeyMap): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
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

test('/doctor passes for an active new provider with a key and a listed default model', async () => {
  const raw = fakeKey('nvapi-fake', 'a1b2');
  const config = withProvider(createDefaultConfig(), 'nvidia', 'nvidia/nemotron-3-ultra-550b-a55b');
  const { providers, listCalls } = fakeProviders({
    nvidia: () => [{ id: 'nvidia/nemotron-3-ultra-550b-a55b' }],
  });

  const report = await runDoctor({
    config,
    keys: keyStoreFor({ nvidia: raw }),
    providers,
    version: '0.6.1',
    nodeVersion: '22.1.0',
  });

  assert.equal(report.ok, true);
  assert.deepEqual(
    report.checks.map((entry) => entry.name),
    ['keyhush', 'Node.js', 'config', 'NVIDIA NIM key', 'NVIDIA NIM reachable', 'NVIDIA NIM model'],
  );
  assert.match(check(report, 'config').detail, /valid \(provider: NVIDIA NIM, model: nvidia\/nemotron-3-ultra-550b-a55b\)/);
  assert.match(check(report, 'NVIDIA NIM key').detail, /\.\.\.a1b2 \(OS keychain\)/);
  assert.ok(!check(report, 'NVIDIA NIM key').detail.includes(raw));
  assert.match(check(report, 'NVIDIA NIM reachable').detail, /1 model listed/);
  assert.match(check(report, 'NVIDIA NIM model').detail, /is available/);
  assert.deepEqual(listCalls, ['nvidia']);
});

test('/doctor checks a second configured new provider and keeps PROVIDER_IDS order', async () => {
  const qwenKey = fakeKey('sk-qwen-test', 'q1w2');
  const zaiKey = fakeKey('zai-test', 'z3a4');
  const config = withProvider(createDefaultConfig(), 'qwen', 'qwen4-max');
  const { providers, listCalls } = fakeProviders({
    qwen: () => [{ id: 'qwen4-max' }, { id: 'qwen3.8-max' }],
    zai: () => [{ id: 'glm-5.4' }],
  });

  const report = await runDoctor({
    config,
    keys: keyStoreFor({ qwen: qwenKey, zai: zaiKey }),
    providers,
    version: '0.6.1',
    nodeVersion: '22.1.0',
  });

  assert.equal(report.ok, true);
  const names = report.checks.map((entry) => entry.name);
  const providerNames = names.slice(3);
  assert.deepEqual(providerNames, [
    'Alibaba Qwen (DashScope) key',
    'Alibaba Qwen (DashScope) reachable',
    'Alibaba Qwen (DashScope) model',
    'Z.ai (GLM) key',
    'Z.ai (GLM) reachable',
    'Z.ai (GLM) model',
  ]);
  assert.match(check(report, 'Alibaba Qwen (DashScope) reachable').detail, /2 models listed/);
  assert.match(check(report, 'Z.ai (GLM) model').detail, /glm-5\.4.*is available/);
  assert.deepEqual([...listCalls].sort(), ['qwen', 'zai']);
  assert.ok(!JSON.stringify(report).includes(qwenKey));
  assert.ok(!JSON.stringify(report).includes(zaiKey));
});
