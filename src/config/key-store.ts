import { promises as fs } from 'node:fs';
import { KeychainAccessError, KeyStoreError, KeychainUnavailableError } from '../errors.js';
import type { ProviderId } from '../providers/types.js';
import { getProviderMeta } from '../providers/catalog.js';
import type { Secret } from '../security/secrets.js';
import { maskSecret } from '../security/secrets.js';
import { readJsonFile, writeJsonFile, ensurePrivateDir, fileExists } from './safe-fs.js';

export interface StoredKey {
  /** The stored value (already masked). */
  masked: string;
  /** Show the full key to code that must send it. Never print this. */
  reveal(): string;
  /** Where the key came from. */
  source: KeySource;
}

export type KeySource = 'env' | 'keychain' | 'file';

export function describeKeySource(source: KeySource): string {
  if (source === 'env') return 'environment variable';
  if (source === 'keychain') return 'OS keychain';
  return 'private fallback file';
}

/** Minimal interface for the OS keychain, so tests can replace it. */
export interface KeychainBackend {
  get(service: string, account: string): string | null;
  set(service: string, account: string, value: string): void;
  delete(service: string, account: string): void;
}

export interface KeyStorePaths {
  credentialsFile: string;
}

interface CredentialsFile {
  version: 1;
  keys: Record<string, string>;
}

const KEYCHAIN_SERVICE = 'keyhush';

export function normalizeEnvSecret(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  // Pasted values sometimes keep quotes or a trailing CR from copy/paste.
  return trimmed.replace(/^[\"']|[\"']$/g, '').trim() || undefined;
}

/**
 * OS keychain via @napi-rs/keyring. Loaded lazily so environments without the
 * native binding (for example some Linux servers) still run with env vars.
 */
export class NativeKeychain implements KeychainBackend {
  private entry: { getPassword(): string | null; setPassword(value: string): void; deletePassword(): boolean } | null = null;

  /** Throws KeychainUnavailableError or KeychainAccessError. */
  private load(): { getPassword(): string | null; setPassword(value: string): void; deletePassword(): boolean } {
    if (this.entry) return this.entry;
    let EntryCtor: new (service: string, account: string) => { getPassword(): string | null; setPassword(value: string): void; deletePassword(): boolean };
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require('@napi-rs/keyring') as { Entry?: typeof EntryCtor };
      if (!mod || typeof mod.Entry !== 'function') throw new Error('Entry class not found');
      EntryCtor = mod.Entry;
    } catch {
      throw new KeychainUnavailableError('The OS keychain is not available on this system.');
    }
    this.entry = { getPassword: () => null, setPassword: () => undefined, deletePassword: () => false };
    (this as { EntryCtor?: typeof EntryCtor }).EntryCtor = EntryCtor;
    return this.entry;
  }

  private entryFor(service: string, account: string) {
    this.load();
    const EntryCtor = (this as unknown as { EntryCtor: new (service: string, account: string) => { getPassword(): string | null; setPassword(value: string): void; deletePassword(): boolean } }).EntryCtor;
    return new EntryCtor(service, account);
  }

  get(service: string, account: string): string | null {
    try {
      return this.entryFor(service, account).getPassword();
    } catch (error) {
      throw classifyKeychainError(error);
    }
  }

  set(service: string, account: string, value: string): void {
    try {
      this.entryFor(service, account).setPassword(value);
    } catch (error) {
      throw classifyKeychainError(error);
    }
  }

  delete(service: string, account: string): void {
    try {
      this.entryFor(service, account).deletePassword();
    } catch (error) {
      throw classifyKeychainError(error);
    }
  }
}

function classifyKeychainError(error: unknown): Error {
  if (error instanceof KeychainAccessError || error instanceof KeychainUnavailableError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/not found|no matching entry|no entry/i.test(message)) return new KeyStoreError('No entry found.');
  if (/locked|denied|permission|auth|refused|dismissed|cancel/i.test(message)) {
    return new KeychainAccessError('The OS keychain is locked or refused access. Unlock it and try again.');
  }
  // A missing native binding or unsupported platform looks like a load failure.
  if (/cannot find module|not available|unsupported|dlopen|napi/i.test(message)) {
    return new KeychainUnavailableError('The OS keychain is not available on this system.');
  }
  return new KeychainAccessError('The OS keychain refused access. Unlock it and try again.');
}

let defaultBackend: KeychainBackend | null = null;

export function getDefaultKeychain(): KeychainBackend {
  if (!defaultBackend) defaultBackend = new NativeKeychain();
  return defaultBackend;
}

export function setDefaultKeychainForTests(backend: KeychainBackend | null): void {
  defaultBackend = backend;
}

interface ReadResult {
  value?: string;
  source?: KeySource;
  keychainError?: Error;
  /** True when the keychain was unavailable or refused, so OTHER keys might be there too. */
  keychainBlocked?: boolean;
}

async function readFallbackFile(paths: KeyStorePaths): Promise<Record<string, string>> {
  const raw = await readJsonFile(paths.credentialsFile);
  if (raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const keys = record.keys;
  if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) return {};
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(keys as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim()) result[name] = value.trim();
  }
  return result;
}

async function readKeyWithSource(
  providerId: ProviderId,
  paths: KeyStorePaths,
  backend: KeychainBackend,
  env: NodeJS.ProcessEnv,
): Promise<ReadResult> {
  const meta = getProviderMeta(providerId);
  for (const name of meta.apiKeyEnvVars) {
    const value = normalizeEnvSecret(env[name]);
    if (value) return { value, source: 'env' };
  }

  if (providerId === 'ollama') return {};

  let keychainError: Error | undefined;
  let keychainBlocked = false;
  try {
    const stored = backend.get(KEYCHAIN_SERVICE, providerId);
    if (typeof stored === 'string' && stored.trim()) return { value: stored.trim(), source: 'keychain' };
  } catch (error) {
    if (!(error instanceof KeyStoreError) || error instanceof KeychainAccessError) {
      keychainError = error instanceof Error ? error : new KeyStoreError('Keychain read failed.');
      keychainBlocked = !(error instanceof KeychainUnavailableError) && !/No entry found/.test(keychainError.message);
    }
  }

  // Fallback file: only used when the keychain has no entry for this provider,
  // or when the keychain is unavailable. Locked or denied access never falls back.
  if (!keychainBlocked) {
    const keys = await readFallbackFile(paths);
    const value = keys[providerId];
    if (value) return { value, source: 'file', keychainError };
  }
  return { keychainError, keychainBlocked };
}

function createStoredKey(value: string, source: KeySource): StoredKey {
  const secret: Secret = { masked: maskSecret(value), reveal: () => value };
  return {
    masked: secret.masked,
    reveal: () => secret.reveal(),
    source,
  };
}

export interface KeyLookup {
  key?: StoredKey;
  /** Set when the keychain could not be read. Display as a note only. */
  keychainError?: Error;
  keychainBlocked?: boolean;
}

export async function getApiKey(
  providerId: ProviderId,
  paths: KeyStorePaths,
  backend: KeychainBackend = getDefaultKeychain(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<KeyLookup> {
  if (providerId === 'ollama') return {};
  const result = await readKeyWithSource(providerId, paths, backend, env);
  if (!result.value || !result.source) return { keychainError: result.keychainError, keychainBlocked: result.keychainBlocked };
  return {
    key: createStoredKey(result.value, result.source),
    ...(result.keychainError ? { keychainError: result.keychainError } : {}),
    ...(result.keychainBlocked ? { keychainBlocked: true } : {}),
  };
}

export interface SaveKeyResult {
  storage: 'keychain' | 'file';
  /** Why the key went into the fallback file instead of the keychain. */
  fallbackReason?: string;
  masked: string;
}

export async function saveApiKey(
  providerId: ProviderId,
  value: string,
  paths: KeyStorePaths,
  backend: KeychainBackend = getDefaultKeychain(),
): Promise<SaveKeyResult> {
  if (providerId === 'ollama') {
    throw new KeyStoreError('Ollama does not use an API key.');
  }
  const clean = value.trim();
  if (!clean) throw new KeyStoreError('The API key is empty.');

  try {
    backend.set(KEYCHAIN_SERVICE, providerId, clean);
    return { storage: 'keychain', masked: maskSecret(clean) };
  } catch (error) {
    if (error instanceof KeychainAccessError) {
      throw new KeyStoreError(error.message, { hint: 'Unlock the keychain and run the command again. No key was saved.' });
    }
    if (!(error instanceof KeychainUnavailableError)) {
      const message = error instanceof Error ? error.message : 'Unknown keychain error.';
      throw new KeyStoreError(`Could not save the key to the OS keychain: ${message}`);
    }
  }

  // Keychain is not available on this system. Use an owner-only file as fallback.
  await ensurePrivateDir(dirnameOf(paths.credentialsFile));
  const keys = await readFallbackFile(paths);
  keys[providerId] = clean;
  const data: CredentialsFile = { version: 1, keys };
  await writeJsonFile(paths.credentialsFile, data, { mode: 0o600, requireOwnerOnly: true });
  const reason = 'The OS keychain was not available, so keyhush saved the key in a private file readable only by your user account.';
  return { storage: 'file', fallbackReason: reason, masked: maskSecret(clean) };
}

/** Optional helper used by docs and tests: remove a stored key. */
export async function deleteStoredKey(
  providerId: ProviderId,
  paths: KeyStorePaths,
  backend: KeychainBackend = getDefaultKeychain(),
): Promise<void> {
  try {
    backend.delete(KEYCHAIN_SERVICE, providerId);
  } catch {
    // Missing entries are fine.
  }
  try {
    if (await fileExists(paths.credentialsFile)) {
      const keys = await readFallbackFile(paths);
      if (providerId in keys) {
        delete keys[providerId];
        await writeJsonFile(paths.credentialsFile, { version: 1, keys } satisfies CredentialsFile, { mode: 0o600, requireOwnerOnly: true });
      }
    }
  } catch {
    // Best effort.
  }
}

/** Check whether a provider's key is stored (not printed). */
export async function hasStoredKey(
  providerId: ProviderId,
  paths: KeyStorePaths,
  backend: KeychainBackend = getDefaultKeychain(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const lookup = await getApiKey(providerId, paths, backend, env);
  return Boolean(lookup.key);
}

function dirnameOf(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return index <= 0 ? '.' : filePath.slice(0, index);
}
