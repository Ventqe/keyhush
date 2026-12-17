import assert from 'node:assert/strict';
import test from 'node:test';
import { inspect } from 'node:util';
import { Secret, maskKey, redactText } from '../src/security/secrets.js';
import { fakeAnthropicKey, fakeCustomKey, fakeGeminiKey, fakeGroqKey, fakeOpenAIKey, fakeOpenRouterKey } from './helpers.js';

test('maskKey shows only a family prefix and the last four characters', () => {
  assert.equal(maskKey(fakeOpenAIKey()), 'sk-...4f2a');
  assert.equal(maskKey(fakeOpenRouterKey()), 'sk-...2b3c');
  assert.equal(maskKey(fakeAnthropicKey()), 'sk-...9z8y');
  assert.equal(maskKey(fakeGroqKey()), 'gsk_...7x6w');
  assert.equal(maskKey(fakeGeminiKey()), 'AIza...3c4d');
  assert.equal(maskKey(fakeCustomKey()), '...beef');
});

test('maskKey hides short or empty values completely', () => {
  assert.equal(maskKey(''), '****');
  assert.equal(maskKey('short'), '****');
  assert.equal(maskKey('sk-1234567'), '****');
});

test('Secret never reveals itself through strings, templates, JSON or inspect', () => {
  const raw = fakeOpenAIKey();
  const secret = new Secret(raw);

  assert.equal(String(secret), 'sk-...4f2a');
  assert.equal(`${secret}`, 'sk-...4f2a');
  assert.equal(JSON.stringify({ key: secret }), '{"key":"sk-...4f2a"}');
  assert.ok(inspect(secret).includes('sk-...4f2a'));
  assert.ok(!inspect({ secret }).includes(raw));
  assert.ok(!String(secret).includes(raw));
  assert.equal(secret.reveal(), raw);
});

test('redactText masks registered secrets, including URL-encoded and base64 forms', () => {
  const raw = 'tok+en/with=chars-1234';
  const secret = new Secret(raw);
  assert.equal(secret.reveal(), raw);

  const message = `bad key ${raw} and Bearer ${raw}`;
  const redacted = redactText(message);
  assert.ok(!redacted.includes(raw));
  assert.ok(redacted.includes(maskKey(raw)));

  const encoded = encodeURIComponent(raw);
  assert.ok(!redactText(`value=${encoded}`).includes(encoded));

  const base64 = Buffer.from(raw, 'utf8').toString('base64');
  assert.ok(!redactText(`blob=${base64}`).includes(base64));
});

test('redactText masks registered secrets inside provider-like JSON errors', () => {
  const raw = fakeOpenAIKey();
  new Secret(raw); // register it, like a loaded key would be
  const rawError = JSON.stringify({ error: { message: `Incorrect API key provided: ${raw}. Check your key.` } });
  const clean = redactText(rawError);
  assert.ok(!clean.includes(raw));
  assert.ok(clean.includes('sk-...4f2a'));
});

test('redactText masks common key shapes even when they were never loaded', () => {
  const openai = ['sk', 'proj', 'Zz9Qq8Ww7Ee6Rr5Tt4Yy3Uu2Ii1Oo0Pp', 'q1w2'].join('-');
  const groq = `gsk_${'Qw12Ee34Rr56Tt78Yy90Uu12Ii34Oo56'}e5r6`;
  const gemini = `AIza${'Zx81Cv72Bn63Mm54Ll45Kk36Jj27Hh18Gg09Ff00Dd'}t7y8`;
  const bearer = 'abcdefghijklmnopqrstuvwx';
  const assigned = 'AbCdEfGhIjKlMnOpQrStUvWx';

  const text = [
    `openai=${openai}`,
    `groq=${groq}`,
    `url=https://example.test/v1?key=${gemini}`,
    `Authorization: Bearer ${bearer}`,
    `api_key = "${assigned}"`,
  ].join('\n');

  const clean = redactText(text);
  for (const secret of [openai, groq, gemini, bearer, assigned]) {
    assert.ok(!clean.includes(secret), `raw value leaked: ${secret.slice(0, 6)}...`);
  }
  assert.ok(clean.includes('sk-...q1w2'));
  assert.ok(clean.includes('gsk_...e5r6'));
  assert.ok(clean.includes('AIza...t7y8'));
  assert.ok(clean.includes('Bearer ...uvwx'));
  assert.ok(clean.includes('api_key = "...UvWx"'));
});

test('redactText does not mangle already-masked values', () => {
  const masked = 'sk-...4f2a';
  assert.equal(redactText(`key ${masked} is masked`), `key ${masked} is masked`);
});
