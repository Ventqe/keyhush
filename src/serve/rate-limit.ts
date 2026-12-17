/** Default pairing attempts allowed per client IP in one window. */
export const DEFAULT_PAIRING_RATE_LIMIT_MAX = 20;
/** Default pairing rate-limit window: five minutes. */
export const DEFAULT_PAIRING_RATE_LIMIT_WINDOW_MS = 5 * 60_000;

export interface SlidingWindowRateLimiterOptions {
  /** Maximum attempts allowed inside the window. Values below 1 become 1. */
  max: number;
  /** Window length in milliseconds. Values below 1 become 1. */
  windowMs: number;
  now?: () => number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Whole seconds until the next attempt is allowed. Set only when blocked. */
  retryAfterSeconds?: number;
  /** Attempts left in the current window after this allowed attempt. */
  remaining?: number;
}

function positiveInt(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.floor(value);
}

/**
 * Small in-memory sliding-window limiter. It stores only timestamps per key,
 * drops old entries, and has no external dependencies.
 */
export class SlidingWindowRateLimiter {
  readonly max: number;
  readonly windowMs: number;
  private readonly now: () => number;
  // Timestamps in milliseconds per key. No user text or secret is stored.
  private readonly hits = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.max = positiveInt(options.max, 1);
    this.windowMs = positiveInt(options.windowMs, 1);
    this.now = options.now ?? Date.now;
  }

  /**
   * Record one attempt for a key when the window has room.
   * Blocked attempts are not recorded, so a client cannot extend its own lock
   * by retrying.
   */
  check(key: string): RateLimitDecision {
    const current = this.now();
    const cutoff = current - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((stamp) => stamp > cutoff);

    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      const oldest = recent[0] ?? current;
      const waitMs = Math.max(1, oldest + this.windowMs - current);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
    }

    recent.push(current);
    this.hits.set(key, recent);
    return { allowed: true, remaining: Math.max(0, this.max - recent.length) };
  }

  /** Drop empty or expired buckets. Safe to call on a timer. */
  prune(): void {
    const current = this.now();
    const cutoff = current - this.windowMs;
    for (const [key, stamps] of this.hits) {
      const recent = stamps.filter((stamp) => stamp > cutoff);
      if (recent.length === 0) this.hits.delete(key);
      else this.hits.set(key, recent);
    }
  }

  /** Number of keys currently tracked. Used by tests and maintenance. */
  size(): number {
    return this.hits.size;
  }
}
