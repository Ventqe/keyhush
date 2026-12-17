import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultConfig } from '../src/config/config.js';
import { KeyhushError } from '../src/errors.js';
import {
  checkerPrompt,
  collapseReply,
  configuredTargets,
  formatDuration,
  formatModelTarget,
  mergerPrompt,
  parseCompareInput,
  parseDuoInput,
  parseModelList,
  parseModelTarget,
  parseSwarmInput,
  type ModelTarget,
} from '../src/multimodel.js';

test('parseModelTarget handles qualified targets, aliases, colons in model IDs and unqualified IDs', () => {
  assert.deepEqual(parseModelTarget('groq:openai/gpt-oss-120b', 'openai'), {
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
  });
  assert.deepEqual(parseModelTarget('openrouter:meta-llama/llama-3.3-70b-instruct:free', 'openai'), {
    provider: 'openrouter',
    model: 'meta-llama/llama-3.3-70b-instruct:free',
  });
  assert.deepEqual(parseModelTarget('ollama:qwen3:8b', 'openai'), {
    provider: 'ollama',
    model: 'qwen3:8b',
  });
  assert.deepEqual(parseModelTarget('claude:claude-haiku-5-5', 'openai'), {
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
  });
  assert.deepEqual(parseModelTarget('  google:gemini-3.5-flash-lite  ', 'openai'), {
    provider: 'gemini',
    model: 'gemini-3.5-flash-lite',
  });
  assert.deepEqual(parseModelTarget('modelA', 'groq'), { provider: 'groq', model: 'modelA' });
  assert.deepEqual(parseModelTarget('qwen3:8b', 'ollama'), { provider: 'ollama', model: 'qwen3:8b' });
  assert.deepEqual(parseModelTarget('"gpt-6-luna"', 'openai'), { provider: 'openai', model: 'gpt-6-luna' });
  assert.deepEqual(parseModelTarget("groq:'openai/gpt-oss-120b'", 'openai'), {
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
  });
  assert.equal(formatModelTarget({ provider: 'groq', model: 'openai/gpt-oss-120b' }), 'groq:openai/gpt-oss-120b');
});

test('parseModelTarget rejects empty, missing model IDs, control characters and long IDs', () => {
  assert.throws(() => parseModelTarget('   ', 'openai'), KeyhushError);
  assert.throws(() => parseModelTarget('groq:   ', 'openai'), /missing after groq/i);
  assert.throws(() => parseModelTarget('model\nother', 'openai'), KeyhushError);
  assert.throws(() => parseModelTarget('gpt 6', 'openai'), /spaces/i);
  assert.throws(() => parseModelTarget('"gpt 6"', 'openai'), /spaces/i);
  assert.throws(() => parseModelTarget('groq:bad model', 'openai'), /spaces/i);
  assert.throws(() => parseModelTarget('a'.repeat(301), 'openai'), /too long/i);
});

test('parseModelList splits on pipes or commas and rejects empty parts', () => {
  const targets = parseModelList('groq:openai/gpt-oss-120b, openrouter:meta-llama/llama-3.3-70b-instruct', 'openai');
  assert.deepEqual(targets, [
    { provider: 'groq', model: 'openai/gpt-oss-120b' },
    { provider: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct' },
  ]);
  assert.deepEqual(parseModelList('modelA | modelB', 'groq'), [
    { provider: 'groq', model: 'modelA' },
    { provider: 'groq', model: 'modelB' },
  ]);
  assert.throws(() => parseModelList('   ', 'openai'), KeyhushError);
  assert.throws(() => parseModelList('a | | b', 'openai'), KeyhushError);
});

test('parseCompareInput covers show, sets, explicit runs and simple questions', () => {
  assert.deepEqual(parseCompareInput('', 'openai'), { kind: 'show' });
  assert.deepEqual(parseCompareInput('what is a monad?', 'openai'), {
    kind: 'run',
    models: null,
    question: 'what is a monad?',
  });
  assert.deepEqual(parseCompareInput('modelA | modelB', 'groq'), {
    kind: 'set',
    models: [
      { provider: 'groq', model: 'modelA' },
      { provider: 'groq', model: 'modelB' },
    ],
  });
  assert.deepEqual(parseCompareInput('groq:a, openrouter:b', 'openai'), {
    kind: 'set',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'openrouter', model: 'b' },
    ],
  });
  assert.deepEqual(parseCompareInput('groq:a, openrouter:b :: explain this', 'openai'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'openrouter', model: 'b' },
    ],
    question: 'explain this',
  });
  assert.deepEqual(parseCompareInput('modelA | modelB :: why?', 'groq'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'modelA' },
      { provider: 'groq', model: 'modelB' },
    ],
    question: 'why?',
  });
  // A comma question that is not a provider-qualified list stays a question.
  assert.deepEqual(parseCompareInput('what is 2+2, really?', 'openai'), {
    kind: 'run',
    models: null,
    question: 'what is 2+2, really?',
  });
  assert.throws(() => parseCompareInput('a | b | c', 'openai'), /exactly 2/);
  assert.throws(() => parseCompareInput('groq:a, openrouter:b, ollama:c', 'openai'), /exactly 2/);
  assert.throws(() => parseCompareInput('groq:a | groq:a', 'openai'), /two different models/i);
  assert.throws(() => parseCompareInput('groq:a, groq:a :: explain this', 'openai'), /two different models/i);
  assert.throws(() => parseCompareInput('modelA | modelA', 'groq'), /two different models/i);
  assert.throws(() => parseCompareInput(':: question', 'openai'), KeyhushError);
  assert.throws(() => parseCompareInput('a | b ::', 'openai'), KeyhushError);
});

test('parseDuoInput covers show, pair setup, explicit runs and comma tasks', () => {
  assert.deepEqual(parseDuoInput('', 'openai'), { kind: 'show' });
  assert.deepEqual(parseDuoInput('fix this bug', 'openai'), {
    kind: 'run',
    models: null,
    question: 'fix this bug',
  });
  assert.deepEqual(parseDuoInput('writer | checker', 'groq'), {
    kind: 'set',
    models: [
      { provider: 'groq', model: 'writer' },
      { provider: 'groq', model: 'checker' },
    ],
  });
  assert.deepEqual(parseDuoInput('groq:writer | anthropic:checker :: review this code', 'openai'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'writer' },
      { provider: 'anthropic', model: 'checker' },
    ],
    question: 'review this code',
  });
  assert.deepEqual(parseDuoInput('check these facts, please', 'openai'), {
    kind: 'run',
    models: null,
    question: 'check these facts, please',
  });
  assert.throws(() => parseDuoInput('a | b | c', 'openai'), /exactly 2/);
  assert.throws(() => parseDuoInput(':: task', 'openai'), KeyhushError);
  assert.throws(() => parseDuoInput('a | b ::', 'openai'), KeyhushError);
});

test('parseSwarmInput covers show, sets, explicit runs, merger syntax and task fallback', () => {
  assert.deepEqual(parseSwarmInput('', 'openai'), { kind: 'show' });
  assert.deepEqual(parseSwarmInput('a | b | c', 'groq'), {
    kind: 'set',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'groq', model: 'b' },
      { provider: 'groq', model: 'c' },
    ],
  });
  assert.deepEqual(parseSwarmInput('groq:a, openrouter:b, ollama:c', 'openai'), {
    kind: 'set',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'openrouter', model: 'b' },
      { provider: 'ollama', model: 'c' },
    ],
  });
  assert.deepEqual(parseSwarmInput('groq:a, openrouter:b, ollama:c -> openai:d', 'openai'), {
    kind: 'set',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'openrouter', model: 'b' },
      { provider: 'ollama', model: 'c' },
    ],
    merger: { provider: 'openai', model: 'd' },
  });
  assert.deepEqual(parseSwarmInput('groq:a, openrouter:b, ollama:c :: solve this', 'openai'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'openrouter', model: 'b' },
      { provider: 'ollama', model: 'c' },
    ],
    question: 'solve this',
  });
  assert.deepEqual(parseSwarmInput('a | b | c -> d :: solve this', 'groq'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'groq', model: 'b' },
      { provider: 'groq', model: 'c' },
    ],
    merger: { provider: 'groq', model: 'd' },
    question: 'solve this',
  });
  assert.deepEqual(parseSwarmInput('what is 1, 2, 3', 'openai'), {
    kind: 'run',
    models: null,
    question: 'what is 1, 2, 3',
  });
  assert.deepEqual(parseSwarmInput('explain this -> that', 'openai'), {
    kind: 'run',
    models: null,
    question: 'explain this -> that',
  });
  assert.throws(() => parseSwarmInput('a | b', 'openai'), /at least 3/);
  assert.throws(() => parseSwarmInput('groq:a, groq:a, groq:b :: x', 'openai'), /different models/);
  assert.throws(() => parseSwarmInput('a | b | c -> d -> e :: x', 'openai'), /one ->/);
  assert.throws(() => parseSwarmInput('a | b | c ::', 'openai'), KeyhushError);
  assert.throws(() => parseSwarmInput(':: task', 'openai'), KeyhushError);
});

test('configuredTargets lists configured provider models and skips custom without a base URL', () => {
  const config = createDefaultConfig();
  const targets = configuredTargets(config);
  assert.ok(targets.some((target) => target.provider === 'openai' && target.model === 'gpt-6-luna'));
  assert.ok(targets.some((target) => target.provider === 'groq' && target.model === 'openai/gpt-oss-120b'));
  assert.ok(!targets.some((target) => target.provider === 'ollama'));
  assert.ok(!targets.some((target) => target.provider === 'custom'));

  const withExtras = {
    ...config,
    customBaseUrl: 'http://127.0.0.1:1234/v1',
    models: { ...config.models, ollama: 'gemma4', custom: 'local-model' },
  };
  const all = configuredTargets(withExtras);
  assert.deepEqual(all.find((target) => target.provider === 'ollama'), { provider: 'ollama', model: 'gemma4' });
  assert.deepEqual(all.find((target) => target.provider === 'custom'), { provider: 'custom', model: 'local-model' });
});

test('formatDuration and collapseReply produce compact readable text', () => {
  assert.equal(formatDuration(-5), '0ms');
  assert.equal(formatDuration(Number.NaN), '0ms');
  assert.equal(formatDuration(0), '1ms');
  assert.equal(formatDuration(12.4), '12ms');
  assert.equal(formatDuration(999), '999ms');
  assert.equal(formatDuration(1500), '1.50s');

  assert.equal(collapseReply('  hello   world  '), 'hello world');
  assert.equal(collapseReply('   '), '(empty reply)');
  assert.equal(collapseReply('short answer', 50), 'short answer');
  const long = collapseReply('word '.repeat(100), 20);
  assert.match(long, /^word word word word/);
  assert.match(long, /\.\.\. \(\d+ chars total\)$/);
});

test('checkerPrompt and mergerPrompt include the task and full content', () => {
  const checker = checkerPrompt('Fix the bug', 'function add(a, b) { return a - b; }', 'groq:writer');
  assert.match(checker, /Fix the bug/);
  assert.match(checker, /function add\(a, b\) \{ return a - b; \}/);
  assert.match(checker, /PASS/);
  assert.match(checker, /NEEDS FIXES/);
  assert.match(checker, /groq:writer/);
  assert.match(checker, /verdict/i);

  const replies: Array<{ target: ModelTarget; text: string }> = [
    { target: { provider: 'groq', model: 'a' }, text: 'Answer A' },
    { target: { provider: 'openrouter', model: 'b' }, text: 'Answer B' },
  ];
  const merger = mergerPrompt('Explain it', replies);
  assert.match(merger, /Explain it/);
  assert.match(merger, /\[groq:a\]/);
  assert.match(merger, /\[openrouter:b\]/);
  assert.match(merger, /Answer A/);
  assert.match(merger, /Answer B/);
  assert.match(merger, /final answer/i);

  const empty = mergerPrompt('Solo task', []);
  assert.match(empty, /Solo task/);
});

test('loose model lists split trailing task text instead of storing it in a model ID', () => {
  assert.deepEqual(parseCompareInput('modelA | modelB Which is better?', 'groq'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'modelA' },
      { provider: 'groq', model: 'modelB' },
    ],
    question: 'Which is better?',
  });
  assert.deepEqual(parseCompareInput('groq:a, openrouter:b Which is better, really?', 'openai'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'openrouter', model: 'b' },
    ],
    question: 'Which is better, really?',
  });
  assert.deepEqual(parseDuoInput('writer | checker Review this function', 'groq'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'writer' },
      { provider: 'groq', model: 'checker' },
    ],
    question: 'Review this function',
  });
  assert.deepEqual(parseSwarmInput('a | b | c Compare plans', 'groq'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'groq', model: 'b' },
      { provider: 'groq', model: 'c' },
    ],
    question: 'Compare plans',
  });
  assert.deepEqual(parseSwarmInput('a | b | c -> d Compare plans', 'groq'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'groq', model: 'b' },
      { provider: 'groq', model: 'c' },
    ],
    merger: { provider: 'groq', model: 'd' },
    question: 'Compare plans',
  });
  assert.deepEqual(parseSwarmInput('groq:a, openrouter:b, ollama:c -> openai:d Explain this', 'openai'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'openrouter', model: 'b' },
      { provider: 'ollama', model: 'c' },
    ],
    merger: { provider: 'openai', model: 'd' },
    question: 'Explain this',
  });
  assert.deepEqual(parseSwarmInput('groq:a, openrouter:b, ollama:c Compare plans, please', 'openai'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'openrouter', model: 'b' },
      { provider: 'ollama', model: 'c' },
    ],
    question: 'Compare plans, please',
  });
  assert.deepEqual(parseSwarmInput('a | b | c -> d Explain A -> B', 'groq'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'groq', model: 'b' },
      { provider: 'groq', model: 'c' },
    ],
    merger: { provider: 'groq', model: 'd' },
    question: 'Explain A -> B',
  });
  assert.deepEqual(parseSwarmInput('a | b | c task A -> B', 'groq'), {
    kind: 'run',
    models: [
      { provider: 'groq', model: 'a' },
      { provider: 'groq', model: 'b' },
      { provider: 'groq', model: 'c' },
    ],
    question: 'task A -> B',
  });
  assert.deepEqual(parseCompareInput('what is A | B?', 'openai'), {
    kind: 'run',
    models: null,
    question: 'what is A | B?',
  });
  assert.throws(() => parseCompareInput('modelA | modelB | modelC task', 'groq'), /exactly 2/);
  assert.throws(() => parseCompareInput('groq:a, openrouter:b, ollama:c task', 'openai'), /exactly 2/);
  assert.throws(() => parseDuoInput('writer | checker | extra task', 'groq'), /exactly 2/);
  assert.throws(() => parseSwarmInput('a | b task', 'groq'), /at least 3/);
  assert.throws(() => parseSwarmInput('a | b | c ->', 'groq'), /before ->/);
});
