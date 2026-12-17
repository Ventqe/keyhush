import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { loadConfig, saveConfig } from '../config/config.js';
import { createKeyStore } from '../config/key-store.js';
import { resolveConfigPaths } from '../config/paths.js';
import { describeError } from '../errors.js';
import { createProviders, checkOllama } from '../providers/index.js';
import { PROVIDERS } from '../providers/catalog.js';
import { getActiveModel } from '../config/config.js';
import { redactText } from '../security/secrets.js';
import { renderQrTerminal } from '../serve/qr.js';
import { DEFAULT_SERVE_PORT, startServeServer, type ServeServerHandle } from '../serve/server.js';
import { createStyle, type Style } from '../ui/style.js';
import { APP_NAME, VERSION } from '../version.js';

export interface ServeArgs {
  port: number;
  host: string;
  lan: boolean;
}

export type ParseServeArgsResult = { ok: true; args: ServeArgs } | { ok: false; error: string };

/** Parse `keyhush serve` options. Default bind is 127.0.0.1 only. */
export function parseServeArgs(argv: readonly string[]): ParseServeArgsResult {
  let port = DEFAULT_SERVE_PORT;
  let host: string | null = null;
  let lan = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--lan') {
      lan = true;
      continue;
    }
    if (arg === '--port' || arg.startsWith('--port=')) {
      const value = arg === '--port' ? (argv[++i] ?? '') : arg.slice('--port='.length);
      if (!/^\d+$/.test(value)) {
        return { ok: false, error: '--port needs a number between 1 and 65535.' };
      }
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        return { ok: false, error: '--port needs a number between 1 and 65535.' };
      }
      port = parsed;
      continue;
    }
    if (arg === '--host' || arg.startsWith('--host=')) {
      const value = arg === '--host' ? (argv[++i] ?? '') : arg.slice('--host='.length);
      const trimmed = value.trim();
      if (!trimmed || /[\s/?#]/.test(trimmed)) {
        return { ok: false, error: '--host needs a hostname or IP address, for example 192.168.1.20.' };
      }
      host = trimmed;
      continue;
    }
    return { ok: false, error: `Unknown option for serve: ${arg}` };
  }

  if (lan && host) {
    return { ok: false, error: 'Use either --lan or --host, not both.' };
  }
  return { ok: true, args: { port, host: lan ? '0.0.0.0' : (host ?? '127.0.0.1'), lan } };
}

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

export function isLoopbackHost(host: string): boolean {
  const value = stripBrackets(host.trim()).toLowerCase();
  return value === 'localhost' || value === '127.0.0.1' || value === '::1';
}

function formatUrlHost(host: string): string {
  const value = host.trim();
  if (value.includes(':') && !value.startsWith('[')) return `[${value}]`;
  return value;
}

function rankIPv4(address: string): number {
  if (address.startsWith('192.168.')) return 0;
  if (address.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return 2;
  if (address.startsWith('100.')) return 3; // common Tailscale range
  return 4;
}

/** URLs to print for a bind host. For wildcard binds, LAN addresses come first. */
export function serveUrls(
  host: string,
  port: number,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const suffix = `:${port}/`;
  if (isLoopbackHost(host)) return [`http://${formatUrlHost(host)}${suffix}`];

  const bare = stripBrackets(host.trim()).toLowerCase();
  if (bare === '0.0.0.0' || bare === '::') {
    const addresses = new Set<string>();
    for (const entries of Object.values(interfaces)) {
      for (const entry of entries ?? []) {
        if (entry.family !== 'IPv4' || entry.internal) continue;
        if (entry.address.startsWith('169.254.')) continue;
        addresses.add(entry.address);
      }
    }
    const sorted = [...addresses].sort((a, b) => rankIPv4(a) - rankIPv4(b) || a.localeCompare(b));
    const urls = sorted.map((address) => `http://${address}${suffix}`);
    urls.push(`http://127.0.0.1${suffix}`);
    return [...new Set(urls)];
  }
  return [`http://${formatUrlHost(host)}${suffix}`];
}

export interface ServeBannerOptions {
  urls: readonly string[];
  code: string;
  codeTtlMs: number;
  providerLabel: string;
  model: string | null;
  networkMode: boolean;
  style: Style;
  qr?: string | null;
}

export function buildServeBanner(options: ServeBannerOptions): string {
  const { style } = options;
  const lines: string[] = [];
  lines.push('');
  lines.push(`  ${style.bold(`${APP_NAME} serve`)} ${style.dim(`v${VERSION}`)}`);
  lines.push('');

  if (options.networkMode) {
    lines.push(`  ${style.yellow('!')} ${style.bold('Network mode is ON.')} Other devices on this network can open this page.`);
    lines.push(`  ${style.yellow('!')} ${style.yellow('Traffic is plain HTTP. It is not encrypted on Wi-Fi.')}`);
    lines.push(`  ${style.yellow('!')} ${style.yellow('Use a trusted Wi-Fi, or Tailscale outside home. Never expose this port to the internet.')}`);
    lines.push('');
  }

  lines.push(`  ${style.dim('Provider')}  ${options.providerLabel}`);
  lines.push(`  ${style.dim('Model')}     ${options.model ?? '(none)'}`);
  lines.push('');
  lines.push(options.networkMode ? '  Open on your phone or this PC:' : '  Open on this PC:');
  for (const url of options.urls) lines.push(`    ${style.cyan(url)}`);
  if (!options.networkMode) {
    lines.push('');
    lines.push(`  ${style.dim('This PC only. To use your phone on the same Wi-Fi, stop and run: keyhush serve --lan')}`);
  }
  lines.push('');
  lines.push(`  ${style.dim('Pairing code:')} ${style.bold(style.cyan(options.code))}`);
  const minutes = Math.max(1, Math.round(options.codeTtlMs / 60_000));
  lines.push(`  ${style.dim(`One use only. Expires in ${minutes} minute${minutes === 1 ? '' : 's'}.`)}`);
  if (options.qr) {
    lines.push('');
    lines.push(options.qr);
    lines.push('');
    lines.push(`  ${style.dim('Scan the QR code, or open the address above, on your phone.')}`);
  }
  lines.push('');
  lines.push(`  ${style.dim('Tap Unpair on the phone or press Ctrl+C here to end all sessions and stop the server.')}`);
  lines.push('');
  return `${lines.join('\n')}\n`;
}

function bindErrorInfo(error: unknown, host: string, port: number): { message: string; hint?: string } {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'EADDRINUSE') {
    return {
      message: `Port ${port} is already in use on ${host}.`,
      hint: 'Stop the other program, or choose another port with --port <number>.',
    };
  }
  if (code === 'EACCES') {
    return {
      message: `Not allowed to listen on ${host}:${port}.`,
      hint: 'Choose a port above 1024 with --port <number>.',
    };
  }
  if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return {
      message: `Could not listen on host ${host}.`,
      hint: 'Check the address. Use --lan for your local network, or omit --host for this PC only.',
    };
  }
  return describeError(error);
}

export async function runServeCommand(argv: readonly string[]): Promise<number> {
  const style = createStyle(process.stdout, process.env);
  const parsed = parseServeArgs(argv);
  if (!parsed.ok) {
    process.stderr.write(`${style.red('error: ')}${parsed.error}\n`);
    process.stderr.write(`${style.dim('  Usage: keyhush serve [--lan] [--host <address>] [--port <number>]')}\n`);
    return 2;
  }

  const paths = await resolveConfigPaths();
  const config = await loadConfig(paths);
  if (!config) {
    process.stderr.write('error: No provider is configured yet. Run `keyhush init` first, then `keyhush serve`.\n');
    return 1;
  }

  const keys = createKeyStore(paths, { env: process.env });
  const providers = createProviders();
  let handle: ServeServerHandle;
  try {
    handle = await startServeServer({
      config,
      keys,
      providers,
      saveConfig: (next) => saveConfig(paths, next),
      checkOllama: () => checkOllama(fetch),
      host: parsed.args.host,
      port: parsed.args.port,
      log: (line) => {
        process.stdout.write(`${redactText(line)}\n`);
      },
    });
  } catch (error) {
    const info = bindErrorInfo(error, parsed.args.host, parsed.args.port);
    process.stderr.write(`${style.red('error: ')}${info.message}\n`);
    if (info.hint) process.stderr.write(`${style.dim(`  ${info.hint}`)}\n`);
    return 1;
  }

  const urls = serveUrls(parsed.args.host, handle.port);
  const networkMode = !isLoopbackHost(parsed.args.host);
  const qr = style.enabled && urls[0] ? renderQrTerminal(urls[0]) : null;
  process.stdout.write(
    buildServeBanner({
      urls,
      code: handle.pairingCode,
      codeTtlMs: handle.manager.codeTtlMs,
      providerLabel: PROVIDERS[config.provider].label,
      model: getActiveModel(config),
      networkMode,
      style,
      qr,
    }),
  );

  await new Promise<void>((resolve) => {
    const stop = (): void => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolve();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });

  await handle.close();
  process.stdout.write(`\n${style.dim('Server stopped. All sessions ended.')}\n`);
  return 0;
}
