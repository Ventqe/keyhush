import assert from 'node:assert/strict';
import test from 'node:test';
import { MarkdownStream, renderMarkdown } from '../src/ui/markdown.js';
import { createStyle, plainStyle } from '../src/ui/style.js';

const colorful = createStyle({ isTTY: true }, {}, 'hush');

test('markdown renders headings, emphasis, inline code, lists, quotes and code blocks with colour', () => {
  const source = [
    '# Title',
    '',
    'Hello **bold** and `code` and *soft* and ~~old~~.',
    '',
    '- one',
    '- two',
    '1. first',
    '> quoted',
    '',
    '```ts',
    'const x = 1;',
    '```',
  ].join('\n');

  const out = renderMarkdown(source, colorful);
  assert.ok(/\x1b\[/.test(out));
  assert.ok(out.includes('Title'));
  assert.ok(!out.includes('# Title'));
  assert.ok(out.includes('\x1b[1;38;5;37mTitle\x1b[0m'));
  assert.ok(out.includes('\x1b[1mbold\x1b[0m'));
  assert.ok(out.includes('\x1b[38;5;80mcode\x1b[0m'));
  assert.ok(out.includes('\x1b[3msoft\x1b[0m'));
  assert.ok(out.includes('\x1b[9mold\x1b[0m'));
  assert.ok(!out.includes('**'));
  assert.ok(!out.includes('`'));
  assert.ok(out.includes('\x1b[38;5;37m•\x1b[0m one'));
  assert.ok(out.includes('\x1b[38;5;37m1.\x1b[0m first'));
  assert.ok(out.includes('\x1b[38;5;66m│\x1b[0m quoted'));
  assert.ok(out.includes('│ const x = 1;'));
  assert.ok(out.includes('╭'));
  assert.ok(out.includes('╰'));
  assert.ok(out.includes('ts'));
});

test('markdown renders plain text with no ANSI when colour is off', () => {
  const source = [
    '## Heading',
    '**bold** and `code` and [site](https://example.com)',
    '- item',
    '1. first',
    '> quote',
    '```',
    'block line',
    '```',
  ].join('\n');
  const out = renderMarkdown(source, plainStyle);
  assert.ok(!out.includes('\x1b['));
  assert.ok(out.includes('Heading'));
  assert.ok(!out.includes('## Heading'));
  assert.ok(out.includes('bold and code and site (https://example.com)'));
  assert.ok(!out.includes('**'));
  assert.ok(!out.includes('`'));
  assert.ok(out.includes('- item'));
  assert.ok(out.includes('1. first'));
  assert.ok(out.includes('quote'));
  assert.ok(!out.includes('> quote'));
  assert.ok(out.includes('  block line'));
  assert.ok(!out.includes('```'));
});

test('streaming markdown waits for complete lines so partial formatting never breaks', () => {
  const stream = new MarkdownStream(colorful);
  assert.equal(stream.write('**bo'), '');
  assert.equal(stream.write('ld** rest'), '');
  const flushed = stream.flush();
  assert.ok(flushed.includes('bold'));
  assert.ok(!flushed.includes('**'));
  assert.ok(flushed.includes('\x1b[1mbold\x1b[0m'));
  assert.ok(flushed.endsWith(' rest'));
});

test('chunked streaming matches one-shot markdown rendering for every provider', () => {
  const source = '# Hi\n\nHello **bold** and `code`\n\n- a\n- b\n\n```js\nlet x = 1;\n```\n';
  const oneShot = renderMarkdown(source, colorful);
  const stream = new MarkdownStream(colorful);
  let chunked = '';
  for (const char of source) chunked += stream.write(char);
  chunked += stream.flush();
  assert.equal(chunked, oneShot);

  const plainStream = new MarkdownStream(plainStyle);
  assert.equal(plainStream.write('line one\nli'), 'line one\n');
  assert.equal(plainStream.write('ne two'), '');
  assert.equal(plainStream.flush(), 'line two');

  const fenceStream = new MarkdownStream(plainStyle);
  assert.equal(fenceStream.write('```js\nconst a = 1;'), '');
  const next = fenceStream.write('\n```\n');
  assert.ok(next.includes('  const a = 1;'));
  assert.equal(fenceStream.flush(), '');
});

test('plain and screen reader mode render markdown tables without pipes or box drawing', () => {
  const source = ['| Name | Value |', '| --- | --- |', '| alpha | one |', '| beta | two |'].join('\n');
  const out = renderMarkdown(source, plainStyle);
  assert.ok(!out.includes('\x1b['));
  assert.ok(!out.includes('|'));
  assert.ok(!/[\u2500-\u257f]/.test(out));
  assert.ok(out.includes('Name  Value'));
  assert.ok(out.includes('alpha  one'));
  assert.ok(out.includes('beta  two'));
});

test('markdown leaves underscores in words, filenames and spaced asterisks literal', () => {
  const source = [
    'foo_bar_baz and snake_case_name and my_file.ts',
    '2 * 3 * 4 = 24 and a * b',
    'calc_*.py and src/*.ts',
    '`foo_bar_baz * x`',
  ].join('\n');

  const plain = renderMarkdown(source, plainStyle);
  const plainLines = plain.split('\n');
  assert.equal(plainLines[0], 'foo_bar_baz and snake_case_name and my_file.ts');
  assert.equal(plainLines[1], '2 * 3 * 4 = 24 and a * b');
  assert.equal(plainLines[2], 'calc_*.py and src/*.ts');
  assert.equal(plainLines[3], 'foo_bar_baz * x');
  assert.ok(!plain.includes('\x1b['));

  const colored = renderMarkdown(source, colorful);
  const coloredLines = colored.split('\n');
  assert.equal(coloredLines[0], 'foo_bar_baz and snake_case_name and my_file.ts');
  assert.equal(coloredLines[1], '2 * 3 * 4 = 24 and a * b');
  assert.equal(coloredLines[2], 'calc_*.py and src/*.ts');
  assert.ok(colored.includes('\x1b[38;5;80mfoo_bar_baz * x\x1b[0m'));
});

test('markdown still styles real emphasis and bold with underscores and asterisks', () => {
  const source = 'normal _italic_ and __bold__ and *soft* and **strong** and ***both***';
  const colored = renderMarkdown(source, colorful);
  assert.ok(colored.includes('\x1b[3mitalic\x1b[0m'));
  assert.ok(colored.includes('\x1b[1mbold\x1b[0m'));
  assert.ok(colored.includes('\x1b[3msoft\x1b[0m'));
  assert.ok(colored.includes('\x1b[1mstrong\x1b[0m'));
  assert.ok(colored.includes('both'));
  assert.ok(!colored.includes('_italic_'));
  assert.ok(!colored.includes('**strong**'));

  assert.equal(renderMarkdown(source, plainStyle), 'normal italic and bold and soft and strong and both');

  // An opening * before a space or a closing * after a space is not emphasis.
  assert.equal(renderMarkdown('x * not italic * y', plainStyle), 'x * not italic * y');
  assert.equal(renderMarkdown('x * not italic * y', colorful), 'x * not italic * y');
  // Intraword underscores are never emphasis.
  assert.equal(renderMarkdown('_not_ a_word_here', colorful), '_not_ a_word_here'.replace('_not_', '\x1b[3mnot\x1b[0m'));
});

test('an unclosed code block flushes as a clean code line', () => {
  const plain = renderMarkdown('```\ncode line', plainStyle);
  assert.equal(plain, '  code line');
  const colored = renderMarkdown('```\ncode line', colorful);
  assert.ok(colored.includes('│ code line'));
  assert.ok(!colored.includes('```'));
});
