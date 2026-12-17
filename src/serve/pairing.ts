import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { ChatMessage } from '../providers/types.js';
import type { ProviderId } from '../providers/types.js';

/** Pairing codes expire after five minutes. */
export const PAIRING_CODE_TTL_MS = 5 * 60_000;
/** A paired phone session expires after 12 hours. */
export const SESSION_TTL_MS = 12 * 60 * 60_000;
/** Wrong codes allowed for one client before its short cooldown starts. */
export const MAX_PAIRING_ATTEMPTS = 5;
/** Short per-client cooldown after too many wrong codes. */
export const PAIRING_LOCKOUT_MS = 60_000;
/** Brief same-client retry window so a lost pairing response can be retried. */
export const PAIRING_RETRY_WINDOW_MS = 15_000;

export type PairingState = 'active' | 'used' | 'expired';
export type PairingRotateReason = 'expired' | 'unpaired' | 'locked';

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
  /** Reserved synchronously before awaits so only one chat or command runs at a time. */
  busy: 'chat' | 'command' | null;
  /** Set when the session is revoked, expired or cleared so in-flight work stops. */
  revoked: boolean;
}

export type PairResult =
  | { ok: true; token: string; expiresAt: number }
  | {
      ok: false;
      reason: 'invalid' | 'expired' | 'used' | 'locked';
      message: string;
      attemptsLeft?: number;
      retryAfterSeconds?: number;
    };

export interface PairingManagerOptions {
  now?: () => number;
  codeTtlMs?: number;
  sessionTtlMs?: number;
  maxAttempts?: number;
  /** Per-client cooldown after too many wrong codes. */
  lockoutMs?: number;
  /** Brief same-client retry window for a lost pairing response. Zero disables it. */
  retryWindowMs?: number;
  /** Called whenever the pairing code rotates to a fresh code. */
  onCodeRotated?: (code: string, reason: PairingRotateReason) => void;
  /** Fixed code for tests. Must be six digits; otherwise a random code is made. */
  code?: string;
}

interface ClientFailures {
  failures: number;
  /** Epoch milliseconds until this client may try again. Zero means not locked. */
  lockedUntil: number;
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

function positiveInt(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.floor(value);
}

function nonNegativeInt(value: number, fallback: number): number {
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
}

const EXPIRED_MESSAGE =
  'The pairing code has expired. Use the new code shown in the keyhush terminal on the PC.';
const USED_MESSAGE =
  'This pairing code was already used. Use the new code shown in the keyhush terminal on the PC.';

function lockedMessage(retryAfterSeconds: number): string {
  return `Too many wrong codes. Pairing is locked for this device for ${retryAfterSeconds} ${
    retryAfterSeconds === 1 ? 'second' : 'seconds'
  }.`;
}

/**
 * One-time pairing code and hashed phone sessions.
 * The pairing code is shown once in the PC terminal. It is single-use,
 * expires after a few minutes, and gives each client a short cooldown after
 * several wrong tries. Rotation prints a fresh code on the PC.
 */
export class PairingManager {
  readonly codeTtlMs: number;
  readonly sessionTtlMs: number;
  readonly maxAttempts: number;
  readonly lockoutMs: number;
  readonly retryWindowMs: number;

  private readonly now: () => number;
  private readonly onCodeRotated?: (code: string, reason: PairingRotateReason) => void;
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly clients = new Map<string, ClientFailures>();
  private currentCode: string;
  private codeExpiresAtMs: number;
  private state: PairingState = 'active';
  private usedAt: number | null = null;
  private usedClientKey: string | null = null;
  private usedTokenHash: string | null = null;

  constructor(options: PairingManagerOptions = {}) {
    this.now = options.now ?? Date.now;
    this.codeTtlMs = options.codeTtlMs ?? PAIRING_CODE_TTL_MS;
    this.sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;
    this.maxAttempts = options.maxAttempts ?? MAX_PAIRING_ATTEMPTS;
    this.lockoutMs = positiveInt(options.lockoutMs ?? PAIRING_LOCKOUT_MS, PAIRING_LOCKOUT_MS);
    this.retryWindowMs = nonNegativeInt(
      options.retryWindowMs ?? PAIRING_RETRY_WINDOW_MS,
      PAIRING_RETRY_WINDOW_MS,
    );
    this.onCodeRotated = options.onCodeRotated;
    this.currentCode = options.code && /^\d{6}$/.test(options.code) ? options.code : randomPairingCode();
    this.codeExpiresAtMs = this.now() + this.codeTtlMs;
  }

  /** The code currently shown in the PC terminal. */
  get code(): string {
    return this.currentCode;
  }

  /** Epoch milliseconds when the current code expires. */
  get codeExpiresAt(): number {
    return this.codeExpiresAtMs;
  }

  /** Epoch milliseconds when a used code's brief retry window ends, or null. */
  get retryEndsAt(): number | null {
    return this.usedAt === null ? null : this.usedAt + this.retryWindowMs;
  }

  /** Current state of the pairing code. Expiry is checked against the clock. */
  pairingState(): PairingState {
    if (this.state === 'active' && this.now() >= this.codeExpiresAtMs) {
      this.state = 'expired';
    }
    return this.state;
  }

  /**
   * Rotate to a fresh six-digit code and re-arm pairing. Clears failed-attempt
   * counts and used-retry state, but keeps every active per-client cooldown so
   * one client's rotation cannot free another locked client.
   */
  rotateCode(reason: PairingRotateReason): string {
    return this.rotateCodeInternal(reason);
  }

  private rotateCodeInternal(reason: PairingRotateReason): string {
    const current = this.now();
    let next = randomPairingCode();
    for (let tries = 0; next === this.currentCode && tries < 20; tries++) {
      next = randomPairingCode();
    }
    const activeCooldowns = new Map<string, ClientFailures>();
    for (const [key, bucket] of this.clients) {
      if (bucket.lockedUntil > current) {
        activeCooldowns.set(key, { failures: 0, lockedUntil: bucket.lockedUntil });
      }
    }
    this.clients.clear();
    for (const [key, bucket] of activeCooldowns) this.clients.set(key, bucket);
    this.currentCode = next;
    this.codeExpiresAtMs = current + this.codeTtlMs;
    this.state = 'active';
    this.usedAt = null;
    this.usedClientKey = null;
    this.usedTokenHash = null;
    this.onCodeRotated?.(this.currentCode, reason);
    return this.currentCode;
  }

  private issueSession(now: number): { token: string; tokenHash: string; expiresAt: number } {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(token);
    const expiresAt = now + this.sessionTtlMs;
    this.sessions.set(tokenHash, {
      tokenHash,
      createdAt: now,
      expiresAt,
      history: [],
      activeAbort: null,
      busy: null,
      revoked: false,
    });
    return { token, tokenHash, expiresAt };
  }

  /**
   * Try to pair with a code for one client. On success the code is used up and
   * a new random session token is returned once. Only its hash is stored.
   * A lost response can be retried briefly by the same client, which revokes
   * the previous token and issues a fresh one.
   */
  pair(input: unknown, clientKey = 'local'): PairResult {
    const client = clientKey || 'unknown';
    const now = this.now();
    const existingClient = this.clients.get(client);
    if (existingClient && existingClient.lockedUntil > 0) {
      if (now < existingClient.lockedUntil) {
        const retryAfterSeconds = Math.max(1, Math.ceil((existingClient.lockedUntil - now) / 1000));
        return {
          ok: false,
          reason: 'locked',
          message: lockedMessage(retryAfterSeconds),
          retryAfterSeconds,
        };
      }
      existingClient.lockedUntil = 0;
      existingClient.failures = 0;
    }

    const current = this.pairingState();
    if (current === 'used') {
      const code = typeof input === 'string' ? input.trim() : '';
      const wellFormed = /^\d{6}$/.test(code);
      const retryAllowed =
        this.usedAt !== null &&
        this.usedClientKey === client &&
        now - this.usedAt <= this.retryWindowMs &&
        this.retryWindowMs > 0;
      if (retryAllowed && wellFormed && safeEqualCode(code, this.currentCode)) {
        if (this.usedTokenHash) {
          const previous = this.sessions.get(this.usedTokenHash);
          previous?.activeAbort?.abort();
          this.sessions.delete(this.usedTokenHash);
        }
        const issued = this.issueSession(now);
        this.usedTokenHash = issued.tokenHash;
        return { ok: true, token: issued.token, expiresAt: issued.expiresAt };
      }
      return { ok: false, reason: 'used', message: USED_MESSAGE };
    }
    if (current === 'expired') return { ok: false, reason: 'expired', message: EXPIRED_MESSAGE };

    const code = typeof input === 'string' ? input.trim() : '';
    const wellFormed = /^\d{6}$/.test(code);
    if (!wellFormed || !safeEqualCode(code, this.currentCode)) {
      const bucket = existingClient ?? { failures: 0, lockedUntil: 0 };
      bucket.failures += 1;
      if (bucket.failures >= this.maxAttempts) {
        bucket.failures = 0;
        bucket.lockedUntil = now + this.lockoutMs;
        this.clients.set(client, bucket);
        this.rotateCodeInternal('locked');
        const retryAfterSeconds = Math.max(1, Math.ceil(this.lockoutMs / 1000));
        return {
          ok: false,
          reason: 'locked',
          message: lockedMessage(retryAfterSeconds),
          retryAfterSeconds,
        };
      }
      this.clients.set(client, bucket);
      const attemptsLeft = this.maxAttempts - bucket.failures;
      return {
        ok: false,
        reason: 'invalid',
        attemptsLeft,
        message: `Wrong code. ${attemptsLeft} ${attemptsLeft === 1 ? 'try' : 'tries'} left before pairing locks.`,
      };
    }

    this.clients.delete(client);
    this.state = 'used';
    this.usedAt = now;
    this.usedClientKey = client;
    const issued = this.issueSession(now);
    this.usedTokenHash = issued.tokenHash;
    return { ok: true, token: issued.token, expiresAt: issued.expiresAt };
  }

  /** Look up a session by its raw token. Expired sessions are removed. */
  authenticate(token: string | null | undefined): SessionRecord | null {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;
    const tokenHash = hashToken(token);
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    if (this.now() >= session.expiresAt) {
      session.revoked = true;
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
    session.revoked = true;
    session.activeAbort?.abort();
    this.sessions.delete(tokenHash);
    return true;
  }

  /** Revoke every session and stop any streaming replies. Returns the count removed. */
  revokeAll(): number {
    const count = this.sessions.size;
    for (const session of this.sessions.values()) {
      session.revoked = true;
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
        session.revoked = true;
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
