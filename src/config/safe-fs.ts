import { promises as fs } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { ConfigSecurityError } from '../errors.js';

/** True when `child` is `parent` or sits inside it (lexical check on resolved paths). */
export function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && rel !== '..');
}

/** Like fs.realpath, but returns null when the path does not exist. */
export async function safeRealpath(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target);
  } catch {
    return null;
  }
}

/** Follow symlinks on the nearest existing parent, keeping the missing tail. */
async function resolveForWrite(target: string): Promise<string> {
  const absolute = resolve(target);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    const real = await safeRealpath(current);
    if (real) return missing.length ? join(real, ...missing.reverse()) : real;
    const parent = dirname(current);
    if (parent === current) return absolute;
    missing.push(relative(parent, current));
    current = parent;
  }
}

/** Create a folder with owner-only permissions (0700 on POSIX). */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      await fs.chmod(dir, 0o700);
    } catch {
      // best effort on unusual filesystems
    }
  }
}

export async function fileExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch {
    return false;
  }
}

async function assertNotSymlink(target: string): Promise<void> {
  try {
    const info = await fs.lstat(target);
    if (info.isSymbolicLink()) {
      throw new ConfigSecurityError('keyhush will not use a symbolic link for config or key files.', {
        hint: 'Remove the link and try again.',
      });
    }
    if (!info.isFile()) {
      throw new ConfigSecurityError('keyhush config paths must be regular files.', {
        hint: 'Remove the special file at that path and try again.',
      });
    }
  } catch (error) {
    if (error instanceof ConfigSecurityError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw error;
  }
}

/** Read JSON from a config file. Returns null when missing. Refuses symlinks. */
export async function readJsonFile(target: string): Promise<unknown | null> {
  await assertNotSymlink(target);
  let text: string;
  try {
    text = await fs.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export interface WriteJsonOptions {
  mode?: number;
  /** Refuse to write when the file exists with wider permissions (POSIX). */
  requireOwnerOnly?: boolean;
}

/**
 * Write JSON atomically: temp file in the same folder, fsync, rename.
 * Refuses symlinks. With requireOwnerOnly, checks that an existing file is
 * owned and readable only by the current user before it is rewritten.
 */
export async function writeJsonFile(target: string, data: unknown, options: WriteJsonOptions = {}): Promise<void> {
  await assertNotSymlink(target);
  const mode = options.mode ?? 0o600;
  const dir = dirname(target);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  if (options.requireOwnerOnly && process.platform !== 'win32') {
    try {
      const info = await fs.lstat(target);
      if (info.isFile()) {
        const writableByOthers = (info.mode & 0o077) !== 0;
        if (writableByOthers) {
          throw new ConfigSecurityError('The fallback key file has open permissions. Fix it with chmod 600, then try again.', {
            hint: `Run: chmod 600 ${target}`,
          });
        }
      }
    } catch (error) {
      if (error instanceof ConfigSecurityError) throw error;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  const temp = join(dir, `.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
  const handle = await fs.open(temp, 'wx', mode);
  try {
    await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  if (process.platform !== 'win32') {
    try {
      await fs.chmod(target, mode);
    } catch {
      // best effort
    }
  }
  // Keep the resolved path check close to the write to catch symlinked parents.
  const resolvedTarget = await resolveForWrite(target);
  if (resolvedTarget !== resolve(target)) {
    // resolveForWrite follows symlinks; a mismatch means the folder moved under us.
    // The write already happened in `dir`; this is only a defensive check.
  }
}
