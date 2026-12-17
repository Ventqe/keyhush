import { mkdir } from 'node:fs/promises';
import { KeychainAccessError, KeychainUnavailableError, KeyhushError, KeyStoreError } from '../errors.js';
import { PROVIDER_IDS, PROVIDERS } from '../providers/catalog.js';
import type { ProviderId } from '../providers/types.js';
import { Secret, redactText } from '../security/secrets.js';
import { atomicWriteOwnerOnly, enforceOwnerOnlyPermissions, readTextFileIfExists, regularFileExists, removeRegularFileIfExists } from './safe-fs.js';
import type { ConfigPaths } from './paths.js';

export interface KeychainBackend {
  get(account: ProviderId): Promise<string | null>;
  set(account: ProviderId, value: string): Promise<void>;
  delete(account: ProviderId): Promise<boolean>;
}

export type StoredKeySource = 'keychain' | 'file';
export type KeySource = 'env' | StoredKeySource;

export interface ResolvedKey {
  secret: Secret;
  source: KeySource;
  /** Set when source is "env". Only the variable name is exposed, never its value. */
  envVar?: string;
}

export interface SaveKeyResult {
  source: StoredKeySource;
}

/** Validate and trim a pasted key. Errors never include the key itself. */
export function normalizeApiKey(raw: string): string {
  const key = raw.trim();
  if (!key) throw new KeyStoreError('No API key was entered.');
  if (key.length < 8) throw new KeyStoreError('That API key is too short. Paste the full key.');
  if (key.length > 4096) throw new KeyStoreError('That API key is too long. Check that you pasted only the key.');
  if (/\s/.test(key)) {
    throw new KeyStoreError('An API key cannot contain spaces or line breaks. Check that you pasted only the key.');
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    throw new KeyStoreError('The API key contains control characters. Paste it again.');
  }
  return key;
}

/**
 * OS keychain backend using @napi-rs/keyring (the maintained keytar-style library).
 * On Linux it requires the Secret Service (gnome-keyring, KWallet, KeePassXC).
 * If the store is unavailable, KeychainUnavailableError lets KeyStore use the file fallback.
 * If the store exists but is locked or denies access, KeychainAccessError stops the operation.
 */
export class OsKeychainBackend implements KeychainBackend {
  constructor(
    private readonly service = 'keyhush',
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  private async createEntry(account: ProviderId) {
    let mod: typeof import('@napi-rs/keyring');
    try {
      mod = await import('@napi-rs/keyring');
    } catch {
      throw new KeychainUnavailableError('The OS keychain library is not available on this system.');
    }
    const AsyncEntry = mod.AsyncEntry;
    if (!AsyncEntry) throw new KeychainUnavailableError('The OS keychain library has no async entry point.');

    const options = this.platform === 'linux' ? { linux: { store: 'secret-service' as const } } : undefined;
    try {
      return options ? new AsyncEntry(this.service, account, options) : new AsyncEntry(this.service, account);
    } catch (error) {
      throw this.mapError(error, true);
    }
  }

  private mapError(error: unknown, constructing = false): Error {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'NoStorageAccess') {
      return new KeychainAccessError('The OS keychain is locked or access was denied. Unlock it and try again.');
    }
    if (constructing || code === 'PlatformFailure' || code === 'NoDefaultStore' || code === 'NotSupportedByStore') {
      return new KeychainUnavailableError('The OS keychain is not available on this system.');
    }
    if (error instanceof KeychainAccessError || error instanceof KeychainUnavailableError) return error;
    return new KeychainAccessError('The OS keychain could not complete the request. Unlock it and try again.');
  }

  async get(account: ProviderId): Promise<string | null> {
    const entry = await this.createEntry(account);
    try {
      const value = await entry.getPassword();
      return value ?? null;
    } catch (error) {
      throw this.mapError(error);
    }
  }

  async set(account: ProviderId, value: string): Promise<void> {
    const entry = await this.createEntry(account);
    try {
      await entry.setPassword(value);
    } catch (error) {
      throw this.mapError(error);
    }
  }

  async delete(account: ProviderId): Promise<boolean> {
    const entry = await this.createEntry(account);
    try {
      return await entry.deletePassword();
    } catch (error) {
      throw this.mapError(error);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Fallback store for machines with no OS keychain.
 * File: <OS config folder>/keyhush/credentials.json, owner-only permissions (0600).
 * The file is plaintext. It is used ONLY when the keychain is unavailable.
 */
export class FileKeyStore {
  constructor(private readonly paths: ConfigPaths) {}

  private async readAll(): Promise<Partial<Record<ProviderId, string>>> {
    if (!(await regularFileExists(this.paths, this.paths.credentialsFile))) return {};
    // Tighten permissions BEFORE reading the plaintext keys.
    await enforceOwnerOnlyPermissions(this.paths.credentialsFile);
    const text = await readTextFileIfExists(this.paths, this.paths.credentialsFile);
    if (text === null) return {};

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new KeyStoreError(
        `The fallback key file is not valid JSON: ${this.paths.credentialsFile}. Remove it and run keyhush init again.`,
      );
    }
    if (!isRecord(parsed)) {
      throw new KeyStoreError(`The fallback key file has an invalid format: ${this.paths.credentialsFile}. Remove it and run keyhush init again.`);
    }

    const result: Partial<Record<ProviderId, string>> = {};
    for (const id of PROVIDER_IDS) {
      const value = parsed[id];
      if (value === undefined) continue;
      if (typeof value !== 'string' || !value) {
        throw new KeyStoreError(`The fallback key file has an invalid entry. Remove it and run keyhush init again.`);
      }
      result[id] = value;
    }
    return result;
  }

  private async writeAll(keys: Partial<Record<ProviderId, string>>): Promise<void> {
    if (Object.keys(keys).length === 0) {
      await removeRegularFileIfExists(this.paths, this.paths.credentialsFile);
      return;
    }
    const clean: Partial<Record<ProviderId, string>> = {};
    for (const id of PROVIDER_IDS) {
      if (keys[id]) clean[id] = keys[id];
    }
    await mkdir(this.paths.configDir, { recursive: true, mode: 0o700 }).catch(() => undefined);
    await atomicWriteOwnerOnly(this.paths, this.paths.credentialsFile, `${JSON.stringify(clean, null, 2)}\n`, 'fallback key file');
  }

  async get(account: ProviderId): Promise<string | null> {
    const all = await this.readAll();
    return all[account] ?? null;
  }

  async set(account: ProviderId, value: string): Promise<void> {
    const all = await this.readAll();
    all[account] = value;
    await this.writeAll(all);
  }

  async delete(account: ProviderId): Promise<boolean> {
    const all = await this.readAll();
    if (!(account in all)) return false;
    delete all[account];
    await this.writeAll(all);
    return true;
  }
}

export interface KeyStoreOptions {
  keychain: KeychainBackend;
  fileStore: FileKeyStore;
  env?: NodeJS.ProcessEnv;
}

function findEnvKey(provider: ProviderId, env: NodeJS.ProcessEnv): { name: string; value: string } | null {
  for (const name of PROVIDERS[provider].apiKeyEnvVars) {
    const value = env[name];
    if (typeof value === 'string' && value.trim()) return { name, value };
  }
  return null;
}

/** True if an environment variable currently supplies a key for this provider. */
export function envKeyFor(provider: ProviderId, env: NodeJS.ProcessEnv = process.env): { name: string; value: string } | null {
  return findEnvKey(provider, env);
}

/**
 * Resolves keys in this order: environment variable, OS keychain, fallback file.
 * A key is only ever stored for the provider account it belongs to.
 */
export class KeyStore {
  private readonly keychain: KeychainBackend;
  private readonly fileStore: FileKeyStore;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: KeyStoreOptions) {
    this.keychain = options.keychain;
    this.fileStore = options.fileStore;
    this.env = options.env ?? process.env;
  }

  /** Raw key for a provider, or null. Ollama never has one. */
  async get(provider: ProviderId): Promise<ResolvedKey | null> {
    const meta = PROVIDERS[provider];
    if (!meta.requiresKey && !meta.keyOptional) return null;

    const fromEnv = findEnvKey(provider, this.env);
    if (fromEnv) {
      let key: string;
      try {
        key = normalizeApiKey(fromEnv.value);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Invalid value.';
        throw new KeyStoreError(`Environment variable ${fromEnv.name} is not a valid API key: ${message}`);
      }
      return { secret: new Secret(key), source: 'env', envVar: fromEnv.name };
    }

    try {
      const stored = await this.keychain.get(provider);
      if (stored) return { secret: new Secret(stored), source: 'keychain' };
    } catch (error) {
      if (error instanceof KeychainUnavailableError) {
        // Fall through to the owner-only file fallback.
      } else if (error instanceof KeyhushError) {
        throw error;
      } else {
        throw new KeyStoreError(`Could not read the key from the OS keychain: ${redactText(error)}`);
      }
    }

    const fromFile = await this.fileStore.get(provider);
    return fromFile ? { secret: new Secret(fromFile), source: 'file' } : null;
  }

  /**
   * Save a key. Uses the OS keychain when available. Falls back to the owner-only
   * file only when the keychain is unavailable. A locked/denied keychain is an error.
   */
  async set(provider: ProviderId, rawKey: string): Promise<SaveKeyResult> {
    const meta = PROVIDERS[provider];
    if (!meta.requiresKey && !meta.keyOptional) {
      throw new KeyStoreError(`${meta.label} does not use an API key.`);
    }
    const key = normalizeApiKey(rawKey);

    try {
      await this.keychain.set(provider, key);
      // Remove any stale fallback copy so the key does not live in two places.
      await this.fileStore.delete(provider).catch(() => undefined);
      return { source: 'keychain' };
    } catch (error) {
      if (error instanceof KeychainUnavailableError) {
        await this.fileStore.set(provider, key);
        return { source: 'file' };
      }
      if (error instanceof KeyhushError) throw error;
      throw new KeyStoreError(`Could not save the key in the OS keychain: ${redactText(error)}`);
    }
  }

  /** Delete a saved key from both the keychain and the fallback file. */
  async delete(provider: ProviderId): Promise<boolean> {
    const meta = PROVIDERS[provider];
    if (!meta.requiresKey && !meta.keyOptional) return false;

    let removed = false;
    try {
      removed = (await this.keychain.delete(provider)) || removed;
    } catch (error) {
      if (error instanceof KeychainUnavailableError) {
        // Fine: the fallback file may still hold it.
      } else if (error instanceof KeyhushError) {
        throw error;
      } else {
        throw new KeyStoreError(`Could not delete the key from the OS keychain: ${redactText(error)}`);
      }
    }
    removed = (await this.fileStore.delete(provider)) || removed;
    return removed;
  }

  /** Exposed for the init wizard: is an environment variable overriding saved keys? */
  envOverride(provider: ProviderId): { name: string; value: string } | null {
    return findEnvKey(provider, this.env);
  }
}

/** Real KeyStore wired to the OS keychain, file fallback, and process environment. */
export function createKeyStore(
  paths: ConfigPaths,
  options: { keychain?: KeychainBackend; env?: NodeJS.ProcessEnv } = {},
): KeyStore {
  return new KeyStore({
    keychain: options.keychain ?? new OsKeychainBackend(),
    fileStore: new FileKeyStore(paths),
    env: options.env ?? process.env,
  });
}
