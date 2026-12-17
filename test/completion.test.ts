import assert from 'node:assert/strict';
import test from 'node:test';
import { SLASH_COMMANDS, getCompletion } from '../src/ui/completion.js';

test('completes slash commands and lists suggestions when several match', () => {
  assert.ok(SLASH_COMMANDS.includes('/undo'));
  assert.ok(SLASH_COMMANDS.includes('/a11y'));
  assert.ok(SLASH_COMMANDS.includes('/swarm'));

  const unique = getCompletion('/he', 3);
  assert.equal(unique.matched, true);
  assert.equal(unique.line, '/help ');
  assert.equal(unique.cursor, 6);
  assert.deepEqual(unique.suggestions, ['/help']);

  const partial = getCompletion('/the', 4);
  assert.equal(partial.line, '/theme ');
  assert.equal(partial.cursor, 7);

  const many = getCompletion('/s', 2);
  assert.equal(many.matched, true);
  assert.equal(many.line, '/s');
  assert.equal(many.cursor, 2);
  assert.deepEqual(many.suggestions, ['/status', '/swarm']);

  const undo = getCompletion('/un', 3);
  assert.equal(undo.line, '/undo ');
  assert.equal(undo.cursor, 6);

  const none = getCompletion('/zzz', 4);
  assert.equal(none.matched, false);
  assert.deepEqual(none.suggestions, []);
  assert.equal(none.line, '/zzz');

  const prose = getCompletion('hello', 5);
  assert.equal(prose.matched, false);
  assert.deepEqual(prose.suggestions, []);
});

test('completes command arguments for theme, provider, a11y, memory, models and cost', () => {
  assert.equal(getCompletion('/theme con', 10).line, '/theme contrast ');
  assert.equal(getCompletion('/theme con', 10).cursor, 16);

  const themes = getCompletion('/theme ', 7);
  assert.equal(themes.matched, true);
  assert.deepEqual(themes.suggestions, ['contrast', 'dark', 'hush', 'light', 'plain']);

  assert.equal(getCompletion('/provider anth', 14).line, '/provider anthropic ');
  assert.equal(getCompletion('/provider gro', 13).line, '/provider groq ');

  const a11yMany = getCompletion('/a11y o', 7);
  assert.equal(a11yMany.matched, true);
  assert.deepEqual(a11yMany.suggestions, ['off', 'on']);
  assert.equal(getCompletion('/a11y of', 8).line, '/a11y off ');
  assert.equal(getCompletion('/a11y on', 8).line, '/a11y on ');

  assert.equal(getCompletion('/memory ini', 11).line, '/memory init ');
  assert.equal(getCompletion('/models al', 10).line, '/models all ');
  assert.equal(getCompletion('/cost ca', 8).line, '/cost cap ');
  assert.equal(getCompletion('/cost cap of', 12).line, '/cost cap off ');
  assert.equal(getCompletion('/cost cap off ', 14).matched, false);
  assert.equal(getCompletion('/theme nonesuch', 15).matched, false);
});

test('completes configured model targets for compare, duo, swarm and model separators', () => {
  const context = {
    targets: ['openai:gpt-6-luna', 'anthropic:claude-5', 'groq:llama-5'],
  };

  const compareAll = getCompletion('/compare ', 9, context);
  assert.equal(compareAll.matched, true);
  assert.deepEqual(compareAll.suggestions, [
    'anthropic:claude-5',
    'groq:llama-5',
    'openai:gpt-6-luna',
  ]);

  const compareOne = getCompletion('/compare openai:gpt', 18, context);
  assert.equal(compareOne.line, '/compare openai:gpt-6-luna ');
  assert.equal(compareOne.suggestions.length, 1);

  const comparePipe = getCompletion('/compare openai:gpt-6-luna | anth', 33, context);
  assert.equal(comparePipe.line, '/compare openai:gpt-6-luna | anthropic:claude-5 ');
  assert.ok(comparePipe.cursor > 33);

  const duoPipe = getCompletion('/duo writer | gro', 17, context);
  assert.equal(duoPipe.line, '/duo writer | groq:llama-5 ');

  const swarmComma = getCompletion('/swarm openai:gpt-6-luna, anth', 27, context);
  assert.equal(swarmComma.line, '/swarm openai:gpt-6-luna, anthropic:claude-5 ');

  const swarmArrow = getCompletion('/swarm openai:gpt-6-luna -> gro', 29, context);
  assert.equal(swarmArrow.line, '/swarm openai:gpt-6-luna -> groq:llama-5 ');

  const afterArrow = getCompletion('/swarm openai:gpt-6-luna -> ', 29, context);
  assert.equal(afterArrow.matched, true);
  assert.equal(afterArrow.suggestions.length, 3);

  const modelTarget = getCompletion('/model groq:ll', 15, context);
  assert.equal(modelTarget.line, '/model groq:llama-5 ');

  const noTargets = getCompletion('/compare openai:gpt', 18, {});
  assert.equal(noTargets.matched, false);
});
