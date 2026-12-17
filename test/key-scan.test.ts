import assert from 'node:assert/strict';
import test from 'node:test';
import { KeyStore, type KeychainBackend } from '../src/config/key-store.js';
import {
  SKIP_KEY_SCAN_ENV,
  formatKeyScan,
  scanSavedKeys,
  shouldSkipKeyScan,
} from '../src/config/key-scan.js';
import { FileKeyStore } from '../src/config/key-store.js';
import { KeychainAccessError, KeychainUnavailableError } from '../src/errors.js';
import { PROVIDER_IDS } from '../src/providers/catalog.js';
import type { ProviderId } from '../src/providers/types.js';
import { createStyle, plainStyle } from '../src/ui/style.js';
import {
  fakeCustomKey,
  fakeGroqKey,
  fakeOpenAIKey,
  makeSafePaths,
} from './helpers.js';

class FakeKeychain implements KeychainBackend {
  readonly values = new Map<ProviderId, string>();
  mode: 'ok' | 'unavailable' | 'denied' = 'ok';
  readonly calls: ProviderId[] = [];

  private check(account: ProviderId): void {
    this.calls.push(account);
    if (this.mode === 'unavailable') throw new KeychainUnavailableError();
    if (this.mode === 'denied') {
      throw new KeychainAccessError('The OS keychain is locked or access was denied. Unlock it and try again.');
    }
  }

  async get(account: ProviderId): Promise<string | null> {
    this.check(account);
    return this.values.get(account) ?? null;
  }

  async set(account: ProviderId, value: string): Promise<void> {
    this.check(account);
    this.values.set(account, value);
  }

  async delete(account: ProviderId): Promise<boolean> {
    this.check(account);
    return this.values.delete(account);
  }
}

async function setup(
  t: Parameters<typeof makeSafePaths>[0],
  keychain: FakeKeychain,
  env: NodeJS.ProcessEnv = {},
): Promise<{ paths: Awaited<ReturnType<typeof makeSafePaths>>['paths']; keys: KeyStore }> {
  const { paths } = await makeSafePaths(t);
  const fileStore = new FileKeyStore(paths);
  const keys = new KeyStore({ keychain, fileStore, env });
  return { paths, keys };
}

test('scanSavedKeys shows env and keychain keys masked with their sources', async (t) => {
  const keychain = new FakeKeychain();
  const openaiRaw = fakeOpenAIKey();
  const groqRaw = fakeGroqKey();
  keychain.values.set('groq', groqRaw);
  const customRaw = fakeCustomKey();
  const { keys } = await setup(t, keychain, {
    OPENAI_API_KEY: openaiRaw,
    KEYHUSH_CUSTOM_API_KEY: customRaw,
  });

  const result = await scanSavedKeys(keys);
  assert.equal(result.problems.length, 0);
  const byProvider = new Map(result.found.map((entry) => [entry.provider, entry]));

  assert.deepEqual(byProvider.get('openai'), {
    provider: 'openai',
    label: 'OpenAI',
    masked: 'sk-...4f2a',
    source: 'env',
    envVar: 'OPENAI_API_KEY',
  });
  assert.deepEqual(byProvider.get('groq'), {
    provider: 'groq',
    label: 'Groq',
    masked: 'gsk_...7x6w',
    source: 'keychain',
  });
  assert.deepEqual(byProvider.get('custom'), {
    provider: 'custom',
    label: 'Custom endpoint',
    masked: '...beef',
    source: 'env',
    envVar: 'KEYHUSH_CUSTOM_API_KEY',
  });

  const lines = formatKeyScan(result, plainStyle);
  const text = lines.join('\n');
  assert.ok(!text.includes(openaiRaw));
  assert.ok(!text.includes(groqRaw));
  assert.ok(!text.includes(customRaw));
  assert.ok(text.includes('sk-...4f2a'));
  assert.ok(text.includes('gsk_...7x6w'));
  assert.ok(text.includes('(environment variable OPENAI_API_KEY)'));
  assert.ok(text.includes('(OS keychain)'));
  assert.ok(text.includes('(environment variable KEYHUSH_CUSTOM_API_KEY)'));
});

test('keys are read from the owner-only file fallback when the keychain is unavailable', async (t) => {
  const keychain = new FakeKeychain();
  keychain.mode = 'unavailable';
  const { keys } = await setup(t, keychain);
  const raw = fakeGroqKey();
  await keys.set('groq', raw);

  const result = await scanSavedKeys(keys);
  assert.equal(result.problems.length, 0);
  assert.deepEqual(result.found, [
    {
      provider: 'groq',
      label: 'Groq',
      masked: 'gsk_...7x6w',
      source: 'file',
    },
  ]);
  const text = formatKeyScan(result, plainStyle).join('\n');
  assert.ok(!text.includes(raw));
  assert.ok(text.includes('(file fallback)'));
});

test('scan output has no ANSI in screen reader mode or with NO_COLOR, and never prints a raw key', async (t) => {
  const keychain = new FakeKeychain();
  const raw = fakeOpenAIKey();
  keychain.values.set('openai', raw);
  const { keys } = await setup(t, keychain);
  const result = await scanSavedKeys(keys);

  const accessible = createStyle({ isTTY: true }, {}, 'hush', { accessible: true });
  const accessibleLines = formatKeyScan(result, accessible);
  const accessibleText = accessibleLines.join('\n');
  assert.ok(!accessibleText.includes('\x1b'));
  assert.ok(accessibleText.includes('Saved API keys'));
  assert.ok(accessibleText.includes('OpenAI: sk-...4f2a (OS keychain)'));
  assert.ok(!accessibleText.includes(raw));

  const noColor = createStyle({ isTTY: true }, { NO_COLOR: '1' }, 'hush');
  const noColorText = formatKeyScan(result, noColor).join('\n');
  assert.ok(!noColorText.includes('\x1b'));
  assert.ok(noColorText.includes('sk-...4f2a'));
  assert.ok(!noColorText.includes(raw));

  const color = createStyle({ isTTY: true }, {}, 'hush');
  const colorText = formatKeyScan(result, color).join('\n');
  assert.ok(colorText.includes('\x1b'));
  assert.ok(!colorText.includes(raw));
  assert.ok(colorText.includes('sk-...4f2a'));
});

test('a locked keychain becomes a safe problem message without leaking keys', async (t) => {
  const keychain = new FakeKeychain();
  keychain.mode = 'denied';
  const { keys } = await setup(t, keychain);

  const result = await scanSavedKeys(keys);
  assert.equal(result.found.length, 0);
  assert.ok(result.problems.length > 0);
  const text = formatKeyScan(result, plainStyle).join('\n');
  assert.ok(text.includes('No saved API keys found.'));
  assert.ok(text.includes('OpenAI:'));
  assert.match(text, /keychain is locked or access was denied/i);
  assert.ok(!text.includes('\x1b'));
});

test('no saved keys gives a short none message', async (t) => {
  const keychain = new FakeKeychain();
  const { keys } = await setup(t, keychain);

  const result = await scanSavedKeys(keys);
  assert.deepEqual(result, { found: [], problems: [] });
  assert.deepEqual(formatKeyScan(result, plainStyle), ['No saved API keys found.']);
  assert.deepEqual(formatKeyScan(result, createStyle({ isTTY: true }, {}, 'hush', { accessible: true })), [
    'No saved API keys found.',
  ]);
});

test('local providers are never queried and an explicit provider list is respected', async (t) => {
  const keychain = new FakeKeychain();
  const { keys } = await setup(t, keychain, { GROQ_API_KEY: fakeGroqKey() });

  await scanSavedKeys(keys);
  for (const local of ['ollama', 'lmstudio', 'llamacpp'] as const) {
    assert.ok(!keychain.calls.includes(local), `${local} must not be queried`);
  }

  const only = await scanSavedKeys(keys, { providers: ['openai', 'custom'] });
  assert.deepEqual(only.found, []);
  assert.ok(PROVIDER_IDS.includes('ollama'));
  assert.ok(PROVIDER_IDS.includes('lmstudio'));
  assert.ok(PROVIDER_IDS.includes('llamacpp'));
});

test('shouldSkipKeyScan respects the flag, env true/false values and unknown values', () => {
  assert.equal(SKIP_KEY_SCAN_ENV, 'KEYHUSH_SKIP_KEY_SCAN');
  assert.equal(shouldSkipKeyScan({}, false), false);
  assert.equal(shouldSkipKeyScan({}, true), true);
  assert.equal(shouldSkipKeyScan(), false);

  for (const value of ['1', 'true', 'TRUE', 'yes', 'on']) {
    assert.equal(shouldSkipKeyScan({ [SKIP_KEY_SCAN_ENV]: value }), true, value);
  }
  for (const value of ['0', 'false', 'no', 'off', '', 'maybe']) {
    assert.equal(shouldSkipKeyScan({ [SKIP_KEY_SCAN_ENV]: value }), false, value);
  }
});
