import assert from 'node:assert/strict';
import { mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  findGitRoot,
  getConfigDir,
  getOsConfigBase,
  isPathInside,
  resolveConfigPaths,
} from '../src/config/paths.js';
import { ConfigSecurityError } from '../src/errors.js';
import { makeTempDir } from './helpers.js';

test('getOsConfigBase follows each OS convention', () => {
  assert.equal(
    getOsConfigBase({ platform: 'linux', env: {}, homeDir: '/home/sam' }),
    '/home/sam/.config',
  );
  assert.equal(
    getOsConfigBase({ platform: 'linux', env: { XDG_CONFIG_HOME: '/data/xdg' }, homeDir: '/home/sam' }),
    '/data/xdg',
  );
  assert.equal(
    getOsConfigBase({ platform: 'darwin', env: {}, homeDir: '/Users/sam' }),
    '/Users/sam/Library/Application Support',
  );
  assert.equal(
    getOsConfigBase({ platform: 'win32', env: { APPDATA: 'C:\\Users\\sam\\AppData\\Roaming' }, homeDir: 'C:\\Users\\sam' }),
    'C:\\Users\\sam\\AppData\\Roaming',
  );
});

test('getConfigDir uses the OS folder or a resolved KEYHUSH_CONFIG_DIR override', () => {
  assert.equal(
    getConfigDir({ platform: 'linux', env: { XDG_CONFIG_HOME: '/data/xdg' }, homeDir: '/home/sam', cwd: '/home/sam' }),
    path.join('/data/xdg', 'keyhush'),
  );
  assert.equal(
    getConfigDir({
      platform: 'linux',
      env: { KEYHUSH_CONFIG_DIR: 'my-config' },
      homeDir: '/home/sam',
      cwd: '/home/sam/project',
    }),
    path.resolve('/home/sam/project/my-config'),
  );
});

test('isPathInside handles same path, children and siblings', () => {
  assert.equal(isPathInside('/repo/keyhush', '/repo'), true);
  assert.equal(isPathInside('/repo', '/repo'), true);
  assert.equal(isPathInside('/repo-two/keyhush', '/repo'), false);
  assert.equal(isPathInside('/home/sam/.config/keyhush', '/home/sam'), true);
});

test('resolveConfigPaths rejects a config folder inside a Git repo', async (t) => {
  const base = await makeTempDir(t);
  const repo = path.join(base, 'repo');
  await mkdir(path.join(repo, '.git'), { recursive: true });
  assert.equal(findGitRoot(repo), repo);

  await assert.rejects(
    () =>
      resolveConfigPaths({
        cwd: path.join(repo),
        env: { KEYHUSH_CONFIG_DIR: path.join(repo, '.keyhush') },
        homeDir: base,
      }),
    (error: unknown) =>
      error instanceof ConfigSecurityError &&
      /inside a project or Git repository/.test(error.message) &&
      /KEYHUSH_CONFIG_DIR=\/outside\/repo/.test(error.hint ?? ''),
  );
});

test('resolveConfigPaths finds a Git root from a subfolder and still rejects', async (t) => {
  const base = await makeTempDir(t);
  const repo = path.join(base, 'repo');
  const sub = path.join(repo, 'packages', 'app');
  await mkdir(path.join(repo, '.git'), { recursive: true });
  await mkdir(sub, { recursive: true });

  await assert.rejects(
    () =>
      resolveConfigPaths({
        cwd: sub,
        env: { KEYHUSH_CONFIG_DIR: path.join(repo, 'secrets-here') },
        homeDir: base,
      }),
    ConfigSecurityError,
  );
});

test('resolveConfigPaths rejects a config folder that is the package folder itself', async (t) => {
  const base = await makeTempDir(t);
  const pkg = path.join(base, 'pkg');
  const cwd = path.join(base, 'elsewhere');
  await mkdir(pkg, { recursive: true });
  await mkdir(cwd, { recursive: true });

  await assert.rejects(
    () =>
      resolveConfigPaths({
        cwd,
        packageRoot: pkg,
        env: { KEYHUSH_CONFIG_DIR: path.join(pkg, 'config') },
        homeDir: base,
      }),
    ConfigSecurityError,
  );
});

test('resolveConfigPaths rejects a symlinked config folder that points into a repo', async (t) => {
  if (process.platform === 'win32') return;
  const base = await makeTempDir(t);
  const repo = path.join(base, 'repo');
  const inside = path.join(repo, 'captured');
  await mkdir(path.join(repo, '.git'), { recursive: true });
  await mkdir(inside, { recursive: true });
  const link = path.join(base, 'looks-safe');
  await symlink(inside, link);

  await assert.rejects(
    () =>
      resolveConfigPaths({
        cwd: repo,
        env: { KEYHUSH_CONFIG_DIR: link },
        homeDir: base,
        packageRoot: path.join(base, 'pkg'),
      }),
    ConfigSecurityError,
  );
});

test('resolveConfigPaths accepts a folder outside the repo', async (t) => {
  const base = await makeTempDir(t);
  const repo = path.join(base, 'repo');
  await mkdir(path.join(repo, '.git'), { recursive: true });

  const paths = await resolveConfigPaths({
    cwd: repo,
    env: { KEYHUSH_CONFIG_DIR: path.join(base, 'outside') },
    homeDir: base,
    packageRoot: path.join(base, 'pkg'),
  });
  assert.equal(paths.configDir, path.join(base, 'outside'));
  assert.equal(paths.configFile, path.join(base, 'outside', 'config.json'));
  assert.equal(paths.credentialsFile, path.join(base, 'outside', 'credentials.json'));
  await paths.assertSafe();
});

test('a non-repo working folder may contain the OS config folder (for example running from home)', async (t) => {
  const base = await makeTempDir(t);
  const home = path.join(base, 'home');
  await mkdir(home, { recursive: true });
  const xdg = path.join(home, '.config');
  const paths = await resolveConfigPaths({
    cwd: home,
    env: { XDG_CONFIG_HOME: xdg },
    homeDir: home,
    platform: 'linux',
    packageRoot: path.join(base, 'pkg'),
  });
  assert.equal(paths.configDir, path.join(xdg, 'keyhush'));
});

test('the default OS config folder is exempt from a Git repo rooted at the home folder', async (t) => {
  const base = await makeTempDir(t);
  const home = path.join(base, 'home');
  const project = path.join(home, 'projects', 'app');
  await mkdir(path.join(home, '.git'), { recursive: true });
  await mkdir(project, { recursive: true });

  const paths = await resolveConfigPaths({
    cwd: project,
    env: {},
    homeDir: home,
    platform: 'linux',
    packageRoot: path.join(base, 'pkg'),
  });
  assert.equal(paths.configDir, path.join(home, '.config', 'keyhush'));
  await paths.assertSafe();
});

test('an explicit KEYHUSH_CONFIG_DIR inside a home Git repo is still refused with an example', async (t) => {
  const base = await makeTempDir(t);
  const home = path.join(base, 'home');
  await mkdir(path.join(home, '.git'), { recursive: true });

  await assert.rejects(
    () =>
      resolveConfigPaths({
        cwd: home,
        env: { KEYHUSH_CONFIG_DIR: path.join(home, '.keyhush') },
        homeDir: home,
        platform: 'linux',
        packageRoot: path.join(base, 'pkg'),
      }),
    (error: unknown) =>
      error instanceof ConfigSecurityError && /KEYHUSH_CONFIG_DIR=\/outside\/repo/.test(error.hint ?? ''),
  );
});
