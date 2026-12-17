import assert from 'node:assert/strict';
import test from 'node:test';
import { renderBanner } from '../src/ui/banner.js';
import { createStyle, plainStyle } from '../src/ui/style.js';

test('welcome banner shows the hush mascot, welcome line, header and help hint', () => {
  const plain = renderBanner(plainStyle, { provider: 'openai', model: 'gpt-6-luna', width: 80 });
  assert.ok(plain.includes('* Welcome to keyhush!'));
  assert.ok(plain.includes('╭'));
  assert.ok(plain.includes('hush'));
  assert.ok(plain.includes('OpenAI'));
  assert.ok(plain.includes('gpt-6-luna'));
  assert.ok(plain.includes('/help'));
  assert.ok(plain.includes('/theme'));
  assert.ok(plain.includes('/exit'));
  assert.ok(!plain.includes('\x1b['));
});

test('banner uses hush teal and respects NO_COLOR and narrow terminals', () => {
  const colored = renderBanner(createStyle({ isTTY: true }, {}, 'hush'), {
    provider: 'openai',
    model: 'gpt-6-luna',
    width: 100,
  });
  assert.ok(colored.includes('\x1b[38;5;37m'));

  const noColor = renderBanner(createStyle({ isTTY: true }, { NO_COLOR: '1' }, 'hush'), {
    provider: 'openai',
    model: 'gpt-6-luna',
    width: 100,
  });
  assert.ok(!noColor.includes('\x1b['));
  assert.ok(noColor.includes('Welcome to keyhush!'));

  const narrow = renderBanner(plainStyle, { provider: 'ollama', model: null, width: 40 });
  assert.ok(narrow.includes('Ollama (local)'));
  assert.ok(narrow.includes('(no model selected)'));
  assert.ok(narrow.includes('/help'));
  assert.ok(narrow.includes('/theme'));
  assert.ok(!narrow.includes('/exit'));
});
