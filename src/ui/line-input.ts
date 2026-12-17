import { createInterface, type Interface } from 'node:readline';

/** Line source for the chat loop. Replaceable in tests. */
export interface LineInput {
  readonly interactive: boolean;
  next(promptText?: string): Promise<string | null>;
  onInterrupt(handler: () => void): void;
  close(): void;
}

/**
 * readline-based input. Works for TTY chat and for piped stdin.
 * On a TTY, Ctrl+C emits an interrupt event. The chat session decides whether
 * to stop the streaming reply or close the input.
 */
export class ReadlineInput implements LineInput {
  readonly interactive: boolean;
  private readonly rl: Interface;
  private readonly output: NodeJS.WriteStream;
  private readonly queue: string[] = [];
  private readonly waiters: Array<(line: string | null) => void> = [];
  private closed = false;
  private interruptHandler: (() => void) | null = null;

  constructor(input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout) {
    this.output = output;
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

  next(promptText?: string): Promise<string | null> {
    const queued = this.queue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    if (this.closed) return Promise.resolve(null);
    if (this.interactive && promptText) {
      this.rl.setPrompt(promptText);
      this.rl.prompt();
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  onInterrupt(handler: () => void): void {
    this.interruptHandler = handler;
  }

  close(): void {
    if (!this.closed) this.rl.close();
  }
}
