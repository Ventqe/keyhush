import { getCompletion, type CompletionContext } from './completion.js';
import type { LineInput } from './line-input.js';
import type { Style } from './style.js';

export interface PlainInputOptions {
  /** Prompt used when next() is called without one. Must be plain text. */
  prompt?: string;
  completion?: CompletionContext;
}

const ANSI_PATTERN = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)|[@-_])/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

/**
 * Screen-reader friendly line input.
 *
 * Prints only plain text (no ANSI escape codes, no cursor rewrites), echoes
 * typed characters manually, and supports Tab completion, Ctrl+C interrupts
 * and Ctrl+D exit. Backspace emits `\b \b`, not a colour/control escape.
 */
export class PlainInput implements LineInput {
  readonly interactive: boolean;
  private readonly input: NodeJS.ReadStream;
  private readonly output: NodeJS.WriteStream;
  private readonly defaultPrompt: string;
  private completion: CompletionContext;
  private readonly queue: string[] = [];
  private waiting: { resolve: (value: string | null) => void } | null = null;
  private interruptHandler: (() => void) | null = null;
  private buffer: string[] = [];
  private cursor = 0;
  private currentPrompt = '';
  private pending = '';
  /** Hidden draft used when input arrives while no prompt is waiting. */
  private idleBuffer: string[] = [];
  private rawEnabled = false;
  private closed = false;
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

  constructor(
    input: NodeJS.ReadStream = process.stdin,
    output: NodeJS.WriteStream = process.stdout,
    options: PlainInputOptions = {},
  ) {
    this.input = input;
    this.output = output;
    this.defaultPrompt = stripAnsi(options.prompt ?? '');
    this.completion = options.completion ?? {};
    this.interactive = Boolean(input.isTTY && output.isTTY);
    input.setEncoding?.('utf8');
    input.on('data', this.onData);
    input.once('end', this.onEnd);
  }

  async next(promptText?: string): Promise<string | null> {
    let line = await this.readRaw(promptText);
    if (line === null) return null;
    let result = line;
    while (/\\[ \t]*$/.test(result)) {
      result = result.replace(/\\[ \t]*$/, '');
      const continuation = await this.readRaw('  ... ');
      if (continuation === null) break;
      result += `\n${continuation}`;
    }
    return result;
  }

  private readRaw(promptText?: string): Promise<string | null> {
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
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);

    this.buffer = [];
    this.cursor = 0;
    this.suggestions = [];
    this.idleBuffer = [];
    this.currentPrompt = stripAnsi(promptText ?? this.defaultPrompt);
    return new Promise((resolve) => {
      this.waiting = { resolve };
      if (this.currentPrompt) this.output.write(this.currentPrompt);
    });
  }

  onInterrupt(handler: () => void): void {
    this.interruptHandler = handler;
  }

  // PlainInput never emits styling, so a theme change needs no other work.
  setStyle(_style: Style): void {}

  setCompletionContext(context: CompletionContext): void {
    this.completion = context;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.input.off('data', this.onData);
    this.input.off('end', this.onEnd);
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

  private processPending(): void {
    const text = this.pending;
    this.pending = '';
    let index = 0;

    while (index < text.length) {
      const ch = text[index] ?? '';
      const idle = this.waiting === null;

      if (ch === '\x1b') {
        const rest = text.slice(index);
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
          // Ignore arrow keys and other terminal sequences; no output.
          index = end + 1;
          continue;
        }
        // Ignore Alt+key.
        index += 2;
        continue;
      }

      if (ch === '\x03') {
        this.pending = '';
        this.buffer = [];
        this.cursor = 0;
        this.suggestions = [];
        this.idleBuffer = [];
        if (!idle) this.output.write('\n');
        if (this.interruptHandler) this.interruptHandler();
        else this.close();
        return;
      }

      if (idle) {
        // Typing during a reply: collect complete lines without echoing or
        // submitting them. The next prompt consumes them in order.
        if (ch === '\r') {
          if (text[index + 1] === '\n') index++;
          const value = this.idleBuffer.join('');
          this.idleBuffer = [];
          this.queue.push(value);
          index++;
          continue;
        }
        if (ch === '\n') {
          const value = this.idleBuffer.join('');
          this.idleBuffer = [];
          this.queue.push(value);
          index++;
          continue;
        }
        if (ch === '\x7f' || ch === '\b') {
          this.idleBuffer.pop();
          index++;
          continue;
        }
        if (ch === '\t' || ch === '\x04' || ch < ' ') {
          index++;
          continue;
        }
        this.idleBuffer.push(ch);
        index++;
        continue;
      }

      if (ch === '\x04') {
        if (this.waiting && this.buffer.length === 0) {
          this.close();
          return;
        }
        index++;
        continue;
      }

      if (ch === '\r') {
        if (text[index + 1] === '\n') index++;
        this.submit();
        index++;
        continue;
      }
      if (ch === '\n') {
        this.submit();
        index++;
        continue;
      }

      if (ch === '\x7f' || ch === '\b') {
        if (this.buffer.length > 0) {
          this.buffer.pop();
          this.cursor = this.buffer.length;
          this.suggestions = [];
          this.output.write('\b \b');
        }
        index++;
        continue;
      }

      if (ch === '\t') {
        this.handleTab();
        index++;
        continue;
      }

      if (ch < ' ') {
        index++;
        continue;
      }

      this.buffer.push(ch);
      this.cursor = this.buffer.length;
      this.suggestions = [];
      this.output.write(ch);
      index++;
    }
  }

  private handleTab(): void {
    const current = this.buffer.join('');
    const result = getCompletion(current, current.length, this.completion);
    this.suggestions = result.suggestions;
    if (!result.matched) return;

    if (result.suggestions.length === 1) {
      this.buffer = Array.from(result.line);
      this.cursor = this.buffer.length;
      this.suggestions = [];
      if (result.line.startsWith(current)) {
        const suffix = result.line.slice(current.length);
        if (suffix) this.output.write(suffix);
      } else {
        this.output.write('\n');
        this.writePromptAndBuffer();
      }
      return;
    }

    this.output.write('\n');
    for (const suggestion of result.suggestions) {
      this.output.write(`  ${suggestion}\n`);
    }
    this.writePromptAndBuffer();
  }

  private writePromptAndBuffer(): void {
    this.output.write(`${this.currentPrompt}${this.buffer.join('')}`);
  }

  private submit(): void {
    const value = this.buffer.join('');
    this.buffer = [];
    this.cursor = 0;
    this.suggestions = [];
    this.output.write('\n');
    const waiter = this.waiting;
    this.waiting = null;
    if (waiter) waiter.resolve(value);
    else this.queue.push(value);
  }
}
