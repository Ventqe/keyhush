import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ConfigSecurityError, KeyhushError, KeyStoreError } from '../errors.js';
import type { ConfigPaths } from './paths.js';

const execFileAsync = promisify(execFile);

/** Windows has no chmod. Use icacls to leave only the current user with access. */
async function restrictWindowsAcl(filePath: string): Promise<void> {
  let username = '';
  try {
    username = os.userInfo().username;
  } catch {
    // handled below
  }
  if (!username) {
    throw new KeyStoreError('Cannot secure the fallback key file: the current Windows user is unknown. Use an environment variable for your key instead.');
  }
  try {
    await execFileAsync('icacls', [filePath, '/inheritance:r', '/grant:r', `${username}:F`], { windowsHide: true });
  } catch {
    throw new KeyStoreError('Cannot restrict access to the fallback key file on Windows. Use an environment variable for your key instead.');
  }
}

/** Create the config folder with owner-only permissions, then re-check the repo guard. */
export async function ensureConfigDir(paths: ConfigPaths): Promise<void> {
  await paths.assertSafe();
  try {
    await mkdir(paths.configDir, { recursive: true, mode: 0o700 });
  } catch {
    throw new KeyStoreError(`Could not create the config folder: ${paths.configDir}. Check your permissions.`);
  }
  await paths.assertSafe();

  const info = await stat(paths.configDir);
  if (!info.isDirectory()) {
    throw new ConfigSecurityError(`Refusing to use the config folder: ${paths.configDir} is not a folder.`);
  }

  if (process.platform !== 'win32') {
    await chmod(paths.configDir, 0o700);
  }
}

/** Make a regular file owner-only (0600 on Unix, current-user ACL on Windows). */
export async function enforceOwnerOnlyPermissions(filePath: string): Promise<void> {
  if (process.platform === 'win32') {
    await restrictWindowsAcl(filePath);
    return;
  }
  await chmod(filePath, 0o600);
  const info = await stat(filePath);
  if ((info.mode & 0o777) !== 0o600) {
    throw new KeyStoreError(`Could not set owner-only permissions (600) on ${filePath}.`);
  }
}

/** Check that filePath is a regular file (not a symlink) when it exists. */
export async function regularFileExists(paths: ConfigPaths, filePath: string): Promise<boolean> {
  await paths.assertSafe();
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new ConfigSecurityError(`Refusing to read or write ${path.basename(filePath)}: it must be a regular file, not a link or folder.`);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Read a regular config file. Returns null if it does not exist. Never follows symlinks. */
export async function readTextFileIfExists(paths: ConfigPaths, filePath: string): Promise<string | null> {
  if (!(await regularFileExists(paths, filePath))) return null;
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    throw new KeyStoreError(`Could not read ${filePath}. Check your permissions.`);
  }
}

/**
 * Atomically write a regular file with owner-only permissions.
 * The temp file is created with 0600 (and locked down before any bytes are written),
 * then renamed over the target.
 */
export async function atomicWriteOwnerOnly(
  paths: ConfigPaths,
  filePath: string,
  content: string,
  errorLabel = 'file',
): Promise<void> {
  await ensureConfigDir(paths);
  const tempPath = path.join(
    paths.configDir,
    `.${path.basename(filePath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );

  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(tempPath, 'wx', 0o600);
    if (process.platform === 'win32') {
      await restrictWindowsAcl(tempPath);
    } else {
      await handle.chmod(0o600);
    }
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;

    await paths.assertSafe();
    await rename(tempPath, filePath);
    if (process.platform !== 'win32') {
      await chmod(filePath, 0o600);
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await unlink(tempPath).catch(() => undefined);
    if (error instanceof KeyhushError) throw error;
    throw new KeyStoreError(`Could not write the ${errorLabel}. Check permissions for ${paths.configDir}.`);
  }
}

/** Delete a regular file if it exists. Refuses to remove symlinks or folders. */
export async function removeRegularFileIfExists(paths: ConfigPaths, filePath: string): Promise<boolean> {
  if (!(await regularFileExists(paths, filePath))) return false;
  try {
    await unlink(filePath);
    return true;
  } catch {
    throw new KeyStoreError(`Could not remove ${filePath}. Check your permissions.`);
  }
}
