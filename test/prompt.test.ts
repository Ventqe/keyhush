import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { CancelledError, TerminalPrompter } from '../src/ui/prompt.js';
import { plainStyle } from '../src/ui/style.js';

class FakeTtyInput extends PassThrough {
  isTTY = true;
  isRaw = false;

  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    return this;
  }
}

class FakeTtyOutput extends EventEmitter {
  isTTY = true;
  chunks: string[] = [];

  write(text: string): boolean {
    this.chunks.push(text);
    return true;
  }

  text(): string {
    return this.chunks.join('');
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('askSecret skips escape sequences and paste markers split across chunks', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const prompter = new TerminalPrompter(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
    plainStyle,
  );

  const pending = prompter.askSecret('Key: ');
  input.write('abc\x1b');
  await tick();
  input.write('[Ddef');
  await tick();
  input.write('\x1b[20');
  await tick();
  input.write('0~ghi\x1b[201~');
  await tick();
  input.write('\r');
  assert.equal(await pending, 'abcdefghi');
  assert.ok(output.text().includes('Key: '));
  assert.equal((output.text().match(/\*/g) ?? []).length, 9);
  assert.equal(input.isRaw, false);
});

test('askSecret still cancels on Ctrl+C after a split escape sequence', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const prompter = new TerminalPrompter(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
    plainStyle,
  );

  const pending = prompter.askSecret('Key: ');
  input.write('\x1b');
  await tick();
  input.write('\x03');
  await assert.rejects(pending, (error: unknown) => error instanceof CancelledError);
  assert.equal(input.isRaw, false);
});
