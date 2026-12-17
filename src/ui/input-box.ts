import type { CompletionContext } from './completion.js';
import { getCompletion } from './completion.js';
import type { LineInput } from './line-input.js';
import { ReadlineInput } from './line-input.js';
import { PlainInput } from './plain-input.js';
import { createStyle, type Style } from './style.js';

export interface InputBoxCapabilities {
  input: { isTTY?: boolean; setRawMode?: unknown };
  output: { isTTY?: boolean };
  env?: NodeJS.ProcessEnv;
}

export interface LineInputOptions {
  /** Force screen-reader friendly plain input, with no ANSI or redraws. */
  accessible?: boolean;
  /** Targets and context used by Tab completion. */
  completion?: CompletionContext;
  /** Default prompt for PlainInput. */
  prompt?: string;
}

/**
 * True when the terminal can run the rounded input box with raw-mode keys.
 * Piped stdin, missing setRawMode, NO_COLOR, accessible mode, TERM=dumb and
 * KEYHUSH_PLAIN_INPUT=1 fall back to plain input.
 */
export function canUseInputBox(
  input: { isTTY?: boolean; setRawMode?: unknown } = process.stdin,
  output: { isTTY?: boolean } = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
  options: { accessible?: boolean } = {},
): boolean {
  if (!input.isTTY || !output.isTTY) return false;
  if (typeof input.setRawMode !== 'function') return false;
  if (env.TERM === 'dumb') return false;
  if (env.KEYHUSH_PLAIN_INPUT === '1') return false;
  if (env.NO_COLOR !== undefined) return false;
  if (options.accessible === true) return false;
  return true;
}

/** Build the best input for this terminal: box input on a TTY, plain input otherwise. */
export function createLineInput(
  input: NodeJS.ReadStream = process.stdin,
  output: NodeJS.WriteStream = process.stdout,
  style?: Style,
  env: NodeJS.ProcessEnv = process.env,
  options: LineInputOptions = {},
): LineInput {
  const effectiveStyle = style ?? createStyle(output, env);
  const styleAccessible = Boolean((effectiveStyle as { accessible?: boolean }).accessible);
  const accessible = options.accessible === true || styleAccessible;
  const plain = accessible || env.NO_COLOR !== undefined || env.TERM === 'dumb' || env.KEYHUSH_PLAIN_INPUT === '1';

  if (input.isTTY && output.isTTY && plain) {
    return new PlainInput(input, output, {
      ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
      ...(options.completion !== undefined ? { completion: options.completion } : {}),
    });
  }
  if (canUseInputBox(input, output, env, { accessible })) {
    return new BoxInput(
      input,
      output,
      effectiveStyle,
      options.completion !== undefined ? { completion: options.completion } : {},
    );
  }
  return new ReadlineInput(input, output, effectiveStyle);
}

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';
const BRACKET_PASTE_ON = '\x1b[?2004h';
const BRACKET_PASTE_OFF = '\x1b[?2004l';

interface VisualRow {
  text: string;
  start: number;
  end: number;
}

/**
 * Rounded input box with a `>` prompt, editable single/multi-line text and
 * cursor movement. Enter sends; Shift+Enter, Ctrl+J, Alt+Enter or a trailing
 * backslash add a new line. Ctrl+C calls the interrupt handler (or closes).
 */
export class BoxInput implements LineInput {
  readonly interactive = true;
  private readonly input: NodeJS.ReadStream;
  private readonly output: NodeJS.WriteStream;
  private style: Style;
  private buffer: string[] = [];
  private cursor = 0;
  private drawnRows = 0;
  private cursorRow = 0;
  private waiting: { resolve: (value: string | null) => void } | null = null;
  private interruptHandler: (() => void) | null = null;
  private closed = false;
  private rawEnabled = false;
  private pasteMode = false;
  private pasteBuffer = '';
  private bracketedPasteOn = false;
  private idlePasteMode = false;
  private idleBuffer: string[] = [];
  private queuedLines: string[] = [];
  private pending = '';
  private history: string[] = [];
  private historyIndex = -1;
  private historyDraft: string[] = [];
  private completion: CompletionContext = {};
  private suggestions: string[] = [];

  private readonly onData = (chunk: Buffer | string): void => {
    if (this.closed) return;
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    this.pending += text;
    this.processPending();
  };

  private readonly onEnd = (): void => {
    this.close();
  };

  private readonly onResize = (): void => {
    if (this.waiting) this.render();
  };

  constructor(
    input: NodeJS.ReadStream = process.stdin,
    output: NodeJS.WriteStream = process.stdout,
    style: Style = createStyle(output),
    completion: CompletionContext | { completion?: CompletionContext } = {},
  ) {
    this.input = input;
    this.output = output;
    this.style = style;
    const completionOptions = completion as { completion?: CompletionContext; targets?: readonly string[] };
    this.completion = completionOptions.completion ?? { ...(completionOptions.targets ? { targets: completionOptions.targets } : {}) };
    input.setEncoding?.('utf8');
    input.on('data', this.onData);
    input.once('end', this.onEnd);
    output.on?.('resize', this.onResize);
  }

  next(_promptText?: string): Promise<string | null> {
    if (this.closed) return Promise.resolve(null);
    if (!this.rawEnabled) {
      try {
        this.input.setRawMode?.(true);
        this.rawEnabled = true;
      } catch {
        this.rawEnabled = false;
      }
    }
    this.input.resume?.();
    this.enableBracketedPaste();
    this.historyIndex = -1;
    this.historyDraft = [];
    this.pending = '';
    this.pasteMode = false;
    this.pasteBuffer = '';
    this.idlePasteMode = false;
    this.suggestions = [];

    const queued = this.queuedLines.shift();
    if (queued !== undefined) {
      this.buffer = [];
      this.cursor = 0;
      this.echoSubmitted(queued);
      return Promise.resolve(queued);
    }

    this.buffer = [...this.idleBuffer];
    this.idleBuffer = [];
    this.cursor = this.buffer.length;
    return new Promise((resolve) => {
      this.waiting = { resolve };
      this.render();
    });
  }

  setStyle(style: Style): void {
    this.style = style;
    if (this.waiting) this.render();
  }

  onInterrupt(handler: () => void): void {
    this.interruptHandler = handler;
  }

  setCompletionContext(context: CompletionContext): void {
    this.completion = context;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const hadBox = this.drawnRows > 0;
    if (hadBox) this.clearBox();
    this.disableBracketedPaste();
    this.input.off('data', this.onData);
    this.input.off('end', this.onEnd);
    this.output.off?.('resize', this.onResize);
    if (this.rawEnabled) {
      try {
        this.input.setRawMode?.(false);
      } catch {
        // terminal may already be closed
      }
      this.rawEnabled = false;
    }
    const waiter = this.waiting;
    this.waiting = null;
    if (waiter) waiter.resolve(null);
  }

  private enableBracketedPaste(): void {
    if (this.bracketedPasteOn) return;
    this.bracketedPasteOn = true;
    this.output.write(BRACKET_PASTE_ON);
  }

  private disableBracketedPaste(): void {
    if (!this.bracketedPasteOn) return;
    this.bracketedPasteOn = false;
    this.output.write(BRACKET_PASTE_OFF);
  }

  private processPending(): void {
    if (!this.waiting) {
      this.processIdlePending();
      return;
    }
    const text = this.pending;
    this.pending = '';
    let index = 0;
    let changed = false;
    const finish = (): void => {
      if (changed && this.waiting) {
        this.suggestions = [];
        this.render();
      }
      changed = false;
    };
    const markChanged = (): void => {
      this.suggestions = [];
      changed = true;
    };

    while (index < text.length) {
      if (this.pasteMode) {
        const rest = text.slice(index);
        if (rest.startsWith(PASTE_END)) {
          if (this.flushPasteBuffer()) changed = true;
          this.pasteMode = false;
          index += PASTE_END.length;
          continue;
        }
        if (rest.length < PASTE_END.length && PASTE_END.startsWith(rest)) {
          this.pending = rest;
          finish();
          return;
        }
        const ch = text[index] ?? '';
        if (ch === '\r') {
          if (index === text.length - 1) {
            // Wait for a possible \n from a split CRLF before adding the newline.
            this.pending = '\r';
            finish();
            return;
          }
          this.pasteBuffer += '\n';
          index += text[index + 1] === '\n' ? 2 : 1;
          continue;
        }
        if (ch === '\n') {
          this.pasteBuffer += '\n';
          index++;
          continue;
        }
        if (ch === '\x1b') {
          index++;
          continue;
        }
        if (ch >= ' ') this.pasteBuffer += ch;
        index++;
        continue;
      }

      const rest = text.slice(index);
      if (rest.startsWith(PASTE_START)) {
        this.pasteMode = true;
        index += PASTE_START.length;
        continue;
      }
      if (rest.length < PASTE_START.length && PASTE_START.startsWith(rest)) {
        this.pending = rest;
        finish();
        return;
      }

      const ch = text[index] ?? '';

      if (ch === '\x1b') {
        const next = text[index + 1];
        if (next === undefined) {
          // Incomplete escape sequence: wait for the next chunk.
          this.pending = rest;
          finish();
          return;
        }
        if (next === '[' || next === 'O') {
          let end = index + 2;
          while (end < text.length) {
            const code = (text[end] ?? '').charCodeAt(0);
            if (code >= 0x40 && code <= 0x7e) break;
            end++;
          }
          if (end >= text.length) {
            this.pending = rest;
            finish();
            return;
          }
          const sequence = text.slice(index, end + 1);
          if (changed) finish();
          this.handleSequence(sequence);
          index = end + 1;
          continue;
        }
        if (next === '\r' || next === '\n') {
          this.insertText('\n');
          markChanged();
          index += 2;
          continue;
        }
        // Alt+key: ignore the pair.
        index += 2;
        continue;
      }

      if (ch === '\x03') {
        // Ctrl+C: stop the stream or leave the input.
        this.pending = '';
        finish();
        if (this.interruptHandler) this.interruptHandler();
        else this.close();
        return;
      }
      if (ch === '\x04') {
        // Ctrl+D on an empty line exits.
        if (this.buffer.length === 0) {
          this.close();
          return;
        }
        if (this.cursor < this.buffer.length) {
          this.buffer.splice(this.cursor, 1);
          markChanged();
        }
        index++;
        continue;
      }
      if (ch === '\r') {
        let nextIndex = index + 1;
        if (text[index + 1] === '\n') nextIndex++;
        if (nextIndex < text.length) {
          // More text in the same chunk: this is a line break, not a submit.
          this.insertText('\n');
          markChanged();
          index = nextIndex;
          continue;
        }
        if (this.continueWithBackslash()) {
          markChanged();
          index++;
          continue;
        }
        this.submit();
        return;
      }
      if (ch === '\n') {
        this.insertText('\n');
        markChanged();
        index++;
        continue;
      }
      if (ch === '\x7f' || ch === '\b') {
        if (this.cursor > 0) {
          this.buffer.splice(this.cursor - 1, 1);
          this.cursor--;
          markChanged();
        }
        index++;
        continue;
      }
      if (ch === '\x01') {
        if (changed) finish();
        this.cursor = this.lineStart();
        this.render();
        index++;
        continue;
      }
      if (ch === '\x05') {
        if (changed) finish();
        this.cursor = this.lineEnd();
        this.render();
        index++;
        continue;
      }
      if (ch === '\x0b') {
        this.buffer.splice(this.cursor, this.lineEnd() - this.cursor);
        markChanged();
        index++;
        continue;
      }
      if (ch === '\x15') {
        const start = this.lineStart();
        this.buffer.splice(start, this.cursor - start);
        this.cursor = start;
        markChanged();
        index++;
        continue;
      }
      if (ch === '\x17') {
        this.deleteWord(false);
        markChanged();
        index++;
        continue;
      }
      if (ch === '\t') {
        if (changed) finish();
        this.handleCompletion();
        index++;
        continue;
      }
      if (ch < ' ') {
        index++;
        continue;
      }

      // Batch printable text so a large paste renders once, not per character.
      let end = index;
      while (end < text.length) {
        const code = (text[end] ?? '').charCodeAt(0);
        if (code < 0x20 || code === 0x7f) break;
        end++;
      }
      this.insertText(text.slice(index, end));
      markChanged();
      index = end;
    }

    finish();
  }

  /** Hidden type-ahead while no prompt is open: no echo, no rendering, no output. */
  private processIdlePending(): void {
    const text = this.pending;
    this.pending = '';
    let index = 0;
    const queueIdleLine = (): void => {
      const line = this.idleBuffer.join('');
      this.idleBuffer = [];
      if (line.trim()) this.queuedLines.push(line);
    };

    while (index < text.length) {
      if (this.idlePasteMode) {
        const rest = text.slice(index);
        if (rest.startsWith(PASTE_END)) {
          this.idlePasteMode = false;
          index += PASTE_END.length;
          continue;
        }
        if (rest.length < PASTE_END.length && PASTE_END.startsWith(rest)) {
          this.pending = rest;
          return;
        }
        index++;
        continue;
      }

      const rest = text.slice(index);
      if (rest.startsWith(PASTE_START)) {
        this.idlePasteMode = true;
        index += PASTE_START.length;
        continue;
      }
      if (rest.length < PASTE_START.length && PASTE_START.startsWith(rest)) {
        this.pending = rest;
        return;
      }

      const ch = text[index] ?? '';
      if (ch === '\x1b') {
        const next = text[index + 1];
        if (next === undefined) {
          this.pending = rest;
          return;
        }
        if (next === '[' || next === 'O') {
          let end = index + 2;
          while (end < text.length) {
            const code = (text[end] ?? '').charCodeAt(0);
            if (code >= 0x40 && code <= 0x7e) break;
            end++;
          }
          if (end >= text.length) {
            this.pending = rest;
            return;
          }
          index = end + 1;
          continue;
        }
        if (next === '\r' || next === '\n') {
          queueIdleLine();
          index += 2;
          continue;
        }
        index += 2;
        continue;
      }
      if (ch === '\x03') {
        this.idleBuffer = [];
        this.pending = '';
        this.idlePasteMode = false;
        if (this.interruptHandler) this.interruptHandler();
        else this.close();
        return;
      }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[index + 1] === '\n') index++;
        queueIdleLine();
        index++;
        continue;
      }
      if (ch === '\x7f' || ch === '\b') {
        this.idleBuffer.pop();
        index++;
        continue;
      }
      if (ch < ' ') {
        index++;
        continue;
      }
      let end = index;
      while (end < text.length) {
        const code = (text[end] ?? '').charCodeAt(0);
        if (code < 0x20 || code === 0x7f) break;
        end++;
      }
      this.idleBuffer = this.idleBuffer.concat(Array.from(text.slice(index, end)));
      index = end;
    }
  }

  private insertText(text: string): void {
    if (!text) return;
    const chars = Array.from(text);
    this.buffer = this.buffer.slice(0, this.cursor).concat(chars, this.buffer.slice(this.cursor));
    this.cursor += chars.length;
  }

  private flushPasteBuffer(): boolean {
    if (!this.pasteBuffer) return false;
    const text = this.pasteBuffer;
    this.pasteBuffer = '';
    this.insertText(text);
    this.suggestions = [];
    return true;
  }

  private handleSequence(sequence: string): void {
    if (sequence === '\x1b[D' || sequence === '\x1bOD') {
      if (this.cursor > 0) this.cursor--;
      this.render();
      return;
    }
    if (sequence === '\x1b[C' || sequence === '\x1bOC') {
      if (this.cursor < this.buffer.length) this.cursor++;
      this.render();
      return;
    }
    if (sequence === '\x1b[H' || sequence === '\x1bOH' || sequence === '\x1b[1~' || sequence === '\x1b[7~') {
      this.cursor = this.lineStart();
      this.render();
      return;
    }
    if (sequence === '\x1b[F' || sequence === '\x1bOF' || sequence === '\x1b[4~' || sequence === '\x1b[8~') {
      this.cursor = this.lineEnd();
      this.render();
      return;
    }
    if (sequence === '\x1b[3~') {
      if (this.cursor < this.buffer.length) {
        this.buffer.splice(this.cursor, 1);
        this.afterEdit();
      }
      return;
    }
    if (sequence === '\x1b[A' || sequence === '\x1bOA') {
      this.historyUp();
      return;
    }
    if (sequence === '\x1b[B' || sequence === '\x1bOB') {
      this.historyDown();
      return;
    }
    // Shift+Enter / modified Enter from CSI u or modifyOtherKeys terminals.
    if (/^\x1b\[(?:13(?:;[2-8])?|27;[2-8];13)u?$/.test(sequence) || sequence === '\x1b\r' || sequence === '\x1b\n') {
      this.insertNewline();
      return;
    }
    if (/^\x1b\[27;[2-8];13~$/.test(sequence) || /^\x1b\[13;[2-8]~$/.test(sequence)) {
      this.insertNewline();
    }
  }

  private lineStart(): number {
    for (let i = this.cursor - 1; i >= 0; i--) {
      if (this.buffer[i] === '\n') return i + 1;
    }
    return 0;
  }

  private lineEnd(): number {
    for (let i = this.cursor; i < this.buffer.length; i++) {
      if (this.buffer[i] === '\n') return i;
    }
    return this.buffer.length;
  }

  private insertNewline(): void {
    this.buffer.splice(this.cursor, 0, '\n');
    this.cursor++;
    this.afterEdit();
  }

  private deleteWord(render = true): void {
    let end = this.cursor;
    while (end > 0 && (this.buffer[end - 1] === ' ' || this.buffer[end - 1] === '\t')) end--;
    let start = end;
    while (start > 0 && (this.buffer[start - 1] !== ' ' && this.buffer[start - 1] !== '\t' && this.buffer[start - 1] !== '\n')) {
      start--;
    }
    this.buffer.splice(start, end - start);
    this.cursor = start;
    this.afterEdit(render);
  }

  private continueWithBackslash(): boolean {
    if (this.cursor !== this.buffer.length || this.buffer.length === 0) return false;
    let last = this.buffer.length - 1;
    while (last >= 0 && (this.buffer[last] === ' ' || this.buffer[last] === '\t')) last--;
    if (last < 0 || this.buffer[last] !== '\\') return false;
    this.buffer.splice(last, this.buffer.length - last, '\n');
    this.cursor = last + 1;
    return true;
  }

  private historyUp(): void {
    if (this.history.length === 0) return;
    if (this.historyIndex === -1) {
      this.historyDraft = [...this.buffer];
      this.historyIndex = this.history.length - 1;
    } else if (this.historyIndex > 0) {
      this.historyIndex--;
    }
    const entry = this.history[this.historyIndex];
    if (entry !== undefined) {
      this.buffer = Array.from(entry);
      this.cursor = this.buffer.length;
      this.render();
    }
  }

  private historyDown(): void {
    if (this.historyIndex === -1) return;
    if (this.historyIndex < this.history.length - 1) {
      this.historyIndex++;
      const entry = this.history[this.historyIndex];
      if (entry !== undefined) {
        this.buffer = Array.from(entry);
        this.cursor = this.buffer.length;
        this.render();
      }
      return;
    }
    this.historyIndex = -1;
    this.buffer = [...this.historyDraft];
    this.cursor = this.buffer.length;
    this.render();
  }

  private handleCompletion(): void {
    const line = this.buffer.join('');
    const result = getCompletion(line, this.cursor, this.completion);
    if (!result.matched) {
      this.suggestions = [];
      this.render();
      return;
    }
    if (result.suggestions.length === 1) {
      this.buffer = Array.from(result.line);
      this.cursor = result.cursor;
      this.suggestions = [];
      this.render();
      return;
    }
    this.suggestions = result.suggestions;
    this.render();
  }

  private afterEdit(render = true): void {
    this.suggestions = [];
    if (render && this.waiting) this.render();
  }

  private echoSubmitted(value: string): void {
    if (value.trim()) {
      const lines = value.split('\n');
      const first = lines[0] ?? '';
      this.output.write(`${this.style.teal('>')} ${first}\n`);
      for (const line of lines.slice(1)) {
        this.output.write(`  ${line}\n`);
      }
    } else {
      this.output.write('\n');
    }
  }

  private submit(): void {
    const value = this.buffer.join('');
    if (value.trim()) this.history.push(value);
    this.clearBox();
    this.echoSubmitted(value);
    this.buffer = [];
    this.cursor = 0;
    this.historyIndex = -1;
    this.historyDraft = [];
    this.suggestions = [];
    const waiter = this.waiting;
    this.waiting = null;
    if (waiter) waiter.resolve(value);
  }

  private boxMetrics(): { boxWidth: number; maxTextWidth: number } {
    const columns = Math.max(20, this.output.columns ?? 80);
    const boxWidth = Math.max(20, Math.min(80, columns - 2));
    const maxTextWidth = Math.max(4, boxWidth - 6);
    return { boxWidth: maxTextWidth + 6, maxTextWidth };
  }

  private layout(maxTextWidth: number): { rows: VisualRow[]; cursorRowIndex: number; cursorCol: number } {
    const rows: VisualRow[] = [];
    let rowText: string[] = [];
    let rowStart = 0;
    for (let index = 0; index < this.buffer.length; index++) {
      const ch = this.buffer[index] ?? '';
      if (ch === '\n') {
        rows.push({ text: rowText.join(''), start: rowStart, end: index });
        rowText = [];
        rowStart = index + 1;
        continue;
      }
      if (rowText.length >= maxTextWidth) {
        rows.push({ text: rowText.join(''), start: rowStart, end: index });
        rowText = [];
        rowStart = index;
      }
      rowText.push(ch);
    }
    rows.push({ text: rowText.join(''), start: rowStart, end: this.buffer.length });

    let cursorRowIndex = rows.length - 1;
    let cursorCol = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row) continue;
      if (this.cursor >= row.start && this.cursor <= row.end) {
        cursorRowIndex = i;
        cursorCol = this.cursor - row.start;
        break;
      }
    }
    return { rows, cursorRowIndex, cursorCol };
  }

  private render(): void {
    if (!this.waiting || this.closed) return;
    const { boxWidth, maxTextWidth } = this.boxMetrics();
    const { rows, cursorRowIndex, cursorCol } = this.layout(maxTextWidth);
    const horizontal = '─'.repeat(Math.max(0, boxWidth - 2));
    const border = (left: string, right: string) => this.style.fence(`${left}${horizontal}${right}`);
    const lines: string[] = [border('╭', '╮')];

    rows.forEach((row, index) => {
      const promptText = index === 0 ? '> ' : '  ';
      const prompt = this.style.teal(promptText);
      const padding = ' '.repeat(Math.max(0, maxTextWidth - row.text.length));
      lines.push(`${this.style.fence('│')} ${prompt}${row.text}${padding} ${this.style.fence('│')}`);
    });
    lines.push(border('╰', '╯'));
    if (this.suggestions.length > 0) {
      const label = this.suggestions.join('  ');
      const maxSuggestionWidth = Math.max(8, boxWidth - 2);
      const shown = label.length > maxSuggestionWidth ? `${label.slice(0, Math.max(0, maxSuggestionWidth - 1))}…` : label;
      lines.push(this.style.dim(`  ${shown}`));
    }

    this.clearBox();
    this.output.write(lines.join('\n'));
    // Box cursor row/column (0-based), with the border and prompt offset.
    const boxCursorRow = 1 + cursorRowIndex;
    const boxCursorCol = 4 + cursorCol;
    const up = lines.length - 1 - boxCursorRow;
    let position = '\r';
    if (up > 0) position += `\x1b[${up}A`;
    if (boxCursorCol > 0) position += `\x1b[${boxCursorCol}C`;
    this.output.write(position);
    this.drawnRows = lines.length;
    this.cursorRow = boxCursorRow;
  }

  private clearBox(): void {
    if (this.drawnRows === 0) return;
    let out = '\r';
    if (this.cursorRow > 0) out += `\x1b[${this.cursorRow}A`;
    for (let row = 0; row < this.drawnRows; row++) {
      out += '\x1b[2K';
      if (row < this.drawnRows - 1) out += '\x1b[1B';
    }
    if (this.drawnRows > 1) out += `\x1b[${this.drawnRows - 1}A`;
    out += '\r';
    this.output.write(out);
    this.drawnRows = 0;
    this.cursorRow = 0;
  }
}
