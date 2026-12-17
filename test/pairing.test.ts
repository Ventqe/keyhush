import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PAIRING_ATTEMPTS,
  PAIRING_CODE_TTL_MS,
  PairingManager,
  SESSION_TTL_MS,
  hashToken,
} from '../src/serve/pairing.js';

test('pairing code works once, and only the token hash is stored', () => {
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

  const reused = manager.pair('246810');
  assert.equal(reused.ok, false);
  if (!reused.ok) {
    assert.equal(reused.reason, 'used');
    assert.match(reused.message, /already used/);
  }
  assert.equal(manager.sessionCount(), 1);
  assert.equal(manager.authenticate('too-short'), null);
});

test('pairing code expires at its time limit and issues no session', () => {
  let now = 5_000;
  const manager = new PairingManager({ now: () => now, code: '135790', codeTtlMs: PAIRING_CODE_TTL_MS });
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
});

test('pairing locks after several wrong tries, even for the right code', () => {
  const manager = new PairingManager({ now: () => 1_000, code: '975310', maxAttempts: 5 });

  for (let attempt = 1; attempt < 5; attempt++) {
    const result = manager.pair('000000');
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, 'invalid');
      assert.equal(result.attemptsLeft, 5 - attempt);
    }
  }

  const fifth = manager.pair('not-a-code');
  assert.equal(fifth.ok, false);
  if (!fifth.ok) {
    assert.equal(fifth.reason, 'locked');
    assert.match(fifth.message, /locked/i);
  }
  assert.equal(manager.pairingState(), 'locked');

  const correct = manager.pair('975310');
  assert.equal(correct.ok, false);
  if (!correct.ok) assert.equal(correct.reason, 'locked');
  assert.equal(manager.sessionCount(), 0);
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
