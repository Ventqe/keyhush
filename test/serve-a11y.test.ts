import assert from 'node:assert/strict';
import test from 'node:test';
import { buildServeBanner, parseServeArgs } from '../src/commands/serve.js';
import { createStyle, plainStyle } from '../src/ui/style.js';

const BOX_OR_QR = /[\u2500-\u257f\u2580-\u259f\u2800-\u28ff]/;

test('serve parses --accessible without changing the default bind', () => {
  const defaults = parseServeArgs([]);
  assert.equal(defaults.ok, true);
  if (defaults.ok) {
    assert.equal(defaults.args.accessible, false);
    assert.equal(defaults.args.host, '127.0.0.1');
  }

  const accessible = parseServeArgs(['--accessible', '--port', '9000']);
  assert.equal(accessible.ok, true);
  if (accessible.ok) {
    assert.equal(accessible.args.accessible, true);
    assert.equal(accessible.args.port, 9000);
    assert.equal(accessible.args.lan, false);
  }

  const lanAccessible = parseServeArgs(['--accessible', '--lan']);
  assert.equal(lanAccessible.ok, true);
  if (lanAccessible.ok) {
    assert.equal(lanAccessible.args.accessible, true);
    assert.equal(lanAccessible.args.host, '0.0.0.0');
    assert.equal(lanAccessible.args.lan, true);
  }
});

test('accessible serve banner is plain line by line with no ANSI, QR or box drawing', () => {
  const colored = createStyle({ isTTY: true }, {}, 'hush');
  const banner = buildServeBanner({
    urls: ['http://192.168.1.20:7575/', 'http://127.0.0.1:7575/'],
    code: '123456',
    codeTtlMs: 5 * 60_000,
    providerLabel: 'OpenAI',
    model: 'gpt-6-luna',
    networkMode: true,
    style: colored,
    qr: '\u2588\u2588\u2580\u2580 QR',
    accessible: true,
  });

  assert.ok(!banner.includes('\x1b['));
  assert.ok(!banner.includes('\x1b'));
  assert.ok(!BOX_OR_QR.test(banner));
  assert.ok(!banner.includes('\r'));

  const lines = banner.split('\n');
  assert.ok(lines.includes('Provider: OpenAI'));
  assert.ok(lines.includes('Model: gpt-6-luna'));
  assert.ok(lines.includes('Pairing code: 123456'));
  assert.ok(lines.includes('http://192.168.1.20:7575/'));
  assert.ok(lines.includes('http://127.0.0.1:7575/'));
  assert.ok(lines.includes('One use only. Expires in 5 minutes.'));
  const flat = banner.replace(/\n/g, ' ');
  assert.ok(flat.includes('Network mode is ON. Other devices on this network can open this page.'));
  assert.ok(flat.includes('Traffic is plain HTTP. It is not encrypted on Wi-Fi.'));
  assert.ok(flat.includes('Use a trusted Wi-Fi, or Tailscale outside home. Never expose this port to the internet.'));
});

test('accessible serve banner wraps to the terminal width', () => {
  const banner = buildServeBanner({
    urls: ['http://127.0.0.1:7575/'],
    code: '123456',
    codeTtlMs: 5 * 60_000,
    providerLabel: 'OpenAI',
    model: 'gpt-6-luna',
    networkMode: true,
    style: plainStyle,
    accessible: true,
    columns: 40,
  });
  for (const line of banner.split('\n')) {
    assert.ok(line.length <= 40, `line longer than width 40: ${JSON.stringify(line)}`);
  }
});

test('accessible serve banner is also plain when the style has accessible set', () => {
  const accessibleStyle = createStyle({ isTTY: true }, {}, 'hush', { accessible: true });
  const banner = buildServeBanner({
    urls: ['http://127.0.0.1:7575/'],
    code: '654321',
    codeTtlMs: 60_000,
    providerLabel: 'Ollama',
    model: 'gemma4',
    networkMode: false,
    style: accessibleStyle,
  });

  assert.ok(!banner.includes('\x1b'));
  assert.ok(!BOX_OR_QR.test(banner));
  assert.ok(banner.includes('Open on this PC:'));
  assert.ok(banner.includes('Pairing code: 654321'));
  assert.ok(banner.includes('One use only. Expires in 1 minute.'));
  assert.ok(banner.replace(/\n/g, ' ').includes('keyhush serve --lan'));
});

test('normal serve banner stays unchanged with plain style', () => {
  const banner = buildServeBanner({
    urls: ['http://127.0.0.1:7575/'],
    code: '123456',
    codeTtlMs: 5 * 60_000,
    providerLabel: 'OpenAI',
    model: 'gpt-6-luna',
    networkMode: false,
    style: plainStyle,
  });
  assert.ok(banner.includes('Pairing code: 123456'));
  assert.ok(banner.includes('Open on this PC:'));
  assert.ok(!banner.includes('\x1b['));
});
