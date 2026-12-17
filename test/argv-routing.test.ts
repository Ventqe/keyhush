import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, recoverConfigForInit } from '../src/app.js';
import { VERSION } from '../src/version.js';
import { makeSafePaths } from './helpers.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runCliProcess(args: readonly string[], configDir: string) {
  return spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
    cwd: projectRoot,
    env: { ...process.env, KEYHUSH_CONFIG_DIR: configDir },
    input: '',
    encoding: 'utf8',
    timeout: 20_000,
  });
}

test('parseCliArgs supports an end-of-options separator and only parses global flags before it', () => {
  assert.deepEqual(parseCliArgs(['--', '-1 + 1']), {
    accessible: false,
    skipScan: false,
    args: [],
    afterSeparator: ['-1 + 1'],
  });
  assert.deepEqual(parseCliArgs(['--accessible', '--', '--version']), {
    accessible: true,
    skipScan: false,
    args: [],
    afterSeparator: ['--version'],
  });
  assert.deepEqual(parseCliArgs(['logout']), {
    accessible: false,
    skipScan: false,
    args: ['logout'],
    afterSeparator: null,
  });
});

test('arguments after -- are one-shot prompt text, not commands, options or version checks', async (t) => {
  const { paths } = await makeSafePaths(t);

  const logoutPrompt = runCliProcess(['--', 'logout'], paths.configDir);
  assert.equal(logoutPrompt.status, 1);
  assert.equal(logoutPrompt.stdout, '');
  assert.match(logoutPrompt.stderr, /No provider is configured yet/);
  assert.ok(!logoutPrompt.stderr.includes('does not use an API key'));

  const negativePrompt = runCliProcess(['--', '-1 + 1'], paths.configDir);
  assert.equal(negativePrompt.status, 1);
  assert.match(negativePrompt.stderr, /No provider is configured yet/);
  assert.ok(!negativePrompt.stderr.includes('unknown option'));

  const flagPrompt = runCliProcess(['--', '--version'], paths.configDir);
  assert.equal(flagPrompt.status, 1);
  assert.ok(!flagPrompt.stdout.includes(`keyhush ${VERSION}`));
  assert.match(flagPrompt.stderr, /No provider is configured yet/);

  const laterVersion = runCliProcess(['hello', '--version'], paths.configDir);
  assert.equal(laterVersion.status, 1);
  assert.ok(!laterVersion.stdout.includes(`keyhush ${VERSION}`));
  assert.match(laterVersion.stderr, /No provider is configured yet/);

  const firstVersion = runCliProcess(['--version'], paths.configDir);
  assert.equal(firstVersion.status, 0);
  assert.equal(firstVersion.stdout.trim(), `keyhush ${VERSION}`);
});

test('a corrupt config warns in init recovery and does not block logout with a provider argument', async (t) => {
  const { paths } = await makeSafePaths(t);
  await mkdir(paths.configDir, { recursive: true });
  await writeFile(paths.configFile, '{not valid json', 'utf8');

  const recovered = await recoverConfigForInit(paths);
  assert.equal(recovered.existing, null);
  assert.ok(recovered.warning);
  assert.match(recovered.warning, /config file is not valid JSON/i);

  const logout = runCliProcess(['logout', 'ollama'], paths.configDir);
  assert.equal(logout.status, 0);
  assert.match(logout.stdout, /does not use an API key/);
  assert.ok(!logout.stdout.includes('not valid JSON'));
});
