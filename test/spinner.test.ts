import assert from 'node:assert/strict';
import test from 'node:test';
import { Spinner, SPINNER_FRAMES, SPINNER_WORDS, pickSpinnerWord } from '../src/ui/spinner.js';
import { createStyle, plainStyle } from '../src/ui/style.js';

test('spinner word list has the requested words and picks one per request', () => {
  assert.deepEqual(
    [...SPINNER_WORDS],
    [
      'Simmering…',
      'Cooking…',
      'Thinking…',
      'Brewing…',
      'Hushing…',
      'Marinating…',
      'Whipping something up…',
      'Percolating…',
    ],
  );

  const picked = SPINNER_WORDS.map((_word, index) => pickSpinnerWord(() => (index + 0.5) / SPINNER_WORDS.length));
  assert.deepEqual(picked, [...SPINNER_WORDS]);
  assert.equal(pickSpinnerWord(() => 0), 'Simmering…');
  assert.equal(pickSpinnerWord(() => 1), 'Percolating…');
  assert.equal(pickSpinnerWord(() => -5), 'Simmering…');
  assert.equal(pickSpinnerWord(() => Number.NaN), 'Simmering…');
});

test('spinner animates frames, stops cleanly and clears its timer', () => {
  const writes: string[] = [];
  const ticks: Array<() => void> = [];
  let cleared: unknown = null;
  const handle = { id: 1 };
  const spinner = new Spinner({
    out: (text) => writes.push(text),
    enabled: true,
    style: plainStyle,
    random: () => 0,
    intervalMs: 120,
    setIntervalFn: (callback, ms) => {
      assert.equal(ms, 120);
      ticks.push(callback);
      return handle;
    },
    clearIntervalFn: (value) => {
      cleared = value;
    },
  });

  assert.equal(spinner.word, 'Simmering…');
  assert.equal(spinner.running, false);
  spinner.start();
  assert.equal(spinner.running, true);
  assert.equal(writes.length, 1);
  assert.ok(writes[0]?.includes(SPINNER_FRAMES[0] ?? ''));
  assert.ok(writes[0]?.includes('Simmering…'));

  ticks[0]?.();
  assert.equal(writes.length, 2);
  assert.ok(writes[1]?.includes(SPINNER_FRAMES[1] ?? ''));

  spinner.stop();
  assert.equal(spinner.running, false);
  assert.equal(cleared, handle);
  assert.equal(writes.at(-1), '\r\x1b[2K');

  ticks[0]?.();
  assert.equal(writes.length, 3);
  spinner.stop();
  assert.equal(writes.length, 3);
});

test('plain theme style does not disable an interactive spinner; accessible mode does', () => {
  const plainTheme = createStyle({ isTTY: true }, {}, 'plain');
  assert.equal(plainTheme.enabled, false);

  const writes: string[] = [];
  const spinner = new Spinner({
    out: (text) => writes.push(text),
    enabled: true,
    style: plainTheme,
    random: () => 0,
    setIntervalFn: () => 1,
    clearIntervalFn: () => undefined,
  });
  spinner.start();
  assert.equal(spinner.running, true);
  assert.equal(writes.length, 1);
  assert.ok(writes[0]?.includes('Simmering…'));
  spinner.stop();

  const accessibleWrites: string[] = [];
  const accessible = new Spinner({
    out: (text) => accessibleWrites.push(text),
    enabled: true,
    accessible: true,
    style: plainTheme,
    setIntervalFn: () => {
      assert.fail('accessible spinner must not start a timer');
    },
    clearIntervalFn: () => undefined,
  });
  accessible.start();
  assert.equal(accessible.running, false);
  assert.deepEqual(accessibleWrites, []);
});

test('spinner stays silent and sets no timer when disabled (non-TTY or NO_COLOR)', () => {
  const writes: string[] = [];
  let timerSet = false;
  const spinner = new Spinner({
    out: (text) => writes.push(text),
    enabled: false,
    style: plainStyle,
    setIntervalFn: () => {
      timerSet = true;
      return 1;
    },
    clearIntervalFn: () => undefined,
  });

  spinner.start();
  assert.equal(spinner.running, false);
  assert.equal(timerSet, false);
  spinner.stop();
  assert.deepEqual(writes, []);
});
