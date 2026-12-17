import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PAIRING_ATTEMPTS,
  PAIRING_CODE_TTL_MS,
  PAIRING_LOCKOUT_MS,
  PAIRING_RETRY_WINDOW_MS,
  PairingManager,
  SESSION_TTL_MS,
  hashToken,
} from '../src/serve/pairing.js';

test('pairing code works once per client and only the token hash is stored', () => {
  let now = 1_000_000;
  const manager = new PairingManager({ now: () => now, code: '246810' });
  assert.equal(manager.pairingState(), 'active');

  const wrong = manager.pair('111111');
  assert.equal(wrong.ok, false);
  if (!wrong.ok) {
    assert.equal(wrong.reason, 'invalid');
    assert.equal(wrong.attemptsLeft, MAX_PAIRING_ATTEMPTS - 1);
  }

  const paired = manager.pair('246810');
  assert.equal(paired.ok, true);
  if (!paired.ok) return;
  assert.match(paired.token, /^[A-Za-z0-9_-]{40,}$/);
  assert.equal(paired.expiresAt, now + SESSION_TTL_MS);
  assert.equal(manager.pairingState(), 'used');

  const hashes = manager.sessionHashes();
  assert.deepEqual(hashes, [hashToken(paired.token)]);
  assert.ok(!hashes.includes(paired.token));
  assert.ok(!JSON.stringify(hashes).includes(paired.token));

  const session = manager.authenticate(paired.token);
  assert.ok(session);
  assert.equal(session.expiresAt, paired.expiresAt);
  assert.equal(session.busy, null);

  // Another client cannot reuse the code inside the brief retry window.
  const otherClient = manager.pair('246810', 'other-ip');
  assert.equal(otherClient.ok, false);
  if (!otherClient.ok) {
    assert.equal(otherClient.reason, 'used');
    assert.match(otherClient.message, /already used/);
  }

  // After the brief retry window the same client also gets "used".
  now += PAIRING_RETRY_WINDOW_MS + 1;
  const reused = manager.pair('246810', 'local');
  assert.equal(reused.ok, false);
  if (!reused.ok) {
    assert.equal(reused.reason, 'used');
    assert.match(reused.message, /already used/);
  }
  assert.equal(manager.sessionCount(), 1);
  assert.equal(manager.authenticate('too-short'), null);
});

test('a lost pairing response can be retried briefly by the same client', () => {
  let now = 2_000_000;
  const manager = new PairingManager({ now: () => now, code: '246810' });
  const first = manager.pair('246810', '192.168.1.50');
  assert.equal(first.ok, true);
  if (!first.ok) return;

  now += PAIRING_RETRY_WINDOW_MS;
  const retried = manager.pair('246810', '192.168.1.50');
  assert.equal(retried.ok, true);
  if (!retried.ok) return;
  assert.notEqual(retried.token, first.token);
  assert.equal(manager.sessionCount(), 1);
  assert.equal(manager.authenticate(first.token), null);
  assert.ok(manager.authenticate(retried.token));
  assert.deepEqual(manager.sessionHashes(), [hashToken(retried.token)]);

  // The retry window is measured from the first success, not extended by retry.
  now += 1;
  const late = manager.pair('246810', '192.168.1.50');
  assert.equal(late.ok, false);
  if (!late.ok) assert.equal(late.reason, 'used');
  assert.equal(manager.sessionCount(), 1);
});

test('pairing code expires at its time limit and rotation re-arms it', () => {
  let now = 5_000;
  const rotated: Array<{ code: string; reason: string }> = [];
  const manager = new PairingManager({
    now: () => now,
    code: '135790',
    codeTtlMs: PAIRING_CODE_TTL_MS,
    onCodeRotated: (code, reason) => rotated.push({ code, reason }),
  });
  now += PAIRING_CODE_TTL_MS - 1;
  assert.equal(manager.pairingState(), 'active');
  now += 1;
  assert.equal(manager.pairingState(), 'expired');

  const result = manager.pair('135790');
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.reason, 'expired');
    assert.match(result.message, /expired/);
  }
  assert.equal(manager.sessionCount(), 0);
  assert.deepEqual(manager.sessionHashes(), []);

  const fresh = manager.rotateCode('expired');
  assert.match(fresh, /^\d{6}$/);
  assert.notEqual(fresh, '135790');
  assert.equal(manager.code, fresh);
  assert.equal(manager.pairingState(), 'active');
  assert.equal(manager.codeExpiresAt, now + PAIRING_CODE_TTL_MS);
  assert.deepEqual(rotated, [{ code: fresh, reason: 'expired' }]);

  const paired = manager.pair(fresh);
  assert.equal(paired.ok, true);
});

test('wrong tries lock only that client briefly, rotate the code, and re-arm', () => {
  let now = 1_000_000;
  const rotated: Array<{ code: string; reason: string }> = [];
  const manager = new PairingManager({
    now: () => now,
    code: '975310',
    maxAttempts: 5,
    lockoutMs: 5_000,
    onCodeRotated: (code, reason) => rotated.push({ code, reason }),
  });

  for (let attempt = 1; attempt < 5; attempt++) {
    const result = manager.pair('000000', 'ip-a');
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'invalid');
      assert.equal(result.attemptsLeft, 5 - attempt);
    }
  }

  const fifth = manager.pair('not-a-code', 'ip-a');
  assert.equal(fifth.ok, false);
  if (!fifth.ok) {
    assert.equal(fifth.reason, 'locked');
    assert.equal(fifth.retryAfterSeconds, 5);
    assert.match(fifth.message, /locked/i);
  }
  const newCode = manager.code;
  assert.notEqual(newCode, '975310');
  assert.equal(manager.pairingState(), 'active');
  assert.deepEqual(rotated, [{ code: newCode, reason: 'locked' }]);

  // The offending client stays in cooldown; retries do not extend it.
  const blocked = manager.pair(newCode, 'ip-a');
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.reason, 'locked');
    assert.equal(blocked.retryAfterSeconds, 5);
  }
  now += 2_000;
  const stillBlocked = manager.pair(newCode, 'ip-a');
  assert.equal(stillBlocked.ok, false);
  if (!stillBlocked.ok) {
    assert.equal(stillBlocked.reason, 'locked');
    assert.equal(stillBlocked.retryAfterSeconds, 3);
  }
  assert.equal(rotated.length, 1);

  // Another client is not affected by ip-a's cooldown and can pair with the new code.
  const other = manager.pair(newCode, 'ip-b');
  assert.equal(other.ok, true);
  if (other.ok) assert.ok(manager.authenticate(other.token));
  assert.equal(manager.sessionCount(), 1);
  assert.equal(manager.pair(newCode, 'ip-a').ok, false);
});

test("another client's lockout rotation keeps active cooldowns from other clients", () => {
  let now = 2_000_000;
  const manager = new PairingManager({
    now: () => now,
    code: '864209',
    maxAttempts: 1,
    lockoutMs: 60_000,
  });
  const locked = manager.pair('000000', 'ip-a');
  assert.equal(locked.ok, false);
  if (!locked.ok) assert.equal(locked.reason, 'locked');
  const firstFresh = manager.code;
  assert.notEqual(firstFresh, '864209');

  // ip-b triggers another rotation while ip-a still has time on its cooldown.
  const secondLock = manager.pair('111111', 'ip-b');
  assert.equal(secondLock.ok, false);
  if (!secondLock.ok) assert.equal(secondLock.reason, 'locked');
  const secondFresh = manager.code;
  assert.notEqual(secondFresh, firstFresh);

  const blockedA = manager.pair(secondFresh, 'ip-a');
  assert.equal(blockedA.ok, false);
  if (!blockedA.ok) {
    assert.equal(blockedA.reason, 'locked');
    assert.equal(blockedA.retryAfterSeconds, 60);
  }
  assert.equal(manager.sessionCount(), 0);
  now += 30_000;
  const stillBlocked = manager.pair(secondFresh, 'ip-a');
  assert.equal(stillBlocked.ok, false);
  if (!stillBlocked.ok) assert.equal(stillBlocked.retryAfterSeconds, 30);
  const blockedB = manager.pair(secondFresh, 'ip-b');
  assert.equal(blockedB.ok, false);
  if (!blockedB.ok) assert.equal(blockedB.reason, 'locked');
  assert.equal(manager.sessionCount(), 0);
});

test('a per-client cooldown expires and the same client can pair again', () => {
  let now = 3_000_000;
  const manager = new PairingManager({
    now: () => now,
    code: '975310',
    maxAttempts: 2,
    lockoutMs: PAIRING_LOCKOUT_MS,
  });
  assert.equal(manager.pair('000000', 'ip-a').ok, false);
  const locked = manager.pair('000000', 'ip-a');
  assert.equal(locked.ok, false);
  if (!locked.ok) {
    assert.equal(locked.reason, 'locked');
    assert.equal(locked.retryAfterSeconds, Math.ceil(PAIRING_LOCKOUT_MS / 1000));
  }
  const fresh = manager.code;
  assert.notEqual(fresh, '975310');

  now += PAIRING_LOCKOUT_MS - 1;
  const before = manager.pair(fresh, 'ip-a');
  assert.equal(before.ok, false);
  if (!before.ok) assert.equal(before.reason, 'locked');

  now += 1;
  const after = manager.pair(fresh, 'ip-a');
  assert.equal(after.ok, true);
  assert.equal(manager.sessionCount(), 1);
});

test('unpair rotation prints a fresh code on the PC', () => {
  const rotated: Array<{ code: string; reason: string }> = [];
  const manager = new PairingManager({
    now: () => 10_000,
    code: '112233',
    onCodeRotated: (code, reason) => rotated.push({ code, reason }),
  });
  const first = manager.pair('112233');
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const fresh = manager.rotateCode('unpaired');
  assert.notEqual(fresh, '112233');
  assert.equal(manager.pairingState(), 'active');
  assert.deepEqual(rotated, [{ code: fresh, reason: 'unpaired' }]);
  assert.equal(manager.sessionCount(), 1);
  const second = manager.pair(fresh, 'other-phone');
  assert.equal(second.ok, true);
});

test('session tokens expire, revoke one at a time, and revoke all', () => {
  let now = 10_000;
  const manager = new PairingManager({ now: () => now, code: '112233', sessionTtlMs: 60_000 });
  const paired = manager.pair('112233');
  assert.equal(paired.ok, true);
  if (!paired.ok) return;

  assert.ok(manager.authenticate(paired.token));
  now += 60_000 - 1;
  assert.ok(manager.authenticate(paired.token));
  now += 1;
  assert.equal(manager.authenticate(paired.token), null);
  assert.equal(manager.sessionCount(), 0);

  const second = new PairingManager({ code: '445566' });
  const pairedSecond = second.pair('445566');
  assert.equal(pairedSecond.ok, true);
  if (!pairedSecond.ok) return;
  const session = second.authenticate(pairedSecond.token);
  assert.ok(session);
  const abort = new AbortController();
  session.activeAbort = abort;
  assert.equal(second.revoke(pairedSecond.token), true);
  assert.equal(abort.signal.aborted, true);
  assert.equal(second.authenticate(pairedSecond.token), null);
  assert.equal(second.revoke(pairedSecond.token), false);

  const third = new PairingManager({ code: '778899' });
  const pairedThird = third.pair('778899');
  assert.equal(pairedThird.ok, true);
  if (!pairedThird.ok) return;
  const sessionThird = third.authenticate(pairedThird.token);
  assert.ok(sessionThird);
  const abortThird = new AbortController();
  sessionThird.activeAbort = abortThird;
  assert.equal(third.revokeAll(), 1);
  assert.equal(abortThird.signal.aborted, true);
  assert.equal(third.sessionCount(), 0);
  assert.equal(third.authenticate(pairedThird.token), null);
  assert.equal(third.revokeAll(), 0);
});

test('pruneExpired removes timed-out sessions and reports the count', () => {
  let now = 1_000;
  const manager = new PairingManager({ now: () => now, code: '123321', sessionTtlMs: 5_000 });
  const paired = manager.pair('123321');
  assert.equal(paired.ok, true);
  if (!paired.ok) return;
  const session = manager.authenticate(paired.token);
  assert.ok(session);
  const abort = new AbortController();
  session.activeAbort = abort;

  now += 4_999;
  assert.equal(manager.pruneExpired(), 0);
  now += 1;
  assert.equal(manager.pruneExpired(), 1);
  assert.equal(abort.signal.aborted, true);
  assert.equal(manager.sessionCount(), 0);
});
