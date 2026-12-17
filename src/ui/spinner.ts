import { plainStyle, type Style } from './style.js';

export const SPINNER_WORDS = [
  'Simmering…',
  'Cooking…',
  'Thinking…',
  'Brewing…',
  'Hushing…',
  'Marinating…',
  'Whipping something up…',
  'Percolating…',
] as const;

export const SPINNER_FRAMES = ['·', '✢', '✳', '✶', '✻', '✽'] as const;

/** Pick one spinner word at random for each request. */
export function pickSpinnerWord(random: () => number = Math.random): string {
  const value = random();
  const scaled = Number.isFinite(value) ? Math.floor(value * SPINNER_WORDS.length) : 0;
  const index = Math.min(SPINNER_WORDS.length - 1, Math.max(0, scaled));
  return SPINNER_WORDS[index] ?? 'Thinking…';
}

export type IntervalFn = (callback: () => void, ms: number) => unknown;
export type ClearIntervalFn = (handle: unknown) => void;

export interface SpinnerOptions {
  out: (text: string) => void;
  enabled?: boolean;
  style?: Style;
  accessible?: boolean;
  intervalMs?: number;
  random?: () => number;
  word?: string;
  setIntervalFn?: IntervalFn;
  clearIntervalFn?: ClearIntervalFn;
}

/**
 * Small terminal spinner shown while the model is thinking.
 * It uses carriage-return redraws, so it must stay off when stdout is not a TTY.
 */
export class Spinner {
  readonly word: string;
  private readonly out: (text: string) => void;
  private readonly enabled: boolean;
  private readonly style: Style;
  private readonly intervalMs: number;
  private readonly setIntervalFn: IntervalFn;
  private readonly clearIntervalFn: ClearIntervalFn;
  private handle: unknown = null;
  private frame = 0;
  private active = false;

  constructor(options: SpinnerOptions) {
    this.out = options.out;
    const styleAccessible = (options.style as { accessible?: boolean } | undefined)?.accessible === true;
    this.enabled = (options.enabled ?? true) && options.accessible !== true && !styleAccessible;
    this.style = options.style ?? plainStyle;
    this.intervalMs = options.intervalMs ?? 120;
    this.word = options.word ?? pickSpinnerWord(options.random);
    this.setIntervalFn = options.setIntervalFn ?? ((callback, ms) => setInterval(callback, ms));
    this.clearIntervalFn =
      options.clearIntervalFn ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
  }

  get running(): boolean {
    return this.active;
  }

  start(): void {
    if (!this.enabled || this.active) return;
    this.active = true;
    this.frame = 0;
    this.draw();
    this.handle = this.setIntervalFn(() => {
      if (!this.active) return;
      this.frame = (this.frame + 1) % SPINNER_FRAMES.length;
      this.draw();
    }, this.intervalMs);
  }

  /** Stop the timer and erase the spinner line. Safe to call more than once. */
  stop(): void {
    if (!this.active) return;
    this.active = false;
    if (this.handle !== null) this.clearIntervalFn(this.handle);
    this.handle = null;
    this.out('\r\x1b[2K');
  }

  private draw(): void {
    const mark = SPINNER_FRAMES[this.frame] ?? SPINNER_FRAMES[0];
    this.out(`\r\x1b[2K${this.style.teal(mark)} ${this.style.dim(this.word)}`);
  }
}
