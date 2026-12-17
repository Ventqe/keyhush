import { createInterface, type Interface } from 'node:readline';
import { plainStyle, type Style } from './style.js';

/** Line source for the chat loop. Replaceable in tests. */
export interface LineInput {
  readonly interactive: boolean;
  /** Apply a new theme/style without replacing the input. */
  setStyle(style: Style): void;
  next(promptText?: string): Promise<string | null>;
  onInterrupt(handler: () => void): void;
  close(): void;
}

/**
 * readline-based input. Works for TTY chat and for piped stdin.
 * On a TTY, Ctrl+C emits an interrupt event. The chat session decides whether
 * to stop the streaming reply or close the input.
 * A line ending in a backslash continues on the next line (multi-line fallback).
 */
export class ReadlineInput implements LineInput {
  readonly interactive: boolean;
  private readonly rl: Interface;
  private readonly output: NodeJS.WriteStream;
  private style: Style;
  private readonly queue: string[] = [];
  private readonly waiters: Array<(line: string | null) => void> = [];
  private closed = false;
  private interruptHandler: (() => void) | null = null;

  constructor(
    input: NodeJS.ReadStream = process.stdin,
    output: NodeJS.WriteStream = process.stdout,
    style?: Style,
  ) {
    this.output = output;
    this.style = style ?? plainStyle;
    this.interactive = Boolean(input.isTTY && output.isTTY);
    this.rl = createInterface({ input, output, terminal: this.interactive, historySize: 100 });

    this.rl.on('line', (line) => {
      const waiter = this.waiters.shift();
      if (waiter) waiter(line);
      else this.queue.push(line);
    });

    this.rl.on('close', () => {
      this.closed = true;
      for (const waiter of this.waiters.splice(0)) waiter(null);
    });

    if (this.interactive) {
      this.rl.on('SIGINT', () => {
        this.output.write('\n');
        if (this.interruptHandler) this.interruptHandler();
        else this.close();
      });
    }
  }

  setStyle(style: Style): void {
    this.style = style;
  }

  private readRaw(promptText?: string): Promise<string | null> {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.closed) return Promise.resolve(null);
    if (this.interactive && promptText) {
      this.rl.setPrompt(promptText);
      this.rl.prompt();
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async next(promptText?: string): Promise<string | null> {
    let line = await this.readRaw(promptText);
    if (line === null) return null;
    let result = line;
    while (/\\[ \t]*$/.test(result)) {
      result = result.replace(/\\[ \t]*$/, '');
      const continuation = await this.readRaw(this.interactive ? this.style.dim('  … ') : undefined);
      if (continuation === null) break;
      result += `\n${continuation}`;
    }
    return result;
  }

  onInterrupt(handler: () => void): void {
    this.interruptHandler = handler;
  }

  close(): void {
    if (!this.closed) this.rl.close();
  }
}
