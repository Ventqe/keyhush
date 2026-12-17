import { createInterface } from 'node:readline';
import { KeyhushError } from '../errors.js';
import { createStyle, type Style } from './style.js';

export class CancelledError extends Error {
  constructor() {
    super('Setup cancelled.');
    this.name = 'CancelledError';
  }
}

export interface AskOptions {
  defaultValue?: string;
  allowEmpty?: boolean;
}

export interface Choice<T> {
  label: string;
  value: T;
  hint?: string;
}

/** Small UI surface used by the setup wizard. Replaceable in tests. */
export interface Prompter {
  say(text?: string): void;
  ask(question: string, options?: AskOptions): Promise<string | null>;
  askSecret(question: string): Promise<string | null>;
  choose<T>(question: string, choices: readonly Choice<T>[], defaultIndex?: number): Promise<T | null>;
}

/**
 * Real terminal prompter.
 * - ask() uses normal line input.
 * - askSecret() switches the TTY to raw mode so pasted keys stay hidden.
 * - choose() prints a numbered menu and reads a number.
 */
export class TerminalPrompter implements Prompter {
  private readonly input: NodeJS.ReadStream;
  private readonly output: NodeJS.WriteStream;
  private readonly style: Style;

  constructor(
    input: NodeJS.ReadStream = process.stdin,
    output: NodeJS.WriteStream = process.stdout,
    style: Style = createStyle(output),
  ) {
    if (!input.isTTY) {
      throw new KeyhushError('Setup needs an interactive terminal so it can hide your API key.', {
        hint: 'Run `keyhush init` in a terminal. In scripts, use environment variables such as GROQ_API_KEY instead.',
      });
    }
    this.input = input;
    this.output = output;
    this.style = style;
  }

  say(text = ''): void {
    this.output.write(`${text}\n`);
  }

  private askOnce(question: string): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const rl = createInterface({ input: this.input, output: this.output, terminal: true });
      let settled = false;
      const finish = (value: string | null) => {
        if (settled) return;
        settled = true;
        rl.close();
        resolve(value);
      };
      rl.once('SIGINT', () => {
        if (settled) return;
        settled = true;
        rl.close();
        reject(new CancelledError());
      });
      rl.once('close', () => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      });
      rl.question(question, (answer) => finish(answer));
    });
  }

  async ask(question: string, options: AskOptions = {}): Promise<string | null> {
    for (;;) {
      const raw = await this.askOnce(question);
      if (raw === null) return null;
      const trimmed = raw.trim();
      if (trimmed) return trimmed;
      if (options.defaultValue !== undefined) return options.defaultValue;
      if (options.allowEmpty) return '';
      this.say('Please enter a value.');
    }
  }

  /** Read a secret with echo turned off. Shows one * per character. */
  async askSecret(question: string): Promise<string | null> {
    const stdin = this.input;
    const stdout = this.output;
    const wasRaw = Boolean(stdin.isRaw);
    // Turn off terminal echo BEFORE the prompt appears. Otherwise a very fast
    // paste can be echoed by the terminal driver before raw mode is active.
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    stdout.write(question);

    return new Promise((resolve, reject) => {
      let value = '';
      let settled = false;

      const finish = (result: string | null, cancelled = false) => {
        if (settled) return;
        settled = true;
        stdin.off('data', onData);
        stdin.off('end', onEnd);
        try {
          if (!wasRaw) stdin.setRawMode(false);
        } catch {
          // ignore: terminal may already be closed
        }
        stdout.write('\n');
        if (cancelled) reject(new CancelledError());
        else resolve(result);
      };

      const onEnd = () => finish(null);

      const eraseOne = () => {
        value = value.slice(0, -1);
        stdout.write('\b \b');
      };

      let escapeBuffer = '';
      const onData = (chunk: string | Buffer) => {
        const incoming = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        const text = escapeBuffer + incoming;
        escapeBuffer = '';
        let i = 0;
        while (i < text.length) {
          if (settled) return;
          const ch = text[i] ?? '';
          if (ch === '\x03') {
            // Ctrl+C
            finish(null, true);
            return;
          }
          if (ch === '\r' || ch === '\n') {
            finish(value);
            return;
          }
          if (ch === '\x7f' || ch === '\b') {
            if (value.length > 0) eraseOne();
            i++;
            continue;
          }
          if (ch === '\x15') {
            // Ctrl+U: clear the line
            while (value.length > 0) eraseOne();
            i++;
            continue;
          }
          if (ch === '\x1b') {
            // Skip escape sequences such as arrow keys and terminal paste markers.
            // If a sequence is split across chunks, keep the tail for the next chunk.
            const rest = text.slice(i);
            const next = rest[1];
            if (next === undefined) {
              escapeBuffer = rest;
              return;
            }
            if (next === '[') {
              let end = 2;
              while (end < rest.length) {
                const code = (rest[end] ?? '').charCodeAt(0);
                if (code >= 0x40 && code <= 0x7e) break;
                end++;
              }
              if (end >= rest.length) {
                escapeBuffer = rest;
                return;
              }
              i += end + 1;
              continue;
            }
            if (next === 'O') {
              if (rest.length < 3) {
                escapeBuffer = rest;
                return;
              }
              i += 3;
              continue;
            }
            // Lone ESC before another key: skip the ESC and process the next character.
            i++;
            continue;
          }
          if (ch < ' ') {
            i++;
            continue;
          }
          value += ch;
          stdout.write('*');
          i++;
        }
      };

      stdin.on('data', onData);
      stdin.once('end', onEnd);
    });
  }

  async choose<T>(question: string, choices: readonly Choice<T>[], defaultIndex = 0): Promise<T | null> {
    this.say(question);
    const fallback = choices[defaultIndex];
    choices.forEach((choice, index) => {
      const marker = index === defaultIndex ? (this.style.accessible ? '>' : this.style.cyan('❯')) : ' ';
      const hint = choice.hint ? `  ${this.style.dim(choice.hint)}` : '';
      this.say(`  ${marker} ${index + 1}) ${choice.label}${hint}`);
    });

    for (;;) {
      const raw = await this.askOnce(`Select 1-${choices.length}${fallback ? ` [${defaultIndex + 1}]` : ''}: `);
      if (raw === null) return null;
      const trimmed = raw.trim();
      if (!trimmed) {
        if (fallback) return fallback.value;
        this.say(`Enter a number from 1 to ${choices.length}.`);
        continue;
      }
      const number = Number(trimmed);
      if (Number.isInteger(number) && number >= 1 && number <= choices.length) {
        const picked = choices[number - 1];
        if (picked) return picked.value;
      }
      const byValue = choices.find(
        (choice) => typeof choice.value === 'string' && choice.value.toLowerCase() === trimmed.toLowerCase(),
      );
      if (byValue) return byValue.value;
      this.say(`Enter a number from 1 to ${choices.length}.`);
    }
  }
}
