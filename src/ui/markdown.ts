import type { Style } from './style.js';

export interface MarkdownState {
  inCodeBlock: boolean;
  codeLang: string;
}

export function createMarkdownState(): MarkdownState {
  return { inCodeBlock: false, codeLang: '' };
}

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)\s*$/;
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+[ \t]*)?$/;
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE_RE = /^\s{0,3}>[ \t]?(.*)$/;
const BULLET_RE = /^(\s*)[-*+][ \t]+(.*)$/;
const ORDERED_RE = /^(\s*)(\d+)[.)][ \t]+(.*)$/;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === undefined;
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{L}\p{N}_]/u.test(ch);
}

function delimiterRun(text: string, index: number, ch: string): number {
  let end = index;
  while (end < text.length && text[end] === ch) end++;
  return end - index;
}

/** Find a closing emphasis delimiter that follows the Markdown flanking rules. */
function findEmphasisClose(text: string, start: number, delimiter: string, underscore: boolean): number {
  let search = start;
  for (;;) {
    const at = text.indexOf(delimiter, search);
    if (at === -1) return -1;
    const before = text[at - 1];
    const after = text[at + delimiter.length];
    const canClose = !isWhitespace(before) && at > start && (!underscore || !isWordChar(after));
    if (canClose) return at;
    search = at + 1;
  }
}

/** Small inline markdown pass: code, bold, italic, strike and links. */
export function renderInline(text: string, style: Style): string {
  let out = '';
  let i = 0;

  while (i < text.length) {
    const ch = text[i] ?? '';

    // Code spans stay literal: underscores and asterisks inside are never styling.
    if (ch === '`') {
      const run = delimiterRun(text, i, '`');
      const delimiter = '`'.repeat(run);
      const close = text.indexOf(delimiter, i + run);
      if (close !== -1) {
        const content = text.slice(i + run, close);
        if (content.length > 0 && !content.includes('\n') && !content.includes('`')) {
          out += style.code(content);
          i = close + run;
          continue;
        }
      }
      out += text.slice(i, i + run);
      i += run;
      continue;
    }

    if (ch === '~' && text.startsWith('~~', i)) {
      const close = text.indexOf('~~', i + 2);
      if (close !== -1) {
        const content = text.slice(i + 2, close);
        if (content.length > 0 && !content.includes('\n') && !content.includes('~')) {
          out += style.strike(content);
          i = close + 2;
          continue;
        }
      }
      out += '~~';
      i += 2;
      continue;
    }

    if (ch === '[') {
      const linkClose = text.indexOf('](', i + 1);
      if (linkClose !== -1) {
        const linkText = text.slice(i + 1, linkClose);
        const urlEnd = text.indexOf(')', linkClose + 2);
        if (urlEnd !== -1) {
          const linkUrl = text.slice(linkClose + 2, urlEnd);
          if (
            linkText.length > 0 &&
            linkUrl.length > 0 &&
            !linkText.includes(']') &&
            !linkText.includes('\n') &&
            !linkUrl.includes('\n') &&
            !/\s/.test(linkUrl)
          ) {
            out += `${style.link(linkText)} ${style.dim(`(${linkUrl})`)}`;
            i = urlEnd + 1;
            continue;
          }
        }
      }
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '*' || ch === '_') {
      const underscore = ch === '_';
      const run = delimiterRun(text, i, ch);
      const next = text[i + run];
      const prev = text[i - 1];

      // Markdown emphasis rules:
      // - no underscore emphasis inside words (foo_bar_baz, snake_case)
      // - * cannot open before whitespace and cannot close after whitespace (2 * 3 * 4)
      // Globs and filenames such as `calc_*.py` or `src/*.ts` must stay literal.
      const globLike = !underscore && (next === '.' || next === '/');
      const canOpen =
        (run === 1 || run === 2 || run === 3) &&
        !isWhitespace(next) &&
        !globLike &&
        (!underscore || !isWordChar(prev));

      if (canOpen) {
        const delimiter = ch.repeat(run);
        const close = findEmphasisClose(text, i + run, delimiter, underscore);
        if (close !== -1) {
          const content = text.slice(i + run, close);
          if (content.length > 0) {
            const styled =
              run === 3
                ? style.bold(style.italic(content))
                : run === 2
                  ? style.bold(content)
                  : style.italic(content);
            out += styled;
            i = close + run;
            continue;
          }
        }
      }

      out += text.slice(i, i + run);
      i += run;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Render one complete markdown line. Returns null when the line should not be
 * printed (plain-mode code fences). `state` carries fenced-code state.
 */
export function renderMarkdownLine(line: string, style: Style, state: MarkdownState): string | null {
  const fence = FENCE_RE.exec(line);
  if (fence) {
    if (!state.inCodeBlock) {
      state.inCodeBlock = true;
      state.codeLang = fence[2] ?? '';
      if (!style.enabled) return null;
      return style.fence(`  ╭─${state.codeLang ? ` ${state.codeLang} ` : '─'}`);
    }
    state.inCodeBlock = false;
    state.codeLang = '';
    if (!style.enabled) return null;
    return style.fence('  ╰─');
  }

  if (state.inCodeBlock) {
    return style.codeBlock(style.enabled ? `  │ ${line}` : `  ${line}`);
  }

  if (line.trim() === '') return '';

  // Screen-reader / plain mode: turn markdown table rows into simple text lines
  // (no pipe grid, no box drawing). Coloured mode keeps the original layout.
  if (TABLE_ROW_RE.test(line) || TABLE_SEP_RE.test(line)) {
    if (style.enabled) return line;
    if (TABLE_SEP_RE.test(line)) return null;
    const cells = line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => renderInline(cell.trim(), style));
    return cells.join('  ');
  }

  const heading = HEADING_RE.exec(line);
  if (heading) {
    const level = (heading[1] ?? '#').length;
    const content = renderInline(heading[2] ?? '', style);
    return level <= 2 ? style.heading(content) : style.subheading(content);
  }

  if (HR_RE.test(line)) {
    return style.enabled ? style.fence('  ────────') : '---';
  }

  const quote = QUOTE_RE.exec(line);
  if (quote) {
    const content = renderInline(quote[1] ?? '', style);
    return style.enabled ? `${style.quote('│')} ${content}` : content;
  }

  const bullet = BULLET_RE.exec(line);
  if (bullet) {
    const indent = bullet[1] ?? '';
    const content = renderInline(bullet[2] ?? '', style);
    return style.enabled ? `${indent}${style.bullet('•')} ${content}` : `${indent}- ${content}`;
  }

  const ordered = ORDERED_RE.exec(line);
  if (ordered) {
    const indent = ordered[1] ?? '';
    const number = ordered[2] ?? '1';
    const content = renderInline(ordered[3] ?? '', style);
    return `${indent}${style.enabled ? style.bullet(`${number}.`) : `${number}.`} ${content}`;
  }

  return renderInline(line, style);
}

/** Render a full markdown string in one call. Used by tests and simple views. */
export function renderMarkdown(text: string, style: Style): string {
  const stream = new MarkdownStream(style);
  return stream.write(text) + stream.flush();
}

/**
 * Streaming markdown renderer. Complete lines are rendered as they arrive,
 * and the last partial line waits for flush() so formatting never breaks
 * in the middle of a bold span, code span or fence.
 */
export class MarkdownStream {
  private readonly style: Style;
  private buffer = '';
  private state: MarkdownState = createMarkdownState();

  constructor(style: Style) {
    this.style = style;
  }

  /** Add a streamed delta and return the text that is ready to print. */
  write(delta: string): string {
    if (!delta) return '';
    this.buffer += delta;
    let out = '';
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline === -1) break;
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      const rendered = renderMarkdownLine(line, this.style, this.state);
      if (rendered !== null) out += `${rendered}\n`;
    }
    return out;
  }

  /** Print the last partial line and close any open fenced block cleanly. */
  flush(): string {
    let out = '';
    if (this.buffer.length > 0) {
      const line = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      const rendered = renderMarkdownLine(line, this.style, this.state);
      if (rendered !== null) out += rendered;
    }
    this.state = createMarkdownState();
    return out;
  }
}
