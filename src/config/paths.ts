import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigSecurityError } from '../errors.js';
import { safeRealpath, isInside } from './safe-fs.js';

export interface ConfigPaths {
  configDir: string;
  configFile: string;
  credentialsFile: string;
}

/** Override for tests only. Set KEYHUSH_HOME to an absolute directory outside code projects. */
export function getConfigDir(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
  const override = env.KEYHUSH_HOME?.trim();
  if (override) {
    if (!isAbsolute(override)) {
      throw new ConfigSecurityError('KEYHUSH_HOME must be an absolute path.', {
        hint: 'Set KEYHUSH_HOME to a private folder outside your code projects, or leave it unset.',
      });
    }
    return resolve(override);
  }
  if (process.platform === 'win32') {
    const appData = env.APPDATA?.trim();
    if (!appData) {
      throw new ConfigSecurityError('APPDATA is not set, so keyhush cannot pick a config folder.', {
        hint: 'Set APPDATA, or set KEYHUSH_HOME to a private absolute folder.',
      });
    }
    return join(appData, 'keyhush');
  }
  const home = env.HOME?.trim() || homedir();
  if (!home) {
    throw new ConfigSecurityError('Cannot find your home folder.', {
      hint: 'Set HOME, or set KEYHUSH_HOME to a private absolute folder.',
    });
  }
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'keyhush');
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg && isAbsolute(xdg) ? xdg : join(home, '.config');
  return join(base, 'keyhush');
}

/** Nearest existing directory at or above `target`. */
async function nearestExistingDir(target: string): Promise<string> {
  let current = target;
  for (;;) {
    try {
      const info = await fs.stat(current);
      if (info.isDirectory()) return await fs.realpath(current);
    } catch {
      // keep walking up
    }
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

async function findGitRoot(start: string): Promise<string | null> {
  let current = await nearestExistingDir(start);
  for (;;) {
    try {
      const info = await fs.lstat(join(current, '.git'));
      if (info.isDirectory() || info.isFile() || info.isSymbolicLink()) return current;
    } catch {
      // not a repo root here
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

async function packageRoots(): Promise<string[]> {
  const roots: string[] = [];
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    if (here) roots.push(dirname(here));
  } catch {
    // ignore
  }
  return roots;
}

const SECRET_FILE_NAMES = new Set(['config.json', 'credentials.json']);

/**
 * Refuse any config directory that sits inside a code project, so keys and
 * settings are never written into a repo. Checks the folder itself and the
 * files keyhush will write, with symlinks resolved.
 */
export async function assertSafeConfigDir(configDir: string, cwd: string = process.cwd()): Promise<void> {
  const target = await nearestExistingDir(configDir);
  const protectedRoots = new Set<string>();

  const cwdGit = await findGitRoot(cwd);
  if (cwdGit) protectedRoots.add(cwdGit);
  try {
    protectedRoots.add(await fs.realpath(cwd));
  } catch {
    // cwd may not exist
  }
  for (const root of await packageRoots()) {
    try {
      protectedRoots.add(await fs.realpath(root));
    } catch {
      // ignore
    }
    const gitRoot = await findGitRoot(root);
    if (gitRoot) protectedRoots.add(gitRoot);
  }

  for (const root of protectedRoots) {
    if (isInside(target, root)) {
      throw new ConfigSecurityError('keyhush will not store config or keys inside a code project or repository.', {
        hint: 'Move KEYHUSH_HOME outside the project, or unset it to use your normal user config folder.',
      });
    }
  }

  // Also check the specific files, in case an existing config dir is a symlink into a repo.
  for (const name of SECRET_FILE_NAMES) {
    const file = join(configDir, name);
    const real = await safeRealpath(file);
    if (!real) continue;
    for (const root of protectedRoots) {
      if (isInside(real, root)) {
        throw new ConfigSecurityError('keyhush will not write config or keys into a code project.', {
          hint: 'Remove the link or file that points into the project, then try again.',
        });
      }
    }
    try {
      const info = await fs.lstat(file);
      const parent = await nearestExistingDir(dirname(file));
      if (info.isSymbolicLink()) {
        throw new ConfigSecurityError('keyhush will not use a config file that is a symbolic link.', {
          hint: 'Remove the link and run the command again.',
        });
      }
      if (!info.isFile()) {
        throw new ConfigSecurityError('keyhush config paths must be regular files.', {
          hint: 'Remove the folder or special file at that path, then try again.',
        });
      }
      if (!isInside(await fs.realpath(file), parent)) {
        throw new ConfigSecurityError('keyhush config file resolves outside its folder.', {
          hint: 'Check for symbolic links and try again.',
        });
      }
    } catch (error) {
      if (error instanceof ConfigSecurityError) throw error;
      // File does not exist yet: fine.
    }
  }
}

export interface ResolveOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
}

export async function resolveConfigPaths(options: ResolveOptions = {}): Promise<ConfigPaths> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const configDir = getConfigDir(env, cwd);
  await assertSafeConfigDir(configDir, cwd);
  return {
    configDir,
    configFile: join(configDir, 'config.json'),
    credentialsFile: join(configDir, 'credentials.json'),
  };
}

/** Friendly, non-sensitive form of a path for menus (home folder becomes ~). */
export function displayPath(filePath: string, home: string = homedir()): string {
  if (home && isInside(filePath, home)) {
    const rel = relative(home, filePath);
    return rel ? `~${sep}${rel}` : '~';
  }
  const parsed = parse(filePath);
  return parsed.root && filePath.startsWith(parsed.root) ? filePath : filePath;
}
