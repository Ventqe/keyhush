import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  createDefaultConfig,
  getTheme,
  loadConfig,
  saveConfig,
  validateConfig,
  withTheme,
} from '../src/config/config.js';
import { ConfigError } from '../src/errors.js';
import { ReadlineInput } from '../src/ui/line-input.js';
import { THEME_NAMES, createStyle, isThemeName, parseThemeName } from '../src/ui/style.js';
import { makeSafePaths } from './helpers.js';

test('theme names, aliases and labels are clear', () => {
  assert.deepEqual([...THEME_NAMES], ['hush', 'dark', 'light', 'plain', 'contrast']);
  assert.equal(parseThemeName('contrast'), 'contrast');
  assert.equal(parseThemeName('High-Contrast'), 'contrast');
  assert.equal(isThemeName('hush'), true);
  assert.equal(isThemeName('neon'), false);
  assert.equal(parseThemeName('  DARK '), 'dark');
  assert.equal(parseThemeName('default'), 'hush');
  assert.equal(parseThemeName('teal'), 'hush');
  assert.equal(parseThemeName('no-colour'), 'plain');
  assert.equal(parseThemeName('none'), 'plain');
  assert.equal(parseThemeName('mystery'), null);
});

test('default style is hush teal; dark, light and plain differ and plain disables ANSI', () => {
  const hush = createStyle({ isTTY: true }, {}, 'hush');
  assert.equal(hush.theme, 'hush');
  assert.equal(hush.enabled, true);
  assert.ok(hush.teal('x').includes('\x1b[38;5;37m'));
  assert.ok(hush.cyan('x').includes('\x1b[38;5;37m'));
  assert.ok(hush.heading('x').includes('\x1b[1;38;5;37m'));

  const defaultStyle = createStyle({ isTTY: true }, {});
  assert.equal(defaultStyle.theme, 'hush');
  assert.ok(defaultStyle.teal('x').includes('38;5;37'));

  const dark = hush.withTheme('dark');
  assert.equal(dark.theme, 'dark');
  assert.equal(dark.enabled, true);
  assert.ok(dark.teal('x').includes('38;5;39'));
  assert.notEqual(dark.teal('x'), hush.teal('x'));

  const light = hush.withTheme('light');
  assert.equal(light.theme, 'light');
  assert.equal(light.enabled, true);
  assert.ok(light.teal('x').includes('38;5;24'));

  const plain = hush.withTheme('plain');
  assert.equal(plain.theme, 'plain');
  assert.equal(plain.enabled, false);
  assert.equal(plain.teal('x'), 'x');
  assert.equal(plain.bold('x'), 'x');
  assert.ok(!plain.heading('x').includes('\x1b'));
});

test('NO_COLOR, TERM=dumb and non-TTY output disable all styling', () => {
  for (const style of [
    createStyle({ isTTY: true }, { NO_COLOR: '1' }, 'hush'),
    createStyle({ isTTY: true }, { NO_COLOR: '' }, 'hush'),
    createStyle({ isTTY: true }, { TERM: 'dumb' }, 'hush'),
    createStyle({ isTTY: false }, {}, 'hush'),
  ]) {
    assert.equal(style.enabled, false);
    assert.equal(style.teal('teal'), 'teal');
    assert.equal(style.heading('head'), 'head');
    assert.ok(!style.red('err').includes('\x1b'));
  }
});

test('ReadlineInput setStyle applies a new theme without replacing the input', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = '';
  output.on('data', (chunk: Buffer) => {
    written += chunk.toString();
  });

  const readline = new ReadlineInput(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
    createStyle({ isTTY: true }, {}, 'hush'),
  );
  const dark = createStyle({ isTTY: true }, {}, 'dark');
  readline.setStyle(dark);
  readline.setStyle(createStyle({ isTTY: true }, {}, 'plain'));
  input.write('still here\n');
  assert.equal(await readline.next(), 'still here');
  readline.close();
  assert.ok(!written.includes('\x1b['));
});

test('theme config defaults to hush, validates names, and saves with the config', async (t) => {
  const base = createDefaultConfig();
  assert.equal(getTheme(base), 'hush');
  assert.equal(base.theme, undefined);

  const dark = withTheme(base, 'dark');
  assert.equal(dark.theme, 'dark');
  assert.equal(base.theme, undefined);
  assert.equal(getTheme(validateConfig(dark)), 'dark');
  assert.equal(validateConfig(base).theme, undefined);
  assert.throws(
    () => validateConfig({ ...base, theme: 'neon' }),
    (error: unknown) => error instanceof ConfigError && /unknown theme/i.test(error.message),
  );

  const { paths } = await makeSafePaths(t);
  await saveConfig(paths, dark);
  const loaded = await loadConfig(paths);
  assert.equal(loaded?.theme, 'dark');
  assert.equal(getTheme(loaded ?? base), 'dark');
});
