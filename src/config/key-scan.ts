import { parseBooleanEnv } from '../accessibility.js';
import { describeError, formatErrorText } from '../errors.js';
import { PROVIDER_IDS, PROVIDERS } from '../providers/catalog.js';
import type { ProviderId } from '../providers/types.js';
import { redactText } from '../security/secrets.js';
import type { Style } from '../ui/style.js';
import type { KeyStore } from './key-store.js';

/** Environment variable that skips the masked key scan. */
export const SKIP_KEY_SCAN_ENV = 'KEYHUSH_SKIP_KEY_SCAN';

export interface ScannedKey {
  provider: ProviderId;
  label: string;
  /** Masked form only, for example sk-...4f2a. Never the raw key. */
  masked: string;
  source: 'env' | 'keychain' | 'file';
  envVar?: string;
}

export interface KeyScanProblem {
  provider: ProviderId;
  label: string;
  message: string;
}

export interface KeyScanResult {
  found: ScannedKey[];
  problems: KeyScanProblem[];
}

/**
 * Check every key-based provider (environment variables, OS keychain, then the
 * fallback file) and return masked results. Local providers are never queried.
 */
export async function scanSavedKeys(
  keys: Pick<KeyStore, 'get'>,
  options: { providers?: readonly ProviderId[] } = {},
): Promise<KeyScanResult> {
  const ids =
    options.providers ??
    PROVIDER_IDS.filter((id) => PROVIDERS[id].apiKeyEnvVars.length > 0 || PROVIDERS[id].keyOptional);
  const found: ScannedKey[] = [];
  const problems: KeyScanProblem[] = [];

  for (const id of ids) {
    const meta = PROVIDERS[id];
    if (meta.apiKeyEnvVars.length === 0) continue;
    try {
      const info = await keys.get(id);
      if (!info) continue;
      const entry: ScannedKey = {
        provider: id,
        label: meta.label,
        masked: redactText(info.secret.toString()),
        source: info.source,
      };
      if (info.source === 'env' && info.envVar) entry.envVar = info.envVar;
      found.push(entry);
    } catch (error) {
      const info = describeError(error);
      problems.push({
        provider: id,
        label: meta.label,
        message: redactText(formatErrorText(info)),
      });
    }
  }

  return { found, problems };
}

/** True when the user asked to skip the masked key scan with a flag or env var. */
export function shouldSkipKeyScan(env: NodeJS.ProcessEnv = process.env, flag?: boolean): boolean {
  if (flag === true) return true;
  return parseBooleanEnv(env[SKIP_KEY_SCAN_ENV]) === true;
}

function sourceLabel(key: ScannedKey): string {
  if (key.source === 'env') return `environment variable ${key.envVar ?? 'variable'}`;
  if (key.source === 'keychain') return 'OS keychain';
  return 'file fallback';
}

/**
 * Plain display lines for the masked key scan. No line ever contains a raw key.
 * Uses plain labels and no box drawing so screen reader mode and NO_COLOR stay clean.
 */
export function formatKeyScan(result: KeyScanResult, style: Style): string[] {
  const lines: string[] = [];
  if (result.found.length === 0) {
    lines.push(style.accessible ? 'No saved API keys found.' : style.dim('No saved API keys found.'));
  } else {
    lines.push(style.accessible ? 'Saved API keys' : style.bold('Saved API keys:'));
    const width = Math.max(...result.found.map((key) => key.label.length));
    for (const key of result.found) {
      const masked = redactText(key.masked);
      const source = sourceLabel(key);
      if (style.accessible) {
        lines.push(`${key.label}: ${masked} (${source})`);
      } else {
        lines.push(`  ${style.bold(key.label.padEnd(width))}  ${masked}  ${style.dim(`(${source})`)}`);
      }
    }
  }
  for (const problem of result.problems) {
    lines.push(redactText(`${problem.label}: ${problem.message}`));
  }
  return lines;
}
