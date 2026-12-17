import assert from 'node:assert/strict';
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  FileKeyStore,
  KeyStore,
  normalizeApiKey,
  type KeychainBackend,
} from '../src/config/key-store.js';
import {
  ConfigSecurityError,
  KeychainAccessError,
  KeychainUnavailableError,
  KeyStoreError,
} from '../src/errors.js';
import type { ProviderId } from '../src/providers/types.js';
import {
  fakeCustomKey,
  fakeGroqKey,
  fakeOpenAIKey,
  makeSafePaths,
} from './helpers.js';

class FakeKeychain implements KeychainBackend {
  readonly values = new Map<ProviderId, string>();
  mode: 'ok' | 'unavailable' | 'denied' = 'ok';
  calls: string[] = [];

  private check(operation: string): void {
    this.calls.push(operation);
    if (this.mode === 'unavailable') throw new KeychainUnavailableError();
    if (this.mode === 'denied') throw new KeychainAccessError('The OS keychain is locked or access was denied. Unlock it and try again.');
  }

  async get(account: ProviderId): Promise<string | null> {
    this.check('get');
    return this.values.get(account) ?? null;
  }

  async set(account: ProviderId, value: string): Promise<void> {
    this.check('set');
    this.values.set(account, value);
  }

  async delete(account: ProviderId): Promise<boolean> {
    this.check('delete');
    return this.values.delete(account);
  }
}

async function setup(t: Parameters<typeof makeSafePaths>[0], keychain: FakeKeychain, env: NodeJS.ProcessEnv = {}) {
  const { baseDir, paths } = await makeSafePaths(t);
  const fileStore = new FileKeyStore(paths);
  const keys = new KeyStore({ keychain, fileStore, env });
  return { baseDir, paths, fileStore, keys };
}

test('normalizeApiKey trims valid keys and rejects bad input without echoing it', () => {
  const raw = fakeOpenAIKey();
  assert.equal(normalizeApiKey(`  ${raw}\n`), raw);

  for (const bad of ['', 'short', `${fakeOpenAIKey('aaaa')} extra`, `line1\n${raw}`, `tab\t${raw}`]) {
    assert.throws(
      () => normalizeApiKey(bad),
      (error: unknown) =>
        error instanceof KeyStoreError &&
        (!bad.trim() || bad.trim().length < 8 || !error.message.includes(bad.trim())),
    );
  }
});

test('saves keys in the OS keychain when it is available', async (t) => {
  const keychain = new FakeKeychain();
  const { paths, keys } = await setup(t, keychain);
  const raw = fakeOpenAIKey();

  const saved = await keys.set('openai', raw);
  assert.equal(saved.source, 'keychain');
  assert.equal(keychain.values.get('openai'), raw);

  const resolved = await keys.get('openai');
  assert.equal(resolved?.source, 'keychain');
  assert.equal(resolved?.secret.reveal(), raw);
  assert.equal(resolved?.secret.toString(), 'sk-...4f2a');

  await assert.rejects(() => stat(paths.credentialsFile), { code: 'ENOENT' });
  assert.equal(await keys.delete('openai'), true);
  assert.equal(keychain.values.has('openai'), false);
  assert.equal(await keys.get('openai'), null);
});

test('falls back to an owner-only file only when the keychain is unavailable', async (t) => {
  const keychain = new FakeKeychain();
  keychain.mode = 'unavailable';
  const { paths, keys } = await setup(t, keychain);
  const raw = fakeGroqKey();

  const saved = await keys.set('groq', raw);
  assert.equal(saved.source, 'file');
  assert.equal(keychain.values.size, 0);

  const text = await readFile(paths.credentialsFile, 'utf8');
  assert.ok(text.includes(raw));
  assert.ok(!text.includes('openai'));

  if (process.platform !== 'win32') {
    assert.equal((await stat(paths.credentialsFile)).mode & 0o777, 0o600);
    assert.equal((await stat(paths.configDir)).mode & 0o777, 0o700);
  }

  const resolved = await keys.get('groq');
  assert.equal(resolved?.source, 'file');
  assert.equal(resolved?.secret.reveal(), raw);

  // When the keychain comes back, a new save moves the key and removes the fallback copy.
  keychain.mode = 'ok';
  const moved = await keys.set('groq', raw);
  assert.equal(moved.source, 'keychain');
  assert.equal(keychain.values.get('groq'), raw);
  await assert.rejects(() => stat(paths.credentialsFile), { code: 'ENOENT' });

  const fromKeychain = await keys.get('groq');
  assert.equal(fromKeychain?.source, 'keychain');
});

test('a locked or denied keychain stops the operation and does not fall back to a file', async (t) => {
  const keychain = new FakeKeychain();
  keychain.mode = 'unavailable';
  const { paths, keys } = await setup(t, keychain);
  const raw = fakeOpenAIKey();
  await keys.set('openai', raw); // create a fallback copy first

  keychain.mode = 'denied';
  await assert.rejects(
    () => keys.get('openai'),
    (error: unknown) => error instanceof KeychainAccessError && !error.message.includes(raw),
  );
  await assert.rejects(() => keys.set('openai', fakeOpenAIKey('bbbb')), KeychainAccessError);
  assert.equal(keychain.values.size, 0);
  assert.ok((await readFile(paths.credentialsFile, 'utf8')).includes(raw));
});

test('environment variables win over saved keys and are checked in a fixed order', async (t) => {
  const keychain = new FakeKeychain();
  const storedRaw = fakeGroqKey('aaaa');
  keychain.values.set('groq', storedRaw);
  const envRaw = fakeGroqKey('zzzz');
  const namespacedRaw = fakeGroqKey('yyyy');
  const { keys } = await setup(t, keychain, {
    GROQ_API_KEY: envRaw,
    KEYHUSH_GROQ_API_KEY: namespacedRaw,
  });

  const namespaced = await keys.get('groq');
  assert.equal(namespaced?.source, 'env');
  assert.equal(namespaced?.envVar, 'KEYHUSH_GROQ_API_KEY');
  assert.equal(namespaced?.secret.reveal(), namespacedRaw);
  assert.equal(namespaced?.secret.toString(), 'gsk_...yyyy');
  assert.deepEqual(keychain.calls, []);

  // KeyStore reads only the injected env object, never process.env.
  const onlyStandard = await setup(t, keychain, { GROQ_API_KEY: envRaw });
  const standard = await onlyStandard.keys.get('groq');
  assert.equal(standard?.envVar, 'GROQ_API_KEY');
  assert.equal(standard?.secret.reveal(), envRaw);
});

test('invalid environment values produce a safe error naming only the variable', async (t) => {
  const keychain = new FakeKeychain();
  const bad = 'not a valid key with spaces';
  const { keys } = await setup(t, keychain, { GROQ_API_KEY: bad });
  await assert.rejects(
    () => keys.get('groq'),
    (error: unknown) => {
      assert.ok(error instanceof KeyStoreError);
      assert.ok(error.message.includes('GROQ_API_KEY'));
      assert.ok(!error.message.includes(bad));
      return true;
    },
  );
});

test('custom endpoints never borrow unrelated provider environment variables', async (t) => {
  const keychain = new FakeKeychain();
  const openai = fakeOpenAIKey();
  const first = await setup(t, keychain, { OPENAI_API_KEY: openai });
  assert.equal(await first.keys.get('custom'), null);

  const customRaw = fakeCustomKey();
  const second = await setup(t, new FakeKeychain(), { OPENAI_API_KEY: openai, KEYHUSH_CUSTOM_API_KEY: customRaw });
  const resolved = await second.keys.get('custom');
  assert.equal(resolved?.secret.reveal(), customRaw);
  assert.equal(resolved?.envVar, 'KEYHUSH_CUSTOM_API_KEY');
});

test('Ollama has no key account and cannot store one', async (t) => {
  const keychain = new FakeKeychain();
  const { keys } = await setup(t, keychain);
  assert.equal(await keys.get('ollama'), null);
  await assert.rejects(() => keys.set('ollama', fakeOpenAIKey()), /does not use an API key/);
  assert.equal(await keys.delete('ollama'), false);
  assert.deepEqual(keychain.calls, []);
});

test('fallback file permissions are tightened before reading and unsafe links are refused', async (t) => {
  if (process.platform === 'win32') return;
  const keychain = new FakeKeychain();
  const { paths, keys } = await setup(t, keychain);
  const raw = fakeOpenAIKey();
  await mkdir(paths.configDir, { recursive: true, mode: 0o700 });
  await writeFile(paths.credentialsFile, JSON.stringify({ openai: raw }), { mode: 0o644 });

  const resolved = await keys.get('openai');
  assert.equal(resolved?.source, 'file');
  assert.equal(resolved?.secret.reveal(), raw);
  assert.equal((await stat(paths.credentialsFile)).mode & 0o777, 0o600);

  // A symlinked fallback file is refused, even if the config folder itself is safe.
  const target = path.join(path.dirname(paths.configDir), 'outside-secret.json');
  await writeFile(target, JSON.stringify({ openai: raw }));
  const otherKeychain = new FakeKeychain();
  otherKeychain.mode = 'unavailable';
  const other = await setup(t, otherKeychain);
  await mkdir(other.paths.configDir, { recursive: true, mode: 0o700 });
  await symlink(target, other.paths.credentialsFile);
  await assert.rejects(() => other.keys.get('openai'), ConfigSecurityError);
  await assert.rejects(() => other.keys.set('openai', raw), ConfigSecurityError);
});

test('corrupt fallback files produce safe errors without their contents', async (t) => {
  const keychain = new FakeKeychain();
  const { paths, keys } = await setup(t, keychain);
  const marker = 'CORRUPT_FILE_MARKER_98765';
  await mkdir(paths.configDir, { recursive: true, mode: 0o700 });
  await writeFile(paths.credentialsFile, `{"openai": "${marker}"`, { mode: 0o600 });

  await assert.rejects(
    () => keys.get('openai'),
    (error: unknown) => {
      assert.ok(error instanceof KeyStoreError);
      assert.ok(!error.message.includes(marker));
      return true;
    },
  );

  await writeFile(paths.credentialsFile, JSON.stringify({ openai: 12345 }), { mode: 0o600 });
  await assert.rejects(() => keys.get('openai'), /invalid entry/);
});

test('deleting a fallback key removes the file when no keys remain', async (t) => {
  const keychain = new FakeKeychain();
  keychain.mode = 'unavailable';
  const { paths, keys } = await setup(t, keychain);
  await keys.set('openai', fakeOpenAIKey());
  await keys.set('groq', fakeGroqKey());

  assert.equal(await keys.delete('openai'), true);
  assert.ok(!(await readFile(paths.credentialsFile, 'utf8')).includes(fakeOpenAIKey()));
  assert.equal(await keys.delete('groq'), true);
  await assert.rejects(() => stat(paths.credentialsFile), { code: 'ENOENT' });
});
