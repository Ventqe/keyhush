import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { BoxInput, canUseInputBox, createLineInput } from '../src/ui/input-box.js';
import { ReadlineInput } from '../src/ui/line-input.js';
import { PlainInput } from '../src/ui/plain-input.js';
import { createStyle, plainStyle } from '../src/ui/style.js';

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

test('canUseInputBox accepts raw-capable TTYs and rejects fallback terminals', () => {
  const ttyIn = new FakeTtyInput();
  const ttyOut = new FakeTtyOutput();
  assert.equal(canUseInputBox(ttyIn, ttyOut, {}), true);
  assert.equal(canUseInputBox(new PassThrough() as unknown as NodeJS.ReadStream, ttyOut, {}), false);
  assert.equal(canUseInputBox(ttyIn, new PassThrough() as unknown as NodeJS.WriteStream, {}), false);
  const noRaw = Object.assign(new EventEmitter(), { isTTY: true });
  assert.equal(canUseInputBox(noRaw, ttyOut, {}), false);
  assert.equal(canUseInputBox(ttyIn, ttyOut, { TERM: 'dumb' }), false);
  assert.equal(canUseInputBox(ttyIn, ttyOut, { KEYHUSH_PLAIN_INPUT: '1' }), false);
  assert.equal(canUseInputBox(ttyIn, ttyOut, { NO_COLOR: '1' }), false);
  assert.equal(canUseInputBox(ttyIn, ttyOut, { NO_COLOR: '' }), false);
  assert.equal(canUseInputBox(ttyIn, ttyOut, {}, { accessible: true }), false);
});

test('createLineInput falls back to plain readline and supports backslash multi-line input', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = '';
  output.on('data', (chunk: Buffer) => {
    written += chunk.toString();
  });

  const lineInput = createLineInput(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
    plainStyle,
  );
  assert.ok(lineInput instanceof ReadlineInput);
  assert.equal(lineInput.interactive, false);

  input.write('first line \\\nsecond line\n');
  assert.equal(await lineInput.next(), 'first line \nsecond line');
  input.write('plain line\n');
  assert.equal(await lineInput.next(), 'plain line');
  lineInput.close();
  assert.ok(!written.includes('\x1b['));
});

test('box input draws a rounded > box and supports Shift+Enter and trailing backslash', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const box = new BoxInput(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
    plainStyle,
  );

  const pending = box.next();
  assert.equal(box.interactive, true);
  assert.ok(output.text().includes('╭'));
  assert.ok(output.text().includes('╮'));
  assert.ok(output.text().includes('╰'));
  assert.ok(output.text().includes('╯'));
  assert.ok(output.text().includes('> '));
  assert.equal(input.isRaw, true);

  input.write('line one');
  input.write('\x1b[13;2u'); // Shift+Enter from a CSI u terminal
  input.write('line two ');
  input.write('\\\r'); // trailing backslash continues too
  input.write('line three');
  input.write('\r');

  assert.equal(await pending, 'line one\nline two \nline three');
  assert.ok(output.text().includes('> line one'));
  assert.ok(output.text().includes('  line two '));
  box.close();
  assert.equal(input.isRaw, false);
});

test('createLineInput picks the box on a TTY and Ctrl+C closes it cleanly', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const lineInput = createLineInput(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
    plainStyle,
  );
  assert.ok(lineInput instanceof BoxInput);

  const pending = lineInput.next();
  input.write('\x03');
  assert.equal(await pending, null);
  assert.equal(input.isRaw, false);
  lineInput.close();
});

test('createLineInput picks PlainInput for accessible mode and NO_COLOR, with no ANSI output', async () => {
  for (const [env, options] of [
    [{}, { accessible: true }],
    [{ NO_COLOR: '1' }, {}],
    [{ TERM: 'dumb' }, {}],
  ] as const) {
    const input = new FakeTtyInput();
    const output = new FakeTtyOutput();
    const lineInput = createLineInput(
      input as unknown as NodeJS.ReadStream,
      output as unknown as NodeJS.WriteStream,
      createStyle(output, env, 'hush'),
      env,
      options,
    );
    assert.ok(lineInput instanceof PlainInput);
    const pending = lineInput.next('> ');
    input.write('hi\r');
    assert.equal(await pending, 'hi');
    assert.ok(!output.text().includes('\x1b'));
    lineInput.close();
  }
});

test('BoxInput Tab completes commands and arguments, and shows suggestions when several match', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const box = new BoxInput(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
    plainStyle,
    { completion: { targets: ['openai:gpt-6-luna', 'groq:llama-5'] } },
  );

  const first = box.next();
  input.write('/the\t');
  input.write('con\t');
  assert.ok(output.text().includes('/theme contrast '));
  input.write('\r');
  assert.equal(await first, '/theme contrast ');

  const second = box.next();
  input.write('/compare openai:gpt\t| gro\t\r');
  assert.equal(await second, '/compare openai:gpt-6-luna | groq:llama-5 ');

  const third = box.next();
  input.write('/s\t');
  assert.ok(output.text().includes('/status'));
  assert.ok(output.text().includes('/swarm'));
  input.write('\x03');
  assert.equal(await third, null);
  box.close();
});

test('BoxInput turns bracketed paste on when it opens and off once on close', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const box = new BoxInput(input as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, plainStyle);

  const pending = box.next();
  assert.ok(output.text().includes('\x1b[?2004h'));
  input.write('\x03');
  assert.equal(await pending, null);
  box.close();
  box.close();
  assert.equal(output.text().split('\x1b[?2004l').length - 1, 1);
});

test('BoxInput inserts a bracketed multi-line paste with CR and CRLF, including split markers, and submits on final Enter', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const box = new BoxInput(input as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, plainStyle);

  const pending = box.next();
  input.write('\x1b[20');
  input.write('0~line one\r\nline two\rline three\x1b[20');
  input.write('1~');
  input.write('\r');
  assert.equal(await pending, 'line one\nline two\nline three');
  box.close();
});

test('BoxInput treats CR followed by more text in one chunk as a newline (Windows paste without markers)', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const box = new BoxInput(input as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, plainStyle);

  const first = box.next();
  input.write('line one\rline two\r\nline three\r');
  assert.equal(await first, 'line one\nline two\nline three');

  const second = box.next();
  input.write('one\rtwo');
  input.write('\r');
  assert.equal(await second, 'one\ntwo');
  box.close();
});

test('BoxInput inserts a large pasted chunk once with few redraw writes', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const box = new BoxInput(input as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, plainStyle);

  const payload = 'x'.repeat(20_000);
  const pending = box.next();
  const before = output.chunks.length;
  input.write(`\x1b[200~${payload}\x1b[201~`);
  const afterPaste = output.chunks.length;
  input.write('\r');
  assert.equal(await pending, payload);
  assert.ok(afterPaste - before <= 4, `paste caused ${afterPaste - before} writes`);
  assert.ok(output.chunks.length - before <= 12, `total writes ${output.chunks.length - before}`);
  box.close();
});

test('BoxInput keeps type-ahead during a reply hidden, never prints an unsent > draft, and delivers queued lines next', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const box = new BoxInput(input as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, plainStyle);

  const first = box.next();
  input.write('first\r');
  assert.equal(await first, 'first');
  const before = output.chunks.length;

  // No waiter is open now (as during a streaming reply).
  input.write('draft');
  input.write('\x1b[200~ignored paste\x1b[201~');
  input.write('\r');
  assert.equal(output.chunks.length, before, 'idle typing must not echo or redraw');
  assert.ok(!output.text().includes('> draft'));

  const second = box.next();
  assert.equal(await second, 'draft');
  assert.equal(output.text().split('> draft').length - 1, 1);
  assert.ok(!output.text().includes('ignored paste'));

  // Ctrl+C still reaches the interrupt handler while a reply is streaming.
  let interrupts = 0;
  box.onInterrupt(() => {
    interrupts++;
  });
  const third = box.next();
  input.write('third\r');
  assert.equal(await third, 'third');
  input.write('partial\x03');
  assert.equal(interrupts, 1);
  assert.ok(!output.text().includes('partial'));
  box.close();
});

test('BoxInput setStyle restyles a waiting box immediately', async () => {
  const input = new FakeTtyInput();
  const output = new FakeTtyOutput();
  const box = new BoxInput(input as unknown as NodeJS.ReadStream, output as unknown as NodeJS.WriteStream, plainStyle);

  const pending = box.next();
  const hue = createStyle({ isTTY: true }, {}, 'hush');
  box.setStyle(hue);
  assert.ok(output.text().includes('\x1b['));
  input.write('\x03');
  assert.equal(await pending, null);
  box.close();
});
