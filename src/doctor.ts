import {
  canSelectProvider,
  getActiveModel,
  validateConfig,
  type Config,
} from './config/config.js';
import type { KeyStore, ResolvedKey } from './config/key-store.js';
import { describeError } from './errors.js';
import { redactText } from './security/secrets.js';
import { PROVIDER_IDS, PROVIDERS } from './providers/catalog.js';
import type { ModelInfo, ProviderId, Providers } from './providers/types.js';
import type { Style } from './ui/style.js';
import { VERSION } from './version.js';

export interface DoctorCheck {
  /** Short check name, for example "keyhush", "Node.js", "OpenAI key". */
  name: string;
  ok: boolean;
  detail: string;
  nextStep?: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

export interface DoctorOptions {
  config: Config;
  keys: Pick<KeyStore, 'get'>;
  providers: Providers;
  env?: NodeJS.ProcessEnv;
  version?: string;
  nodeVersion?: string;
}

/** Minimum Node.js version supported by keyhush (see package.json engines). */
const MIN_NODE = { major: 20, minor: 3, patch: 0 } as const;

/** True when the version string is a Node.js version of 20.3.0 or newer. */
export function isSupportedNodeVersion(version: string): boolean {
  if (typeof version !== 'string') return false;
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version.trim());
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3] ?? '0');
  if (![major, minor, patch].every((part) => Number.isFinite(part))) return false;
  if (major !== MIN_NODE.major) return major > MIN_NODE.major;
  if (minor !== MIN_NODE.minor) return minor > MIN_NODE.minor;
  return patch >= MIN_NODE.patch;
}

function sourceLabel(info: ResolvedKey): string {
  if (info.source === 'env') return `environment variable ${info.envVar ?? 'variable'}`;
  if (info.source === 'keychain') return 'OS keychain';
  return 'owner-only file fallback';
}

function displayNodeVersion(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '(unknown)';
  return trimmed.startsWith('v') || trimmed.startsWith('V') ? `v${trimmed.slice(1)}` : `v${trimmed}`;
}

function modelMatches(model: string, listed: ModelInfo): boolean {
  const want = model.trim();
  const wantNorm = want.replace(/^models\//, '');
  const idNorm = listed.id.replace(/^models\//, '');
  if (listed.id === want || idNorm === wantNorm) return true;
  if (listed.aliases?.some((alias) => alias === want || alias.replace(/^models\//, '') === wantNorm)) return true;
  return false;
}

interface ProviderKeyState {
  info: ResolvedKey | null;
  problem?: { message: string; hint?: string };
}

interface ProviderReachState {
  ok: boolean;
  models: ModelInfo[];
}

function makeCheck(name: string, ok: boolean, detail: string, nextStep?: string): DoctorCheck {
  return {
    name,
    ok,
    detail: redactText(detail),
    ...(nextStep ? { nextStep: redactText(nextStep) } : {}),
  };
}

/** Run every keyhush, config and provider check. Never throws on provider failures. */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const push = (name: string, ok: boolean, detail: string, nextStep?: string): void => {
    checks.push(makeCheck(name, ok, detail, nextStep));
  };

  // 1. keyhush version.
  const version = (options.version ?? VERSION).trim();
  if (/^\d+\.\d+\.\d+/.test(version)) {
    push('keyhush', true, `keyhush ${version}`);
  } else {
    push('keyhush', false, 'The keyhush version is not available.', 'Reinstall keyhush, then run /doctor again.');
  }

  // 2. Node.js version.
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  if (isSupportedNodeVersion(nodeVersion)) {
    push('Node.js', true, `Node.js ${displayNodeVersion(nodeVersion)}`);
  } else {
    push(
      'Node.js',
      false,
      `Node.js ${displayNodeVersion(nodeVersion)} is too old. keyhush needs Node.js 20.3 or newer.`,
      'Install Node.js 20.3 or newer from https://nodejs.org.',
    );
  }

  // 3. Config health.
  let validated: Config | null = null;
  try {
    validated = validateConfig(options.config);
    const meta = PROVIDERS[validated.provider];
    const model = getActiveModel(validated);
    const selectable = canSelectProvider(validated, validated.provider);
    if (!model) {
      push('config', false, `No model is selected for ${meta.label}.`, 'Run `keyhush init` to pick one.');
    } else if (!selectable.ok) {
      push(
        'config',
        false,
        selectable.reason ?? `The config for ${meta.label} is not ready.`,
        'Run `keyhush init` to fix your config.',
      );
    } else {
      push('config', true, `valid (provider: ${meta.label}, model: ${model})`);
    }
  } catch (error) {
    const info = describeError(error);
    push('config', false, info.message, info.hint ?? 'Run `keyhush init` to fix your config.');
  }

  // If the config cannot be validated at all, stop before provider checks:
  // there is no safe provider id or endpoint to test.
  if (validated === null) {
    return { ok: checks.every((check) => check.ok), checks };
  }

  const config = validated;
  const active = config.provider;

  // 4. Resolve configured providers once. Active always counts. A non-active
  // cloud provider counts only when it already has a key; a local provider
  // counts only when a model was saved for it.
  const configured: ProviderId[] = [];
  const keyStates = new Map<ProviderId, ProviderKeyState>();
  // Resolve all key-based providers concurrently, then keep PROVIDER_IDS order.
  const resolvedStates = await Promise.all(
    PROVIDER_IDS.map(async (id): Promise<{ id: ProviderId; state: ProviderKeyState | null }> => {
      const meta = PROVIDERS[id];
      const localNoKey = !meta.requiresKey && !meta.keyOptional;
      if (localNoKey) return { id, state: null };
      let state: ProviderKeyState = { info: null };
      try {
        state = { info: await options.keys.get(id) };
      } catch (error) {
        const info = describeError(error);
        state = { info: null, problem: { message: info.message, ...(info.hint ? { hint: info.hint } : {}) } };
      }
      return { id, state };
    }),
  );
  for (const { id, state } of resolvedStates) {
    const meta = PROVIDERS[id];
    const localNoKey = !meta.requiresKey && !meta.keyOptional;
    if (localNoKey) {
      if (id === active || Boolean(config.models[id])) {
        configured.push(id);
        keyStates.set(id, { info: null });
      }
      continue;
    }
    const resolved = state ?? { info: null };
    keyStates.set(id, resolved);
    if (id === active || resolved.info !== null) configured.push(id);
  }

  // Check each configured provider concurrently, then append its results in order.
  const providerCheckGroups = await Promise.all(
    configured.map(async (id): Promise<DoctorCheck[]> => {
      const providerChecks: DoctorCheck[] = [];
      const add = (name: string, ok: boolean, detail: string, nextStep?: string): void => {
        providerChecks.push(makeCheck(name, ok, detail, nextStep));
      };
      const meta = PROVIDERS[id];
      const label = meta.label;
      const localNoKey = !meta.requiresKey && !meta.keyOptional;
      const state = keyStates.get(id) ?? { info: null };

      // Key present.
      if (localNoKey) {
        add(`${label} key`, true, 'no key needed');
      } else if (state.problem) {
        add(
          `${label} key`,
          false,
          state.problem.message,
          state.problem.hint ?? 'Run `keyhush init` to check your setup.',
        );
      } else if (state.info) {
        add(`${label} key`, true, `${state.info.secret.toString()} (${sourceLabel(state.info)})`);
      } else if (meta.requiresKey) {
        add(
          `${label} key`,
          false,
          `No API key found for ${label}.`,
          `Run \`keyhush init\` to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`,
        );
      } else {
        add(`${label} key`, true, 'no key (optional)');
      }

      const keyMissing = meta.requiresKey && state.info === null;

      // Reachable. This sends one model-list request to the provider only.
      let reach: ProviderReachState = { ok: false, models: [] };
      if (keyMissing) {
        add(`${label} reachable`, false, 'Not checked because the key is missing.', 'Add the key first, then run /doctor again.');
      } else if (id === 'custom' && !config.customBaseUrl) {
        add(
          `${label} reachable`,
          false,
          'No custom endpoint is configured.',
          'Run `keyhush init` and choose Custom endpoint.',
        );
      } else {
        try {
          const listed = await options.providers[id].listModels({
            ...(state.info ? { apiKey: state.info.secret } : {}),
            ...(id === 'custom' && config.customBaseUrl ? { baseUrl: config.customBaseUrl } : {}),
          });
          reach = { ok: true, models: listed };
          const count = listed.length;
          add(`${label} reachable`, true, `${count} model${count === 1 ? '' : 's'} listed`);
        } catch (error) {
          const info = describeError(error);
          const nextStep = info.hint ?? 'Check your connection and the endpoint, then run /doctor again.';
          // describeError can include the hint inside the message; keep the line short.
          let detail = info.message;
          if (info.hint && detail.includes(info.hint)) {
            const stripped = detail.replace(info.hint, '').trim();
            if (stripped) detail = stripped;
          }
          add(`${label} reachable`, false, detail, nextStep);
        }
      }

      // Model valid.
      const model = config.models[id] ?? meta.defaultModel ?? null;
      if (!reach.ok) {
        add(
          `${label} model`,
          false,
          'Could not check the model because the provider was not reachable.',
          'Fix the connection or key first, then run /doctor again.',
        );
      } else if (!model) {
        add(`${label} model`, false, `No model is selected for ${label}.`, 'Run `keyhush init` to pick one.');
      } else if (reach.models.some((listed) => modelMatches(model, listed))) {
        add(`${label} model`, true, `\`${model}\` is available`);
      } else {
        add(
          `${label} model`,
          false,
          `Model \`${model}\` is not listed by ${label}.`,
          'Run /models to list models, then set one with /model <id>.',
        );
      }
      return providerChecks;
    }),
  );
  for (const group of providerCheckGroups) checks.push(...group);

  return { ok: checks.every((check) => check.ok), checks };
}

/** Render a doctor report as short pass/fail lines. Respects NO_COLOR and screen reader mode. */
export function formatDoctorReport(report: DoctorReport, style: Style): string {
  const plain = style.accessible || !style.enabled;
  const lines: string[] = [];
  lines.push(plain ? 'Doctor' : style.bold('Doctor'));
  for (const check of report.checks) {
    if (plain) {
      lines.push(`${check.ok ? 'pass' : 'fail'}: ${check.name} - ${check.detail}`);
      if (!check.ok && check.nextStep) lines.push(`next: ${check.nextStep}`);
    } else {
      const tag = check.ok ? style.green('pass') : style.red('fail');
      lines.push(`  ${tag}  ${check.name}: ${check.detail}`);
      if (!check.ok && check.nextStep) lines.push(`        ${style.dim(`next: ${check.nextStep}`)}`);
    }
  }
  lines.push('');
  if (report.ok) {
    lines.push('All checks passed.');
  } else {
    const summary = 'Some checks failed. Fix the items marked fail, then run /doctor again.';
    lines.push(plain ? summary : style.yellow(summary));
  }
  return `${lines.join('\n')}\n`;
}
