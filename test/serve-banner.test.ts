import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPairingRefreshNotice,
  buildServeBanner,
  shouldShowServeQr,
} from '../src/commands/serve.js';
import { plainStyle } from '../src/ui/style.js';
import { createStyle } from '../src/ui/style.js';

function bannerOptions(overrides: Partial<Parameters<typeof buildServeBanner>[0]> = {}) {
  return {
    urls: ['http://127.0.0.1:7575/'],
    code: '123456',
    codeTtlMs: 5 * 60_000,
    providerLabel: 'OpenAI',
    model: 'gpt-6-luna',
    networkMode: false,
    style: plainStyle,
    ...overrides,
  };
}

test('default loopback banner hides QR and scan sentence, and keeps the --lan hint', () => {
  for (const style of [plainStyle, createStyle({ isTTY: true }, {}, 'hush')]) {
    const banner = buildServeBanner(
      bannerOptions({
        urls: ['http://127.0.0.1:7575/'],
        networkMode: false,
        qr: 'QR-MARKER',
        style,
      }),
    );
    const plain = banner.replace(/\x1b\[[0-9;]*m/g, '');
    assert.ok(!plain.includes('QR-MARKER'));
    assert.doesNotMatch(plain, /Scan the QR code/);
    assert.ok(plain.includes('Pairing code: 123456'));
    assert.ok(plain.replace(/\s+/g, ' ').includes('keyhush serve --lan'));
    const flat = plain.replace(/\s+/g, ' ');
    assert.ok(flat.includes('This PC only. To use your phone on the same Wi-Fi, stop and run: keyhush serve --lan'));
  }
});

test('network mode shows QR and scan sentence only when a QR is rendered', () => {
  const withQr = buildServeBanner(
    bannerOptions({
      urls: ['http://192.168.1.20:7575/', 'http://127.0.0.1:7575/'],
      networkMode: true,
      qr: 'QR-MARKER',
    }),
  );
  assert.ok(withQr.includes('QR-MARKER'));
  assert.match(withQr, /Scan the QR code/);

  const withoutQr = buildServeBanner(
    bannerOptions({
      urls: ['http://192.168.1.20:7575/', 'http://127.0.0.1:7575/'],
      networkMode: true,
      qr: null,
    }),
  );
  assert.ok(!withoutQr.includes('QR-MARKER'));
  assert.doesNotMatch(withoutQr, /Scan the QR code/);
});

test('shouldShowServeQr only allows reachable phone URLs', () => {
  assert.equal(shouldShowServeQr(false, 'http://127.0.0.1:7575/'), false);
  assert.equal(shouldShowServeQr(false, 'http://[::1]:7575/'), false);
  assert.equal(shouldShowServeQr(false, 'http://localhost:7575/'), false);
  assert.equal(shouldShowServeQr(true, 'http://127.0.0.1:7575/'), false);
  assert.equal(shouldShowServeQr(true, 'http://[::1]:7575/'), false);
  assert.equal(shouldShowServeQr(true, 'http://localhost:7575/'), false);
  assert.equal(shouldShowServeQr(true, 'http://192.168.1.20:7575/'), true);
  assert.equal(shouldShowServeQr(false, 'http://192.168.1.20:7575/'), true);
  assert.equal(shouldShowServeQr(false, undefined), false);
  assert.equal(shouldShowServeQr(true, undefined), false);
  assert.equal(shouldShowServeQr(false, 'not a url'), false);
  assert.equal(shouldShowServeQr(true, 'not a url'), false);
});

test('pairing refresh notices print the fresh code without a full banner', () => {
  const expired = buildPairingRefreshNotice({ code: '654321', codeTtlMs: 300_000, reason: 'expired' });
  assert.match(expired, /Pairing code expired/);
  assert.match(expired, /654321/);
  assert.match(expired, /5 minutes/);
  assert.doesNotMatch(expired, /\x1b\[/);
  const locked = buildPairingRefreshNotice({ code: '123789', codeTtlMs: 60_000, reason: 'locked' });
  assert.match(locked, /too many wrong tries/);
  assert.match(locked, /123789/);
  assert.match(locked, /1 minute/);
});

test('banner copy says Unpair ends that session and prints a new code, while Ctrl+C stops the server', () => {
  const normal = buildServeBanner(bannerOptions({ urls: ['http://127.0.0.1:7575/'] }));
  const accessible = buildServeBanner(
    bannerOptions({
      urls: ['http://127.0.0.1:7575/'],
      accessible: true,
    }),
  );

  for (const banner of [normal, accessible]) {
    const flat = banner.replace(/\s+/g, ' ');
    assert.match(
      flat,
      /Tap Unpair on the phone to end that session and print a new code, or press Ctrl\+C here to stop the server\./,
    );
    assert.ok(!/end all sessions/i.test(flat), 'Unpair must not claim to end all sessions');
    assert.ok(
      !flat.includes('Tap Unpair on the phone or press Ctrl+C here'),
      'the old copy must be gone',
    );
    assert.match(flat, /press Ctrl\+C here to stop the server/, 'Ctrl+C stops the server');
  }
});

test('accessible loopback banner stays plain and has no QR or scan sentence', () => {
  const banner = buildServeBanner(
    bannerOptions({
      urls: ['http://127.0.0.1:7575/'],
      qr: 'QR-MARKER',
      accessible: true,
      columns: 60,
    }),
  );
  assert.ok(!banner.includes('\x1b'));
  assert.ok(!banner.includes('QR-MARKER'));
  assert.doesNotMatch(banner, /Scan the QR code/);
  assert.ok(banner.replace(/\s+/g, ' ').includes('keyhush serve --lan'));
  assert.ok(banner.includes('Pairing code: 123456'));
  assert.ok(banner.includes('Open on this PC:'));
});
