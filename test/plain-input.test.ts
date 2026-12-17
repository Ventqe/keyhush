import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { PlainInput } from '../src/ui/plain-input.js';

class FakeTtyInput extends PassThrough {
  isTTY = true;
  isRaw = false;
  rawCalls: boolean[] = [];

  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    this.rawCalls.push(mode);
    return this;
  }
}

class FakeTtyOutput extends EventEmitter {
  isTTY = true;
  columns = 80;
  chunks: string[] = [];

  write(text: string): boolean {
    this.chunks.push(text);
    return true;
  }

  text(): string {
    return this.chunks.join('');
  }
}

function makePlain(options: { prompt?: string; completion?: { targets?: readonly string[] } } = {}) {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const plain = new PlainInput(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
    options,
  );
  return { input, output, plain };
}

test('PlainInput echoes plain text, handles Enter, backspace and multiline without ANSI', async () => {
  const { input, output, plain } = makePlain();
  assert.equal(plain.interactive, true);

  const first = plain.next('> ');
  assert.equal(input.isRaw, true);
  input.write('abc');
  input.write('\x7f');
  input.write('d\r');
  assert.equal(await first, 'abd');

  const second = plain.next('\x1b[32m>\x1b[0m ');
  input.write('line one \\\r');
  await new Promise((resolve) => setImmediate(resolve));
  input.write('line two\r');
  assert.equal(await second, 'line one \nline two');

  // Arrow keys and other escape sequences are ignored, and never echoed.
  const third = plain.next('> ');
  input.write('\x1b[A');
  input.write('ok\n');
  assert.equal(await third, 'ok');

  const text = output.text();
  assert.ok(!text.includes('\x1b'), 'PlainInput must not emit ANSI escape codes');
  assert.ok(text.includes('\b \b'));
  assert.ok(text.includes('> abc\b \bd\n'));
  assert.ok(text.includes('> ok\n'));
  assert.ok(text.includes('  ... line two\n'));

  plain.close();
  assert.equal(input.isRaw, false);
});

test('PlainInput Tab completes a unique slash command and prints suggestions for several matches', async () => {
  const { input, output, plain } = makePlain({ prompt: '> ' });

  const first = plain.next();
  input.write('/the\t');
  assert.ok(output.text().includes('/theme '));
  input.write('\r');
  assert.equal(await first, '/theme ');

  const second = plain.next();
  input.write('/\t');
  const shown = output.text();
  assert.ok(shown.includes('\n  /help\n'));
  assert.ok(shown.includes('\n  /undo\n'));
  assert.ok(shown.includes('\n> /'));
  input.write('help\r');
  assert.equal(await second, '/help');

  const third = plain.next();
  input.write('/a11y of\t\r');
  assert.equal(await third, '/a11y off ');

  const text = output.text();
  assert.ok(!text.includes('\x1b'), 'PlainInput completion must not emit ANSI');
  plain.close();
});

test('PlainInput Tab completes configured model targets after separators', async () => {
  const { input, plain } = makePlain({
    prompt: '> ',
    completion: { targets: ['openai:gpt-6-luna', 'groq:llama-5'] },
  });
  const pending = plain.next();
  input.write('/compare openai:gpt\t');
  input.write('| gro\t\r');
  assert.equal(await pending, '/compare openai:gpt-6-luna | groq:llama-5 ');
  plain.close();
});

test('PlainInput Ctrl+C calls the interrupt handler without closing, and closes when no handler exists', async () => {
  const { input, output, plain } = makePlain({ prompt: '> ' });
  let interrupts = 0;
  plain.onInterrupt(() => {
    interrupts++;
  });

  const pending = plain.next();
  input.write('\x03');
  assert.equal(interrupts, 1);
  assert.equal(input.isRaw, true);
  // The next reply still works because Ctrl+C did not close the input.
  input.write('still here\r');
  assert.equal(await pending, 'still here');
  assert.ok(!output.text().includes('\x1b'));

  const noHandler = makePlain({ prompt: '> ' });
  const waiting = noHandler.plain.next();
  noHandler.input.write('\x03');
  assert.equal(await waiting, null);
  assert.equal(noHandler.input.isRaw, false);
  assert.ok(!noHandler.output.text().includes('\x1b'));
  noHandler.plain.close();
  plain.close();
});

test('PlainInput queues complete lines typed while no prompt is waiting without echoing', async () => {
  const { input, output, plain } = makePlain({ prompt: '> ' });
  let interrupts = 0;
  plain.onInterrupt(() => {
    interrupts++;
  });

  // No next() is pending, as happens while a reply is streaming.
  input.write('first queued\r');
  input.write('seconx\x7fd\r');
  input.write('dropped\x03');
  assert.equal(interrupts, 1);
  assert.equal(output.text(), '', 'typing during a reply must not echo or draw');

  const first = plain.next('> ');
  assert.equal(await first, 'first queued');
  const second = plain.next('> ');
  assert.equal(await second, 'second');

  // Normal input still works after the queue is empty.
  const third = plain.next('> ');
  input.write('live\r');
  assert.equal(await third, 'live');
  assert.ok(output.text().includes('> live\n'));
  assert.ok(!output.text().includes('first queued'));
  assert.ok(!output.text().includes('second'));
  assert.ok(!output.text().includes('dropped'));
  assert.ok(!output.text().includes('\x1b'));
  plain.close();
});

test('PlainInput Ctrl+D exits on an empty line and is ignored when text is present', async () => {
  const { input, plain } = makePlain({ prompt: '> ' });
  const pending = plain.next();
  input.write('abc');
  input.write('\x04');
  input.write('d\r');
  assert.equal(await pending, 'abcd');

  const empty = plain.next();
  input.write('\x04');
  assert.equal(await empty, null);
  plain.close();
});
