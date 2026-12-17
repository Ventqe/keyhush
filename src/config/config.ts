import { ConfigError } from '../errors.js';
import { PROVIDER_IDS, PROVIDERS, isProviderId, validateCustomBaseUrl } from '../providers/catalog.js';
import type { ProviderId } from '../providers/types.js';
import { isThemeName, type ThemeName } from '../ui/style.js';
import { atomicWriteOwnerOnly, readTextFileIfExists } from './safe-fs.js';
import type { ConfigPaths } from './paths.js';

export const CONFIG_VERSION = 1 as const;

export interface MultiModelConfig {
  /** Remembered canonical "provider:model" targets. */
  compare?: string[];
  duo?: string[];
  swarm?: string[];
  swarmMerger?: string;
}

export interface Config {
  version: typeof CONFIG_VERSION;
  provider: ProviderId;
  /** Last chosen model for each provider. Keys are never stored here. */
  models: Partial<Record<ProviderId, string>>;
  /** Only used by the "custom" provider. Validated when saved or loaded. */
  customBaseUrl?: string;
  /** Terminal colour theme. Missing means the default hush teal theme. */
  theme?: ThemeName;
  /** Screen reader mode: plain line by line output, no animation. Non-secret. */
  accessible?: boolean;
  /** True after the first-run masked key scan has been shown. Non-secret. */
  keyScanShown?: boolean;
  /** Optional per-provider spend caps in the provider's currency. Non-secret. */
  costCaps?: Partial<Record<ProviderId, number>>;
  /** Remembered model choices for /compare, /duo and /swarm. Never stores keys. */
  multi?: MultiModelConfig;
}

export function createDefaultConfig(): Config {
  const models: Partial<Record<ProviderId, string>> = {};
  for (const id of PROVIDER_IDS) {
    const defaultModel = PROVIDERS[id].defaultModel;
    if (defaultModel) models[id] = defaultModel;
  }
  return { version: CONFIG_VERSION, provider: 'openai', models, accessible: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const INVALID_MULTI_MESSAGE = 'The config file has an invalid multi-model setting. Use /compare, /duo or /swarm in chat to set it.';
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/** Validate and normalize one canonical provider:model target. */
function normalizeModelTarget(value: unknown, errorMessage = INVALID_MULTI_MESSAGE): string {
  if (typeof value !== 'string') throw new ConfigError(errorMessage);
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 320 || CONTROL_CHARS_RE.test(trimmed)) {
    throw new ConfigError(errorMessage);
  }
  const colon = trimmed.indexOf(':');
  if (colon <= 0) throw new ConfigError(errorMessage);
  const provider = trimmed.slice(0, colon);
  if (!isProviderId(provider)) throw new ConfigError(errorMessage);
  const model = trimmed.slice(colon + 1).trim();
  if (!model || model.length > 300 || CONTROL_CHARS_RE.test(model)) {
    throw new ConfigError(errorMessage);
  }
  const normalized = `${provider}:${model}`;
  if (normalized.length > 320) throw new ConfigError(errorMessage);
  return normalized;
}

function normalizeMultiList(
  value: unknown,
  minLength: number,
  maxLength: number | undefined,
  errorMessage: string,
): string[] {
  if (!Array.isArray(value)) throw new ConfigError(errorMessage);
  if (value.length < minLength || (maxLength !== undefined && value.length > maxLength)) {
    throw new ConfigError(errorMessage);
  }
  return value.map((entry) => normalizeModelTarget(entry, errorMessage));
}

/** Build a clean multi config object, leaving it undefined when every field is empty. */
function cleanMulti(compare: unknown, duo: unknown, swarm: unknown, swarmMerger: unknown): MultiModelConfig | undefined {
  const multi: MultiModelConfig = {};
  if (compare !== undefined) {
    multi.compare = normalizeMultiList(compare, 2, 2, INVALID_MULTI_MESSAGE);
  }
  if (duo !== undefined) {
    multi.duo = normalizeMultiList(duo, 2, 2, INVALID_MULTI_MESSAGE);
  }
  if (swarm !== undefined) {
    multi.swarm = normalizeMultiList(swarm, 3, undefined, INVALID_MULTI_MESSAGE);
  }
  if (swarmMerger !== undefined) {
    multi.swarmMerger = normalizeModelTarget(swarmMerger);
  }
  return Object.keys(multi).length > 0 ? multi : undefined;
}

function multiPatch(config: Config, patch: Partial<MultiModelConfig>): Config {
  const merged: MultiModelConfig = { ...(config.multi ?? {}), ...patch };
  const multi: MultiModelConfig = {};
  if (merged.compare !== undefined) multi.compare = [...merged.compare];
  if (merged.duo !== undefined) multi.duo = [...merged.duo];
  if (merged.swarm !== undefined) multi.swarm = [...merged.swarm];
  if (merged.swarmMerger !== undefined) multi.swarmMerger = merged.swarmMerger;
  const next: Config = { ...config };
  if (Object.keys(multi).length > 0) next.multi = multi;
  else delete next.multi;
  return next;
}

/** Check an unknown value and return a clean Config. Throws ConfigError. */
export function validateConfig(value: unknown): Config {
  if (!isRecord(value)) throw new ConfigError('The config file is not a JSON object. Run keyhush init to replace it.');
  if (value.version !== CONFIG_VERSION) {
    throw new ConfigError(`Unsupported config version. This version of keyhush expects version ${CONFIG_VERSION}. Run keyhush init.`);
  }

  const providerValue = value.provider;
  if (typeof providerValue !== 'string' || !isProviderId(providerValue)) {
    throw new ConfigError('The config file has an unknown provider. Run keyhush init to choose one.');
  }

  if (!isRecord(value.models)) throw new ConfigError('The config file has no valid models list. Run keyhush init.');
  const models: Partial<Record<ProviderId, string>> = {};
  for (const [key, model] of Object.entries(value.models)) {
    if (!isProviderId(key)) throw new ConfigError('The config file lists an unknown provider. Run keyhush init.');
    if (typeof model !== 'string' || !model.trim()) {
      throw new ConfigError(`The config file has an invalid model for ${key}. Run keyhush init.`);
    }
    const trimmed = model.trim();
    if (trimmed.length > 300 || /[\r\n]/.test(trimmed)) {
      throw new ConfigError(`The config file has an invalid model for ${key}. Run keyhush init.`);
    }
    models[key] = trimmed;
  }

  const config: Config = { version: CONFIG_VERSION, provider: providerValue, models };

  if (value.customBaseUrl !== undefined) {
    if (typeof value.customBaseUrl !== 'string') {
      throw new ConfigError('The config file has an invalid custom base URL. Run keyhush init.');
    }
    const checked = validateCustomBaseUrl(value.customBaseUrl);
    if (!checked.ok) {
      throw new ConfigError(`The config file has an invalid custom base URL: ${checked.error}`);
    }
    config.customBaseUrl = checked.url;
  }

  if (value.theme !== undefined) {
    if (typeof value.theme !== 'string' || !isThemeName(value.theme)) {
      throw new ConfigError('The config file has an unknown theme. Use /theme in chat to pick hush, dark, light, plain or contrast.');
    }
    config.theme = value.theme;
  }

  if (value.accessible !== undefined) {
    if (typeof value.accessible !== 'boolean') {
      throw new ConfigError('The config file has an invalid accessibility setting. Use /a11y on or /a11y off in chat.');
    }
    config.accessible = value.accessible;
  }

  if (value.keyScanShown !== undefined) {
    if (typeof value.keyScanShown !== 'boolean') {
      throw new ConfigError('The config file has an invalid key scan setting.');
    }
    config.keyScanShown = value.keyScanShown;
  }

  if (value.costCaps !== undefined) {
    if (!isRecord(value.costCaps)) {
      throw new ConfigError('The config file has an invalid spend cap. Use /cost cap <amount> in chat to set one.');
    }
    const caps: Partial<Record<ProviderId, number>> = {};
    for (const [key, cap] of Object.entries(value.costCaps)) {
      if (!isProviderId(key)) {
        throw new ConfigError('The config file has a spend cap for an unknown provider. Use /cost cap <amount> in chat to set one.');
      }
      if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0 || cap > MAX_COST_CAP) {
        throw new ConfigError(
          `The config file has an invalid spend cap for ${key}. Use /cost cap <amount> in chat to set a cap between 0 and ${MAX_COST_CAP}.`,
        );
      }
      caps[key] = cap;
    }
    if (Object.keys(caps).length > 0) config.costCaps = caps;
  }

  if (value.multi !== undefined) {
    if (!isRecord(value.multi)) throw new ConfigError(INVALID_MULTI_MESSAGE);
    const allowedKeys = new Set(['compare', 'duo', 'swarm', 'swarmMerger']);
    for (const key of Object.keys(value.multi)) {
      if (!allowedKeys.has(key)) throw new ConfigError(INVALID_MULTI_MESSAGE);
    }
    const multi = cleanMulti(value.multi.compare, value.multi.duo, value.multi.swarm, value.multi.swarmMerger);
    if (multi) config.multi = multi;
  }

  return config;
}

/** Load config.json. Returns null when it does not exist yet. */
export async function loadConfig(paths: ConfigPaths): Promise<Config | null> {
  const text = await readTextFileIfExists(paths, paths.configFile);
  if (text === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Never include file contents in the error: it could contain anything.
    throw new ConfigError(`The config file is not valid JSON: ${paths.configFile}. Run keyhush init to replace it.`);
  }
  return validateConfig(parsed);
}

/** Save config.json atomically with owner-only permissions. It never contains keys. */
export async function saveConfig(paths: ConfigPaths, config: Config): Promise<void> {
  const clean = validateConfig(config);
  await atomicWriteOwnerOnly(paths, paths.configFile, `${JSON.stringify(clean, null, 2)}\n`, 'config file');
}

/**
 * Switch provider without losing the model chosen for each provider.
 * If model is given, it becomes the saved model for that provider.
 */
export function withProvider(config: Config, provider: ProviderId, model?: string): Config {
  const next: Config = {
    ...config,
    provider,
    models: { ...config.models },
  };
  if (model !== undefined && model.trim()) {
    next.models[provider] = model.trim();
  } else if (!next.models[provider] && PROVIDERS[provider].defaultModel) {
    next.models[provider] = PROVIDERS[provider].defaultModel;
  }
  return next;
}

/** Set the active provider's model. */
export function withModel(config: Config, model: string): Config {
  const trimmed = model.trim();
  if (!trimmed) throw new ConfigError('Model ID cannot be empty.');
  if (trimmed.length > 300 || /[\r\n]/.test(trimmed)) throw new ConfigError('That model ID is not valid.');
  return { ...config, models: { ...config.models, [config.provider]: trimmed } };
}

/** The active model, or null if the provider has no model yet (Ollama/custom before setup). */
export function getActiveModel(config: Config): string | null {
  return config.models[config.provider] ?? PROVIDERS[config.provider].defaultModel ?? null;
}

/** The saved terminal theme, or the default hush teal theme. */
export function getTheme(config: Config): ThemeName {
  return config.theme ?? 'hush';
}

/** Save a terminal theme in the config. */
export function withTheme(config: Config, theme: ThemeName): Config {
  return { ...config, theme };
}

/** True when screen reader mode is saved on. */
export function getAccessible(config: Config): boolean {
  return config.accessible === true;
}

/** Save screen reader mode in the config. */
export function withAccessible(config: Config, accessible: boolean): Config {
  return { ...config, accessible };
}

/** Mark the first-run masked key scan as shown (or not shown yet). */
export function withKeyScanShown(config: Config, shown: boolean): Config {
  const next: Config = { ...config };
  if (shown) next.keyScanShown = true;
  else delete next.keyScanShown;
  return next;
}

/** True when the first-run masked key scan has not been shown yet. */
export function needsKeyScan(config: Config | null): boolean {
  return config === null || config.keyScanShown !== true;
}

/** Remember a compare pair as canonical provider:model targets. */
export function withCompareModels(config: Config, models: readonly string[]): Config {
  const error = 'Compare needs exactly 2 models as provider:model. Use /compare modelA | modelB.';
  const clean = normalizeMultiList(models, 2, 2, error);
  return multiPatch(config, { compare: clean });
}

/** Remember a writer/checker pair as canonical provider:model targets. */
export function withDuoModels(config: Config, models: readonly string[]): Config {
  const error = 'Duo needs exactly 2 models as provider:model. Use /duo writer | checker.';
  const clean = normalizeMultiList(models, 2, 2, error);
  return multiPatch(config, { duo: clean });
}

/** Remember swarm worker models and an optional merger target. */
export function withSwarmModels(config: Config, models: readonly string[], merger?: string): Config {
  const error = 'Swarm needs at least 3 models as provider:model. Use /swarm modelA, modelB, modelC.';
  const clean = normalizeMultiList(models, 3, undefined, error);
  const cleanMerger = merger !== undefined && merger.trim()
    ? normalizeModelTarget(merger, 'The swarm merger is not valid. Use provider:model.')
    : undefined;
  const patch: Partial<MultiModelConfig> = { swarm: clean };
  if (cleanMerger !== undefined) patch.swarmMerger = cleanMerger;
  const next = multiPatch(config, patch);
  if (cleanMerger === undefined && next.multi) {
    delete next.multi.swarmMerger;
    if (Object.keys(next.multi).length === 0) delete next.multi;
  }
  return next;
}

/** Largest spend cap allowed in config.json. */
export const MAX_COST_CAP = 1_000_000;

/** The saved spend cap for a provider, or undefined when none is set. */
export function getCostCap(config: Config, provider: ProviderId): number | undefined {
  return config.costCaps?.[provider];
}

/**
 * Set or remove a provider's spend cap. Passing undefined, 0 or a negative
 * number removes the cap. Other values must be finite and between 0 and 1_000_000.
 */
export function withCostCap(config: Config, provider: ProviderId, cap: number | undefined): Config {
  const caps: Partial<Record<ProviderId, number>> = { ...(config.costCaps ?? {}) };
  if (cap === undefined || cap === 0 || (Number.isFinite(cap) && cap < 0)) {
    delete caps[provider];
  } else {
    if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0 || cap > MAX_COST_CAP) {
      throw new ConfigError(`A spend cap must be a plain number between 0 and ${MAX_COST_CAP}. Run /cost cap <amount> in chat.`);
    }
    caps[provider] = cap;
  }
  const next: Config = { ...config };
  if (Object.keys(caps).length > 0) next.costCaps = caps;
  else delete next.costCaps;
  return next;
}

/** True if the provider has enough non-secret config to be selected. Keys are checked separately. */
export function canSelectProvider(config: Config, provider: ProviderId): { ok: boolean; reason?: string } {
  const meta = PROVIDERS[provider];
  if (provider === 'custom') {
    if (!config.customBaseUrl) {
      return { ok: false, reason: 'No custom endpoint is configured yet. Run `keyhush init` and choose Custom endpoint.' };
    }
    if (!config.models.custom) {
      return { ok: false, reason: 'No model is saved for the custom endpoint. Run `keyhush init` and choose Custom endpoint.' };
    }
  }
  if (!meta.defaultModel && !config.models[provider]) {
    return { ok: false, reason: `No model is selected for ${meta.label}. Run \`keyhush init\` to pick one.` };
  }
  return { ok: true };
}
