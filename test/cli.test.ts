import assert from 'node:assert/strict';
import test from 'node:test';
import { helpText, runCli } from '../src/app.js';

test('help documents pipe mode, version 0.4.0 and the new chat commands', () => {
  const text = helpText();
  assert.match(text, /keyhush v0\.4\.0/);
  assert.match(text, /git diff \| keyhush "review this"/);
  assert.match(text, /echo "explain this" \| keyhush/);
  assert.match(text, /Exit codes: 0 success, 1 error, 2 nothing to send/);
  assert.match(text, /spinner goes to stderr only when stdout is a terminal/i);
  assert.match(text, /KEYHUSH\.md/);
  assert.match(text, /\/compare, \/duo, \/swarm, \/undo, \/memory, \/image and \/cost/);
  assert.match(text, /\/compare \[question\]/);
  assert.match(text, /\/duo <task>/);
  assert.match(text, /\/swarm <task>/);
  assert.match(text, /\/undo/);
  assert.match(text, /keyhush serve --lan/);
});

test('unknown options exit with code 2 and a clear message', async () => {
  let stderr = '';
  const original = process.stderr.write;
  process.stderr.write = ((
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
    callback?: (error?: Error | null) => void,
  ): boolean => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    const cb = typeof encodingOrCallback === 'function' ? encodingOrCallback : callback;
    if (cb) cb(null);
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = await runCli(['--bogus']);
    assert.equal(code, 2);
  } finally {
    process.stderr.write = original;
  }
  assert.match(stderr, /error: unknown option: --bogus/);
  assert.match(stderr, /Pipe \/ one-shot mode/);
});
