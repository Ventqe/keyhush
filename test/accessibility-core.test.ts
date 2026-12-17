import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACCESSIBLE_ENV,
  isDumbTerminal,
  parseAccessibleEnv,
  parseBooleanEnv,
  resolveAccessible,
} from '../src/accessibility.js';
import {
  createDefaultConfig,
  getAccessible,
  loadConfig,
  saveConfig,
  validateConfig,
  withAccessible,
} from '../src/config/config.js';
import { ConfigError } from '../src/errors.js';
import { renderBanner } from '../src/ui/banner.js';
import { createStyle, plainStyle } from '../src/ui/style.js';
import { resolveColumns, visibleWidth, wrapOutput, wrapText } from '../src/ui/wrap.js';
import { makeSafePaths } from './helpers.js';

test('boolean env parsing accepts common true and false words', () => {
  for (const value of ['1', 'true', 'TRUE', ' yes ', 'on']) {
    assert.equal(parseBooleanEnv(value), true, value);
    assert.equal(parseAccessibleEnv(value), true, value);
  }
  for (const value of ['0', 'false', 'No', ' off ']) {
    assert.equal(parseBooleanEnv(value), false, value);
    assert.equal(parseAccessibleEnv(value), false, value);
  }
  assert.equal(parseBooleanEnv(undefined), undefined);
  assert.equal(parseBooleanEnv('maybe'), undefined);
  assert.equal(isDumbTerminal({ TERM: 'dumb' }), true);
  assert.equal(isDumbTerminal({ TERM: 'xterm-256color' }), false);
  assert.equal(ACCESSIBLE_ENV, 'KEYHUSH_ACCESSIBLE');
});

test('accessible resolves flag over env over saved config over default', () => {
  assert.deepEqual(resolveAccessible(null, {}), { enabled: false, forced: false, source: 'default' });
  assert.deepEqual(resolveAccessible({ accessible: true }, {}), { enabled: true, forced: false, source: 'config' });
  assert.deepEqual(resolveAccessible({ accessible: true }, { KEYHUSH_ACCESSIBLE: '0' }), {
    enabled: false,
    forced: false,
    source: 'env',
  });
  assert.deepEqual(resolveAccessible({ accessible: false }, { KEYHUSH_ACCESSIBLE: '1' }), {
    enabled: true,
    forced: true,
    source: 'env',
  });
  assert.deepEqual(resolveAccessible(null, { KEYHUSH_ACCESSIBLE: '1' }, true), {
    enabled: true,
    forced: true,
    source: 'flag',
  });
  assert.deepEqual(resolveAccessible({ accessible: false }, { KEYHUSH_ACCESSIBLE: '0' }, true), {
    enabled: true,
    forced: true,
    source: 'flag',
  });
});

test('accessible setting validates and persists with config', async (t) => {
  const base = createDefaultConfig();
  assert.equal(getAccessible(base), false);
  assert.equal(base.accessible, false);
  const on = withAccessible(base, true);
  assert.equal(getAccessible(on), true);
  assert.equal(base.accessible, false);
  assert.equal(validateConfig(on).accessible, true);
  const without = { ...base } as Record<string, unknown>;
  delete without.accessible;
  assert.equal(validateConfig(without).accessible, undefined);
  assert.throws(
    () => validateConfig({ ...base, accessible: 'yes' }),
    (error: unknown) => error instanceof ConfigError && /accessibility/i.test(error.message),
  );

  const { paths } = await makeSafePaths(t);
  await saveConfig(paths, on);
  const loaded = await loadConfig(paths);
  assert.equal(loaded?.accessible, true);
  assert.equal(getAccessible(loaded ?? base), true);
});

test('contrast theme is bold, explicit background and foreground, and NO_COLOR/accessible disable ANSI', () => {
  const contrast = createStyle({ isTTY: true }, {}, 'contrast');
  assert.equal(contrast.theme, 'contrast');
  assert.equal(contrast.enabled, true);
  assert.equal(contrast.accessible, false);
  assert.ok(contrast.heading('Title').includes('1;30;47'));
  assert.ok(contrast.red('Error').includes('1;97;41'));
  assert.ok(contrast.teal('Accent').includes('1;97;44'));
  assert.notEqual(contrast.teal('x'), createStyle({ isTTY: true }, {}, 'hush').teal('x'));
  assert.ok(contrast.withTheme('hush').teal('x').includes('38;5;37'));

  for (const style of [
    createStyle({ isTTY: true }, { NO_COLOR: '1' }, 'contrast'),
    createStyle({ isTTY: true }, { NO_COLOR: '' }, 'contrast'),
    createStyle({ isTTY: true }, { TERM: 'dumb' }, 'contrast'),
    createStyle({ isTTY: true }, {}, 'contrast', { accessible: true }),
    contrast.withAccessible(true),
  ]) {
    assert.equal(style.enabled, false);
    for (const text of [
      style.bold('x'),
      style.red('x'),
      style.heading('x'),
      style.code('x'),
      style.link('x'),
      style.teal('x'),
    ]) {
      assert.ok(!text.includes('\x1b'), text);
    }
  }

  const accessible = createStyle({ isTTY: true }, {}, 'hush', { accessible: true });
  assert.equal(accessible.accessible, true);
  assert.ok(!accessible.teal('x').includes('\x1b'));
  assert.equal(accessible.withTheme('dark').accessible, true);
  assert.equal(accessible.withTheme('dark').enabled, false);
  const restored = accessible.withAccessible(false);
  assert.equal(restored.accessible, false);
  assert.equal(restored.enabled, true);
  assert.equal(restored.theme, 'hush');
});

test('banner is skipped in accessible mode and style accessible flag also skips it', () => {
  const options = { provider: 'openai' as const, model: 'gpt-6-luna', width: 80 };
  assert.equal(renderBanner(plainStyle, { ...options, accessible: true }), '');
  assert.equal(renderBanner(createStyle({ isTTY: true }, {}, 'hush', { accessible: true }), options), '');
  assert.match(renderBanner(plainStyle, options), /Welcome to keyhush/);
});

test('wrapText wraps to width, keeps newlines and breaks long words', () => {
  assert.deepEqual(wrapText('one two three four', 9), ['one two', 'three', 'four']);
  assert.deepEqual(wrapText('a\n\nb', 10), ['a', '', 'b']);
  assert.deepEqual(wrapText('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  assert.equal(wrapOutput('hello world', 5), 'hello\nworld');
  assert.deepEqual(wrapText('unchanged', 0), ['unchanged']);
  assert.equal(visibleWidth('\x1b[1;97;44mhello\x1b[0m'), 5);
  assert.equal(resolveColumns(120), 120);
  assert.equal(resolveColumns(5), 80);
  assert.equal(resolveColumns(undefined, 72), 72);
});
