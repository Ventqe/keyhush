import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { ChatMessage } from '../providers/types.js';
import type { ProviderId } from '../providers/types.js';

/** Pairing codes expire after five minutes. */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;
/** A paired phone session expires after 12 hours. */
export const SESSION_TTL_MS = 12 * 60 * 60_000;
/** Wrong codes allowed before pairing locks until the server restarts. */
export const MAX_PAIRING_ATTEMPTS = 5;

export type PairingState = 'active' | 'used' | 'locked' | 'expired';

export interface SessionMessage extends ChatMessage {
  /** Set on assistant messages so the phone can show which model answered. */
  providerId?: ProviderId;
  model?: string;
}

export interface SessionRecord {
  /** SHA-256 of the session token, hex. The raw token is never stored on the PC. */
  readonly tokenHash: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly history: SessionMessage[];
  /** Set while this session has a streaming reply in flight. */
  activeAbort: AbortController | null;
}

export type PairResult =
  | { ok: true; token: string; expiresAt: number }
  | {
      ok: false;
      reason: 'invalid' | 'expired' | 'used' | 'locked';
      message: string;
      attemptsLeft?: number;
    };

export interface PairingManagerOptions {
  now?: () => number;
  codeTtlMs?: number;
  sessionTtlMs?: number;
  maxAttempts?: number;
  /** Fixed code for tests. Must be six digits; otherwise a random code is made. */
  code?: string;
}

/** SHA-256 of a session token. Only this hash is kept in memory on the PC. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function safeEqualCode(a: string, b: string): boolean {
  const left = createHash('sha256').update(a, 'utf8').digest();
  const right = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(left, right);
}

function randomPairingCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

const EXPIRED_MESSAGE = 'The pairing code has expired. Restart keyhush serve on the PC for a new code.';
const USED_MESSAGE = 'This pairing code was already used. Restart keyhush serve on the PC for a new code.';
const LOCKED_MESSAGE = 'Too many wrong codes. Pairing is locked. Restart keyhush serve on the PC for a new code.';

/**
 * One-time pairing code and hashed phone sessions.
 * The pairing code is shown once in the PC terminal. It is single-use,
 * expires after a few minutes, and locks after several wrong tries.
 */
export class PairingManager {
  /** The code shown in the PC terminal. It is valid only while state is "active". */
  readonly code: string;
  readonly codeTtlMs: number;
  readonly sessionTtlMs: number;
  readonly maxAttempts: number;

  private readonly now: () => number;
  private readonly issuedAt: number;
  private readonly codeExpiresAt: number;
  private readonly sessions = new Map<string, SessionRecord>();
  private state: PairingState = 'active';
  private attempts = 0;

  constructor(options: PairingManagerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.codeTtlMs = options.codeTtlMs ?? PAIRING_CODE_TTL_MS;
    this.sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;
    this.maxAttempts = options.maxAttempts ?? MAX_PAIRING_ATTEMPTS;
    this.code = options.code && /^\d{6}$/.test(options.code) ? options.code : randomPairingCode();
    this.issuedAt = this.now();
    this.codeExpiresAt = this.issuedAt + this.codeTtlMs;
  }

  /** Current state of the pairing code. Expiry is checked against the clock. */
  pairingState(): PairingState {
    if (this.state === 'active' && this.now() >= this.codeExpiresAt) {
      this.state = 'expired';
    }
    return this.state;
  }

  /**
   * Try to pair with a code. On success the code is used up and a new
   * random session token is returned once. Only its hash is stored.
   */
  pair(input: unknown): PairResult {
    const current = this.pairingState();
    if (current === 'used') return { ok: false, reason: 'used', message: USED_MESSAGE };
    if (current === 'locked') return { ok: false, reason: 'locked', message: LOCKED_MESSAGE };
    if (current === 'expired') return { ok: false, reason: 'expired', message: EXPIRED_MESSAGE };

    const code = typeof input === 'string' ? input.trim() : '';
    const wellFormed = /^\d{6}$/.test(code);
    if (!wellFormed || !safeEqualCode(code, this.code)) {
      this.attempts += 1;
      if (this.attempts >= this.maxAttempts) {
        this.state = 'locked';
        return { ok: false, reason: 'locked', message: LOCKED_MESSAGE };
      }
      const attemptsLeft = this.maxAttempts - this.attempts;
      return {
        ok: false,
        reason: 'invalid',
        attemptsLeft,
        message: `Wrong code. ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left before pairing locks.`,
      };
    }

    this.state = 'used';
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const createdAt = this.now();
    const expiresAt = createdAt + this.sessionTtlMs;
    this.sessions.set(tokenHash, { tokenHash, createdAt, expiresAt, history: [], activeAbort: null });
    return { ok: true, token, expiresAt };
  }

  /** Look up a session by its raw token. Expired sessions are removed. */
  authenticate(token: string | null | undefined): SessionRecord | null {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    const tokenHash = hashToken(token);
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    if (this.now() >= session.expiresAt) {
      session.activeAbort?.abort();
      this.sessions.delete(tokenHash);
      return null;
    }
    return session;
  }

  /** Revoke one session by raw token. Returns true when a session was removed. */
  revoke(token: string): boolean {
    const tokenHash = hashToken(token);
    const session = this.sessions.get(tokenHash);
    if (!session) return false;
    session.activeAbort?.abort();
    this.sessions.delete(tokenHash);
    return true;
  }

  /** Revoke every session and stop any streaming replies. Returns the count removed. */
  revokeAll(): number {
    const count = this.sessions.size;
    for (const session of this.sessions.values()) {
      session.activeAbort?.abort();
    }
    this.sessions.clear();
    return count;
  }

  /** Remove expired sessions. Returns the count removed. */
  pruneExpired(): number {
    const now = this.now();
    let removed = 0;
    for (const [hash, session] of this.sessions) {
      if (now >= session.expiresAt) {
        session.activeAbort?.abort();
        this.sessions.delete(hash);
        removed += 1;
      }
    }
    return removed;
  }

  /** Stored token hashes (never raw tokens). Used by tests and shutdown cleanup. */
  sessionHashes(): string[] {
    return [...this.sessions.keys()];
  }

  /** Number of sessions currently stored, including not-yet-pruned expired ones. */
  sessionCount(): number {
    return this.sessions.size;
  }
}
