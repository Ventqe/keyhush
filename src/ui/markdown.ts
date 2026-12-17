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

const INLINE_PATTERN =
  /(`+)([^`\n]+?)\1|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|~~([^~\n]+?)~~|\*([^*\n]+?)\*|_([^_\n]+?)_|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** Small inline markdown pass: code, bold, italic, strike and links. */
export function renderInline(text: string, style: Style): string {
  return text.replace(
    INLINE_PATTERN,
    (
      match: string,
      _ticks: string | undefined,
      code: string | undefined,
      boldStar: string | undefined,
      boldUnder: string | undefined,
      strike: string | undefined,
      italicStar: string | undefined,
      italicUnder: string | undefined,
      linkText: string | undefined,
      linkUrl: string | undefined,
    ): string => {
      if (code !== undefined) return style.code(code);
      if (boldStar !== undefined) return style.bold(boldStar);
      if (boldUnder !== undefined) return style.bold(boldUnder);
      if (strike !== undefined) return style.strike(strike);
      if (italicStar !== undefined) return style.italic(italicStar);
      if (italicUnder !== undefined) return style.italic(italicUnder);
      if (linkText !== undefined && linkUrl !== undefined) {
        return `${style.link(linkText)} ${style.dim(`(${linkUrl})`)}`;
      }
      return match;
    },
  );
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
