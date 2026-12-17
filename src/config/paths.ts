import { existsSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigSecurityError } from '../errors.js';
import { APP_NAME } from '../version.js';

export interface PathOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
  packageRoot?: string;
}

export interface ConfigPaths {
  configDir: string;
  configFile: string;
  credentialsFile: string;
  /** Folders that credentials must never be read from or written into. */
  roots: readonly string[];
  /** Throws ConfigSecurityError if the config folder is inside a protected root. */
  assertSafe(): Promise<void>;
}

/** OS user config base folder, without the app name. */
export function getOsConfigBase(options: Pick<PathOptions, 'env' | 'homeDir' | 'platform'> = {}): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();

  if (platform === 'win32') {
    return env.APPDATA && env.APPDATA.trim() ? env.APPDATA : path.join(homeDir, 'AppData', 'Roaming');
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support');
  }
  const xdg = env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() ? env.XDG_CONFIG_HOME : path.join(homeDir, '.config');
  return path.resolve(xdg);
}

/**
 * Config folder for keyhush. Uses the OS user config folder, unless the user
 * sets KEYHUSH_CONFIG_DIR. Either way, the repo guard is applied later.
 */
export function getConfigDir(options: PathOptions = {}): string {
  const env = options.env ?? process.env;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const override = env.KEYHUSH_CONFIG_DIR;
  if (override && override.trim()) {
    return path.resolve(cwd, override);
  }
  const platform = options.platform ?? process.platform;
  const appFolder = platform === 'win32' ? APP_NAME : APP_NAME;
  return path.join(getOsConfigBase(options), appFolder);
}

function findPackageRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(startDir);
    dir = parent;
  }
}

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const defaultPackageRoot = findPackageRoot(moduleDir);

/** Walk up from startDir until a folder contains .git (file or folder). */
export function findGitRoot(startDir: string): string | null {
  let dir = path.resolve(startDir);
  for (;;) {
    if (existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function comparable(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** True if child is the same path as parent, or is inside parent. */
export function isPathInside(child: string, parent: string): boolean {
  const rel = path.relative(comparable(parent), comparable(child));
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

/** Resolve symlinks for the part of p that exists, keeping any missing tail. */
export async function realpathWithMissing(p: string): Promise<string> {
  let current = path.resolve(p);
  const suffix: string[] = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return suffix.length ? path.join(real, ...suffix.reverse()) : real;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return path.resolve(p);
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(p);
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

function uniquePaths(paths: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const p of paths) {
    if (!p) continue;
    const resolved = path.resolve(p);
    const key = comparable(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(resolved);
  }
  return result;
}

const SAFE_CONFIG_HINT =
  'Keys and config must stay outside the repo. Unset KEYHUSH_CONFIG_DIR or set KEYHUSH_CONFIG_DIR=/outside/repo (a path outside any Git repo).';

async function checkSafe(configDir: string, roots: readonly string[]): Promise<void> {
  // 1. Lexical check, before touching the filesystem.
  for (const root of roots) {
    if (isPathInside(configDir, root)) {
      throw new ConfigSecurityError(
        `Refusing to use a config folder inside a project or Git repository: ${configDir}`,
        { hint: SAFE_CONFIG_HINT },
      );
    }
  }

  // 2. Real-path check, to catch symlinks that point into a repo.
  const realConfig = await realpathWithMissing(configDir);
  for (const root of roots) {
    const realRoot = await realpathWithMissing(root);
    if (isPathInside(realConfig, realRoot)) {
      throw new ConfigSecurityError(
        `Refusing to use a config folder that resolves inside a project or Git repository: ${realConfig}`,
        { hint: SAFE_CONFIG_HINT },
      );
    }
  }
}

/**
 * Work out config/credential paths and build the repo guard.
 * Protected roots: the Git repo containing cwd, the keyhush package folder,
 * and the Git repo containing that folder.
 *
 * The default OS config folder is exempt from a Git repo rooted at the home
 * folder itself (a common dotfiles setup), so running keyhush from home still
 * works. An explicit KEYHUSH_CONFIG_DIR is never exempt.
 */
export async function resolveConfigPaths(options: PathOptions = {}): Promise<ConfigPaths> {
  const env = options.env ?? process.env;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const packageRoot = path.resolve(options.packageRoot ?? defaultPackageRoot);
  const configDir = getConfigDir(options);
  const hasOverride = Boolean(env.KEYHUSH_CONFIG_DIR && env.KEYHUSH_CONFIG_DIR.trim());
  const rawRoots = uniquePaths([findGitRoot(cwd), packageRoot, findGitRoot(packageRoot)]);
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const homeGitRoot = findGitRoot(homeDir);
  const roots =
    !hasOverride && homeGitRoot
      ? rawRoots.filter((root) => comparable(root) !== comparable(homeGitRoot))
      : rawRoots;

  await checkSafe(configDir, roots);

  return {
    configDir,
    configFile: path.join(configDir, 'config.json'),
    credentialsFile: path.join(configDir, 'credentials.json'),
    roots,
    assertSafe: () => checkSafe(configDir, roots),
  };
}

/** True if a regular file exists at filePath. Symlinks and folders are rejected. */
export async function assertRegularFileIfExists(filePath: string, label: string): Promise<boolean> {
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new ConfigSecurityError(`Refusing to use ${label}: it must be a regular file, not a link or folder.`);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
