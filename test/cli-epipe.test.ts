import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runCliSubprocess(args: string[], closeStdout = false): Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    if (closeStdout) {
      // Close the read end immediately so the CLI writes to a broken pipe.
      child.stdout.destroy();
    } else {
      child.stdout.resume();
    }
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('CLI subprocess timed out'));
    }, 15_000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stderr });
    });
  });
}

test('a closed stdout pipe (EPIPE) exits 0 quietly without a stack trace', { skip: process.platform === 'win32' }, async () => {
  const result = await runCliSubprocess(['--help'], true);
  assert.equal(result.code, 0);
  assert.ok(!result.stderr.includes('unexpected error'), result.stderr);
  assert.ok(!result.stderr.includes('EPIPE'), result.stderr);
  assert.ok(!result.stderr.includes('    at '), result.stderr);
});

test('normal CLI output still exits 0', async () => {
  const result = await runCliSubprocess(['--version']);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, '');
});
