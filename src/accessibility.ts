/** Environment variable that enables screen reader mode. */
export const ACCESSIBLE_ENV = 'KEYHUSH_ACCESSIBLE';

/** Parse common true/false environment values. Unknown values return undefined. */
export function parseBooleanEnv(value: string | undefined): boolean | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true;
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false;
  return undefined;
}

/** Parse KEYHUSH_ACCESSIBLE. Unknown or missing values return undefined. */
export function parseAccessibleEnv(value: string | undefined): boolean | undefined {
  return parseBooleanEnv(value);
}

/** True when the terminal cannot handle cursor redraw or animation. */
export function isDumbTerminal(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.TERM === 'dumb';
}

export type AccessibleSource = 'flag' | 'env' | 'config' | 'default';

export interface AccessibleResolution {
  enabled: boolean;
  /** True when a flag or env var forces the setting for this run. */
  forced: boolean;
  source: AccessibleSource;
}

/**
 * Resolve screen reader mode. Order: --accessible flag, KEYHUSH_ACCESSIBLE
 * (true or false), saved config, then default off.
 */
export function resolveAccessible(
  config: { accessible?: boolean } | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
  flag?: boolean,
): AccessibleResolution {
  if (flag === true) return { enabled: true, forced: true, source: 'flag' };
  const fromEnv = parseAccessibleEnv(env[ACCESSIBLE_ENV]);
  if (fromEnv === true) return { enabled: true, forced: true, source: 'env' };
  if (fromEnv === false) return { enabled: false, forced: false, source: 'env' };
  if (config?.accessible === true) return { enabled: true, forced: false, source: 'config' };
  return { enabled: false, forced: false, source: 'default' };
}
