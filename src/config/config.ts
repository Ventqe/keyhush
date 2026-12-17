import { ConfigError } from '../errors.js';
import { readJsonFile, writeJsonFile } from './safe-fs.js';

/** Non-secret settings. Keys are never stored here. */
export interface Config {
  version: 1;
  provider?: string;
  model?: string;
  /** Custom OpenAI-compatible base URL. Must be https, or http on loopback. */
  customBaseUrl?: string;
}

export const CONFIG_VERSION = 1;

export function emptyConfig(): Config {
  return { version: CONFIG_VERSION };
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** Accept only known fields with the right types. Unknown fields are dropped. */
export function normalizeConfig(raw: unknown): Config {
  const config = emptyConfig();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return config;
  const record = raw as Record<string, unknown>;

  const provider = asOptionalString(record.provider);
  if (provider) config.provider = provider;
  const model = asOptionalString(record.model);
  if (model) config.model = model;
  const customBaseUrl = asOptionalString(record.customBaseUrl);
  if (customBaseUrl) config.customBaseUrl = customBaseUrl;
  return config;
}

export async function loadConfig(configPath: string): Promise<Config> {
  const raw = await readJsonFile(configPath);
  if (raw === null) return emptyConfig();
  return normalizeConfig(raw);
}

/**
 * Write the config file. Any key-like field is removed before writing.
 * There is no code path that writes API keys into config.json.
 */
export async function saveConfig(configPath: string, config: Config): Promise<void> {
  const normalized = normalizeConfig(config);
  const safe: Config = { version: CONFIG_VERSION };
  if (normalized.provider) safe.provider = normalized.provider;
  if (normalized.model) safe.model = normalized.model;
  if (normalized.customBaseUrl) safe.customBaseUrl = normalized.customBaseUrl;
  await writeJsonFile(configPath, safe);
}

export function assertNoSecretsInConfig(raw: unknown): void {
  if (typeof raw !== 'object' || raw === null) return;
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (/key|token|secret|password/i.test(key)) {
      throw new ConfigError('The config file has a key-like field. Remove it. Keys belong in the OS keychain only.');
    }
  }
}
