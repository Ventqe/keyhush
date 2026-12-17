import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canSelectProvider, getActiveModel, withModel, withProvider, type Config } from '../config/config.js';
import type { KeyStore, ResolvedKey } from '../config/key-store.js';
import { describeError, isAbortError, KeyhushError, ProviderError } from '../errors.js';
import { OLLAMA_BASE_URL, PROVIDER_IDS, PROVIDERS, baseUrlForProvider, parseProviderId } from '../providers/catalog.js';
import { checkOllama, type OllamaStatus } from '../providers/ollama.js';
import type { ModelInfo, Providers, ProviderId } from '../providers/types.js';
import { maskKey, redactText, type Secret } from '../security/secrets.js';
import { PairingManager, type SessionMessage, type SessionRecord } from './pairing.js';
import {
  DEFAULT_PAIRING_RATE_LIMIT_MAX,
  DEFAULT_PAIRING_RATE_LIMIT_WINDOW_MS,
  SlidingWindowRateLimiter,
} from './rate-limit.js';

export const DEFAULT_SERVE_PORT = 7575;
export const SESSION_COOKIE = 'keyhush_session';

const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGE_CHARS = 16_000;
const MAX_COMMAND_CHARS = 1_000;

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self'",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const PHONE_HELP_TEXT = [
  'keyhush commands (phone)',
  '  /help              Show this help',
  '  /model [id]        Show or set the model for this provider',
  '  /models [all]      List available models (OpenRouter: free models by default)',
  '  /provider [name]   Show or switch provider',
  '  /status            Show provider, model, history size and whether a key is saved',
  '  /clear             Clear the conversation',
  '',
  'Your API key stays on the PC and is never sent to this page.',
].join('\n');

export type PairingRefreshReason = 'expired' | 'unpaired' | 'locked';

export interface PairingRefreshEvent {
  code: string;
  codeTtlMs: number;
  reason: PairingRefreshReason;
  providerLabel: string;
  model: string | null;
}

export interface ServeServerOptions {
  config: Config;
  keys: Pick<KeyStore, 'get'>;
  providers: Providers;
  saveConfig: (config: Config) => Promise<void>;
  checkOllama?: () => Promise<OllamaStatus>;
  /** Bind address. Default 127.0.0.1 (this PC only). */
  host?: string;
  port?: number;
  now?: () => number;
  codeTtlMs?: number;
  sessionTtlMs?: number;
  maxAttempts?: number;
  /** Pairing attempts allowed per client IP in one window. */
  pairingRateLimitMax?: number;
  /** Pairing rate-limit window in milliseconds. */
  pairingRateLimitWindowMs?: number;
  /** Per-client wrong-code cooldown in milliseconds. */
  pairingLockoutMs?: number;
  /** Brief same-client retry window for a lost pairing response, in milliseconds. */
  pairingRetryMs?: number;
  /** Fixed pairing code for tests. */
  code?: string;
  /** Called when pairing code rotates so the PC can print a fresh banner/code. */
  onPairingRefresh?: (event: PairingRefreshEvent) => void;
  /** Receives short status lines. Never receives keys, tokens or chat text. */
  log?: (line: string) => void;
}

export interface ServeServerHandle {
  server: Server;
  host: string;
  port: number;
  pairingCode: string;
  manager: PairingManager;
  close(): Promise<void>;
}

interface StaticAsset {
  body: Buffer;
  contentType: string;
  cacheControl: string;
}

type Assets = Map<string, StaticAsset>;

interface AssetSpec {
  readonly file: string;
  readonly paths: readonly string[];
  readonly contentType: string;
  readonly cacheControl: string;
}

const ASSET_SPECS: readonly AssetSpec[] = [
  {
    file: 'index.html',
    paths: ['/', '/index.html'],
    contentType: 'text/html; charset=utf-8',
    cacheControl: 'no-cache',
  },
  { file: 'app.css', paths: ['/app.css'], contentType: 'text/css; charset=utf-8', cacheControl: 'no-cache' },
  { file: 'app.js', paths: ['/app.js'], contentType: 'text/javascript; charset=utf-8', cacheControl: 'no-cache' },
  { file: 'keys.js', paths: ['/keys.js'], contentType: 'text/javascript; charset=utf-8', cacheControl: 'no-cache' },
  {
    file: 'markdown.js',
    paths: ['/markdown.js'],
    contentType: 'text/javascript; charset=utf-8',
    cacheControl: 'no-cache',
  },
  { file: 'sw.js', paths: ['/sw.js'], contentType: 'text/javascript; charset=utf-8', cacheControl: 'no-cache' },
  {
    file: 'manifest.webmanifest',
    paths: ['/manifest.webmanifest'],
    contentType: 'application/manifest+json; charset=utf-8',
    cacheControl: 'public, max-age=3600',
  },
  {
    file: 'hush.png',
    paths: ['/hush.png'],
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
  },
  {
    file: 'icon-192.png',
    paths: ['/icon-192.png'],
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
  },
  {
    file: 'icon-512.png',
    paths: ['/icon-512.png'],
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
  },
  {
    file: 'apple-touch-icon.png',
    paths: ['/apple-touch-icon.png'],
    contentType: 'image/png',
    cacheControl: 'public, max-age=86400',
  },
];

interface PublicState {
  provider: ProviderId;
  providerLabel: string;
  model: string | null;
  providers: Array<{ id: ProviderId; label: string; access: string }>;
}

type CommandOutcome =
  | { ok: true; text: string; cleared?: boolean }
  | { ok: false; error: string; hint?: string };

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

async function loadAssets(): Promise<Assets> {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets');
  try {
    const loaded = await Promise.all(
      ASSET_SPECS.map(async (spec) => ({ spec, body: await readFile(path.join(dir, spec.file)) })),
    );
    const assets: Assets = new Map();
    for (const { spec, body } of loaded) {
      const asset: StaticAsset = {
        body,
        contentType: spec.contentType,
        cacheControl: spec.cacheControl,
      };
      for (const assetPath of spec.paths) assets.set(assetPath, asset);
    }
    return assets;
  } catch {
    throw new KeyhushError('Could not load the phone page files. The keyhush install may be incomplete.');
  }
}

function baseHeaders(): Record<string, string> {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  };
}

function sendBuffer(
  res: ServerResponse,
  status: number,
  body: Buffer,
  contentType: string,
  extraHeaders: Record<string, string> = {},
  headOnly = false,
): void {
  if (res.writableEnded) return;
  res.writeHead(status, {
    ...baseHeaders(),
    'Content-Type': contentType,
    'Content-Length': String(body.byteLength),
    ...extraHeaders,
  });
  if (headOnly) res.end();
  else res.end(body);
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  sendBuffer(res, status, payload, 'application/json; charset=utf-8', extraHeaders);
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.byteLength;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        reject(new HttpError(413, 'The request is too large.'));
        req.resume();
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, 'Could not read the request.'));
    });
  });
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new HttpError(415, 'Send requests as JSON.');
  }
  const raw = await readBody(req);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'The request is not valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'The request must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

function readCookie(req: IncomingMessage, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    return value || null;
  }
  return null;
}

/** HttpOnly so page scripts cannot read it. SameSite=Strict keeps it off cross-site requests. No Secure flag: this is plain HTTP on a local network. */
function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

/**
 * Remove loaded secrets from text sent to the phone. redactText masks keys;
 * this also removes the masked form so no part of a key reaches the browser.
 */
function hideKeyText(text: string, secret?: Secret): string {
  let result = redactText(text);
  if (secret) {
    const raw = secret.reveal();
    result = result.split(raw).join('[hidden]');
    const masked = maskKey(raw);
    if (masked !== '****') result = result.split(masked).join('[hidden]');
  }
  return result;
}

function safeError(error: unknown, secret?: Secret): { error: string; hint?: string } {
  const info = describeError(error);
  return {
    error: hideKeyText(info.message, secret),
    ...(info.hint ? { hint: hideKeyText(info.hint, secret) } : {}),
  };
}

function statePayload(config: Config): PublicState {
  const meta = PROVIDERS[config.provider];
  return {
    provider: config.provider,
    providerLabel: meta.label,
    model: getActiveModel(config),
    providers: PROVIDER_IDS.map((id) => ({ id, label: PROVIDERS[id].label, access: PROVIDERS[id].access })),
  };
}

/** Client key for pairing rate limits. Only the socket address is used. */
function clientAddressKey(req: IncomingMessage): string {
  const raw = req.socket.remoteAddress ?? '';
  const normalized = raw.startsWith('::ffff:') ? raw.slice('::ffff:'.length) : raw;
  return normalized || 'unknown';
}

function historyPayload(session: SessionRecord): Array<Record<string, string>> {
  return session.history.map((message) => ({
    role: message.role,
    content: message.content,
    ...(message.role === 'assistant' && message.providerId ? { providerId: message.providerId } : {}),
    ...(message.role === 'assistant' && message.model ? { model: message.model } : {}),
  }));
}

/**
 * Start the local phone server. It serves the page, pairing and a small JSON API.
 * The API never returns API keys, masked keys or tokens in a body.
 */
export async function startServeServer(options: ServeServerOptions): Promise<ServeServerHandle> {
  const assets = await loadAssets();
  const host = options.host ?? '127.0.0.1';
  const requestedPort = options.port ?? DEFAULT_SERVE_PORT;
  const now = options.now ?? Date.now;
  const log = (line: string): void => {
    options.log?.(redactText(line));
  };

  let config: Config = options.config;
  let codeExpiryTimer: ReturnType<typeof setTimeout> | null = null;
  let manager: PairingManager;

  function clearCodeExpiryTimer(): void {
    if (codeExpiryTimer) {
      clearTimeout(codeExpiryTimer);
      codeExpiryTimer = null;
    }
  }

  function emitPairingRefresh(reason: PairingRefreshReason): void {
    const state = statePayload(config);
    options.onPairingRefresh?.({
      code: manager.code,
      codeTtlMs: manager.codeTtlMs,
      reason,
      providerLabel: state.providerLabel,
      model: state.model,
    });
  }

  function scheduleCodeExpiry(targetMs = manager.codeExpiresAt): void {
    clearCodeExpiryTimer();
    const delay = Math.max(1, targetMs - now());
    codeExpiryTimer = setTimeout(() => {
      codeExpiryTimer = null;
      if (manager.pairingState() === 'used') {
        // Keep a lost-response retry alive, then print a fresh code once the
        // retry window closes.
        const retryEnd = manager.retryEndsAt;
        if (retryEnd !== null && retryEnd > now()) {
          scheduleCodeExpiry(retryEnd);
          return;
        }
      }
      manager.rotateCode('expired');
    }, delay);
    codeExpiryTimer.unref();
  }

  manager = new PairingManager({
    now,
    ...(options.codeTtlMs !== undefined ? { codeTtlMs: options.codeTtlMs } : {}),
    ...(options.sessionTtlMs !== undefined ? { sessionTtlMs: options.sessionTtlMs } : {}),
    ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
    ...(options.pairingLockoutMs !== undefined ? { lockoutMs: options.pairingLockoutMs } : {}),
    ...(options.pairingRetryMs !== undefined ? { retryWindowMs: options.pairingRetryMs } : {}),
    ...(options.code !== undefined ? { code: options.code } : {}),
    onCodeRotated: (_code, reason) => {
      emitPairingRefresh(reason);
      scheduleCodeExpiry();
    },
  });
  const pairingLimiter = new SlidingWindowRateLimiter({
    max: options.pairingRateLimitMax ?? DEFAULT_PAIRING_RATE_LIMIT_MAX,
    windowMs: options.pairingRateLimitWindowMs ?? DEFAULT_PAIRING_RATE_LIMIT_WINDOW_MS,
    now,
  });

  let saveQueue: Promise<void> = Promise.resolve();

  function persistConfig(next: Config): Promise<void> {
    const run = saveQueue.then(async () => {
      await options.saveConfig(next);
      config = next;
    });
    saveQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function getOllamaStatus(): Promise<OllamaStatus> {
    try {
      return options.checkOllama ? await options.checkOllama() : await checkOllama();
    } catch {
      return { running: false };
    }
  }

  async function hasKeyFor(id: ProviderId): Promise<boolean> {
    if (id === 'ollama') return false;
    try {
      return (await options.keys.get(id)) !== null;
    } catch {
      // Never include the error text: it could mention a secret.
      return false;
    }
  }

  async function providersPayload(): Promise<Record<string, unknown>> {
    const providers: Array<Record<string, unknown>> = [];
    for (const id of PROVIDER_IDS) {
      const meta = PROVIDERS[id];
      const rawModel = config.models[id] ?? meta.defaultModel ?? null;
      const modelName = rawModel && rawModel.trim() ? rawModel.trim() : null;
      const hasKey = await hasKeyFor(id);
      const ready =
        Boolean(modelName) &&
        (id !== 'custom' || Boolean(config.customBaseUrl)) &&
        (!meta.requiresKey || hasKey);
      providers.push({
        id,
        label: meta.label,
        access: meta.access,
        model: modelName,
        requiresKey: meta.requiresKey,
        keyOptional: meta.keyOptional,
        hasKey,
        ready,
        active: id === config.provider,
      });
    }
    return {
      provider: config.provider,
      providerLabel: PROVIDERS[config.provider].label,
      model: getActiveModel(config),
      providers,
    };
  }

  async function handleModels(res: ServerResponse, url: URL): Promise<void> {
    const rawProvider = url.searchParams.get('provider');
    const id = rawProvider ? parseProviderId(rawProvider) : config.provider;
    if (!id) {
      sendJson(res, 400, { error: 'Unknown provider.' });
      return;
    }
    const showAll = (() => {
      const value = (url.searchParams.get('all') ?? '').trim().toLowerCase();
      return value === '1' || value === 'true';
    })();
    const meta = PROVIDERS[id];
    const baseUrl = id === 'custom' ? config.customBaseUrl : undefined;

    if (id === 'custom' && !baseUrl) {
      sendJson(res, 400, {
        error: 'No custom endpoint is configured.',
        hint: 'Run keyhush init on the PC and choose Custom endpoint.',
      });
      return;
    }

    let keyInfo: ResolvedKey | null = null;
    try {
      keyInfo = await options.keys.get(id);
    } catch (error) {
      sendJson(res, 400, safeError(error));
      return;
    }
    if (meta.requiresKey && !keyInfo) {
      sendJson(res, 400, {
        error: `No API key found for ${meta.label} on your PC.`,
        hint: 'Run keyhush init on the PC to save one, or switch provider.',
      });
      return;
    }

    let listed: ModelInfo[];
    try {
      listed = await options.providers[id].listModels({ apiKey: keyInfo?.secret, baseUrl });
    } catch (error) {
      sendJson(res, 502, safeError(error, keyInfo?.secret));
      return;
    }

    const secret = keyInfo?.secret;
    let candidates: ModelInfo[];
    let limit: number;
    let note: string | undefined;

    if (id === 'openrouter') {
      candidates = (showAll ? [...listed] : listed.filter((model) => model.free === true)).sort(
        (a, b) => Number(b.free === true) - Number(a.free === true) || a.id.localeCompare(b.id),
      );
      limit = showAll ? 80 : 40;
      if (candidates.length === 0) {
        note = showAll
          ? 'The provider returned no models.'
          : 'OpenRouter did not list any free chat models right now. Use /models all to see every model.';
      }
    } else {
      candidates = [...listed].sort((a, b) => a.id.localeCompare(b.id));
      limit = id === 'ollama' ? 100 : 60;
      if (candidates.length === 0) {
        note =
          id === 'ollama'
            ? 'Ollama is running, but it has no models installed. Add one first on the PC with ollama pull <model>.'
            : 'The provider returned no models.';
      }
    }

    const total = candidates.length;
    const models = candidates.slice(0, limit).map((model) => ({
      id: hideKeyText(model.id, secret),
      ...(model.label ? { label: hideKeyText(model.label, secret) } : {}),
      ...(typeof model.free === 'boolean' ? { free: model.free } : {}),
    }));
    const rawCurrent = config.models[id] ?? meta.defaultModel ?? null;
    const current = rawCurrent && rawCurrent.trim() ? rawCurrent.trim() : null;

    sendJson(res, 200, {
      provider: id,
      providerLabel: meta.label,
      active: id === config.provider,
      current: current ? hideKeyText(current, secret) : null,
      all: showAll,
      total,
      truncated: total > limit,
      models,
      ...(note ? { note: hideKeyText(note, secret) } : {}),
    });
  }

  function authSession(req: IncomingMessage): { token: string; session: SessionRecord } | null {
    const token = readCookie(req, SESSION_COOKIE);
    if (!token) return null;
    const session = manager.authenticate(token);
    return session ? { token, session } : null;
  }

  function checkOrigin(req: IncomingMessage): void {
    const origin = req.headers.origin;
    if (!origin) return;
    const hostHeader = req.headers.host;
    if (!hostHeader) {
      throw new HttpError(403, 'Cross-origin requests are not allowed.');
    }
    // http is the normal case. https is allowed for the same host so a local
    // HTTPS reverse proxy or tunnel does not break the phone page.
    if (origin !== `http://${hostHeader}` && origin !== `https://${hostHeader}`) {
      throw new HttpError(403, 'Cross-origin requests are not allowed.');
    }
  }

  async function commandStatus(session: SessionRecord): Promise<CommandOutcome> {
    const id = config.provider;
    const meta = PROVIDERS[id];
    const model = getActiveModel(config) ?? '(none)';
    const endpoint = baseUrlForProvider(id, config.customBaseUrl) ?? '(not set)';
    let secret: Secret | undefined;
    let keyText: string;
    if (id === 'ollama') {
      keyText = 'no key needed';
    } else {
      try {
        const info = await options.keys.get(id);
        secret = info?.secret;
        keyText = info
          ? 'saved on this PC (not shown)'
          : meta.keyOptional
            ? 'no key (optional)'
            : 'not set — run keyhush init on the PC';
      } catch (error) {
        keyText = `unavailable (${hideKeyText(describeError(error).message)})`;
      }
    }

    const turns = session.history.length / 2;
    let text = [
      'Status',
      `  provider  ${meta.label}`,
      `  model     ${model}`,
      `  key       ${keyText}`,
      `  endpoint  ${endpoint}`,
      `  history   ${session.history.length} messages (${turns} ${turns === 1 ? 'turn' : 'turns'})`,
      '',
    ].join('\n');

    if (id === 'ollama') {
      const status = await getOllamaStatus();
      if (status.running) {
        text += `  ollama    running${status.version ? ` (version ${status.version})` : ''}\n`;
      } else {
        text += `  ollama    NOT RUNNING at ${OLLAMA_BASE_URL}\n`;
      }
    }
    return { ok: true, text: hideKeyText(text, secret) };
  }

  async function commandProvider(arg: string, session: SessionRecord): Promise<CommandOutcome> {
    if (!arg) {
      const lines = ['Providers'];
      for (const id of PROVIDER_IDS) {
        const meta = PROVIDERS[id];
        const active = id === config.provider;
        const model = config.models[id] ?? meta.defaultModel ?? '(no model)';
        let keyText: string;
        if (id === 'ollama') {
          keyText = 'no key needed';
        } else {
          try {
            const info = await options.keys.get(id);
            keyText = info ? 'saved on this PC' : meta.keyOptional ? 'no key (optional)' : 'no key';
          } catch {
            keyText = 'unavailable';
          }
        }
        lines.push(`${active ? '*' : ' '} ${meta.label.padEnd(18)} model: ${model.padEnd(26)} key: ${keyText}`);
      }
      lines.push('Use /provider <name> to switch. Keys are never sent to this page.');
      return { ok: true, text: hideKeyText(lines.join('\n')) };
    }

    const target = parseProviderId(arg);
    if (!target) {
      return { ok: false, error: `Unknown provider: ${arg}`, hint: `Choose one of: ${PROVIDER_IDS.join(', ')}.` };
    }
    if (target === config.provider) {
      return { ok: true, text: `Already using ${PROVIDERS[target].label} (model: ${getActiveModel(config) ?? 'none'}).` };
    }

    let ollamaModel: string | undefined;
    if (target === 'ollama') {
      const status = await getOllamaStatus();
      if (!status.running) {
        return {
          ok: false,
          error: `Ollama is not running at ${OLLAMA_BASE_URL}.`,
          hint: 'Start it with `ollama serve` on the PC, then try /provider ollama again. Install: https://ollama.com/download',
        };
      }
      if (!config.models.ollama) {
        let listed: ModelInfo[];
        try {
          listed = await options.providers.ollama.listModels();
        } catch (error) {
          return { ok: false, ...safeError(error) };
        }
        if (listed.length === 0) {
          return {
            ok: false,
            error: 'Ollama is running, but it has no models installed.',
            hint: 'Add one first on the PC, for example: ollama pull gemma4',
          };
        }
        const ids = listed.map((model) => model.id).sort((a, b) => a.localeCompare(b));
        const firstId = ids[0];
        if (!firstId) {
          return { ok: false, error: 'Ollama is running, but it has no models installed.' };
        }
        ollamaModel = ids.includes('gemma4') ? 'gemma4' : firstId;
      }
    }

    const candidate = ollamaModel ? { ...config, models: { ...config.models, ollama: ollamaModel } } : config;
    const allowed = canSelectProvider(candidate, target);
    if (!allowed.ok) {
      return { ok: false, error: allowed.reason ?? `Cannot select ${PROVIDERS[target].label}.` };
    }

    if (session.revoked) {
      return { ok: false, error: 'This phone is no longer paired. Pair again with the new code on the PC.' };
    }
    const next = withProvider(config, target, ollamaModel);
    try {
      await persistConfig(next);
    } catch (error) {
      return { ok: false, ...safeError(error) };
    }

    const meta = PROVIDERS[target];
    const switchedModel = getActiveModel(next) ?? '(none)';
    let text = `Switched to ${meta.label} (model: ${switchedModel}). History kept.`;
    if (meta.requiresKey) {
      try {
        const info = await options.keys.get(target);
        if (!info) {
          text += `\nnote: no API key found for ${meta.label}. Run keyhush init on the PC to add one, or set ${meta.apiKeyEnvVars.join(' or ')}.`;
        }
      } catch (error) {
        text += `\nnote: ${hideKeyText(describeError(error).message)}`;
      }
    }
    return { ok: true, text: hideKeyText(text) };
  }

  async function commandModel(arg: string, session: SessionRecord): Promise<CommandOutcome> {
    const meta = PROVIDERS[config.provider];
    const current = getActiveModel(config);
    if (!arg) {
      return {
        ok: true,
        text: `model     ${current ?? '(none)'}\nprovider  ${meta.label}\nUse /model <id> to change it, or /models to list available models.`,
      };
    }

    if (session.revoked) {
      return { ok: false, error: 'This phone is no longer paired. Pair again with the new code on the PC.' };
    }
    let next: Config;
    try {
      next = withModel(config, arg);
    } catch (error) {
      return { ok: false, ...safeError(error) };
    }
    try {
      await persistConfig(next);
    } catch (error) {
      return { ok: false, ...safeError(error) };
    }
    return {
      ok: true,
      text: `Model set to ${next.models[next.provider] ?? arg} (${meta.label}). History kept.`,
    };
  }

  async function commandModels(arg: string): Promise<CommandOutcome> {
    const showAll = arg.toLowerCase() === 'all';
    const id = config.provider;
    const meta = PROVIDERS[id];
    const baseUrl = id === 'custom' ? config.customBaseUrl : undefined;

    if (id === 'custom' && !baseUrl) {
      return { ok: false, error: 'No custom endpoint is configured.', hint: 'Run `keyhush init` on the PC and choose Custom endpoint.' };
    }

    let keyInfo: ResolvedKey | null = null;
    try {
      keyInfo = await options.keys.get(id);
    } catch (error) {
      return { ok: false, ...safeError(error) };
    }
    if (meta.requiresKey && !keyInfo) {
      return {
        ok: false,
        error: `No API key found for ${meta.label}.`,
        hint: `Run keyhush init on the PC to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`,
      };
    }

    let models: ModelInfo[];
    try {
      models = await options.providers[id].listModels({ apiKey: keyInfo?.secret, baseUrl });
    } catch (error) {
      return { ok: false, ...safeError(error, keyInfo?.secret) };
    }

    const lines: string[] = [];
    if (models.length === 0) {
      if (id === 'ollama') {
        lines.push('Ollama is running, but it has no models installed.', 'Add one first on the PC, for example: ollama pull gemma4');
      } else if (id === 'openrouter' && !showAll) {
        lines.push('OpenRouter did not list any free chat models right now. Use /models all to see every model.');
      } else {
        lines.push('The provider returned no models.');
      }
      return { ok: true, text: lines.join('\n') };
    }

    if (id === 'openrouter') {
      const freeTotal = models.filter((model) => model.free).length;
      const candidates = (showAll ? [...models] : models.filter((model) => model.free)).sort(
        (a, b) => Number(Boolean(b.free)) - Number(Boolean(a.free)) || a.id.localeCompare(b.id),
      );
      if (candidates.length === 0) {
        return { ok: true, text: 'OpenRouter did not list any free chat models right now. Use /models all to see every model.' };
      }
      const limit = showAll ? 60 : 40;
      lines.push(
        showAll
          ? `OpenRouter chat models (${models.length} total):`
          : `OpenRouter free chat models (${freeTotal} free of ${models.length} chat models):`,
      );
      for (const model of candidates.slice(0, limit)) {
        const tag = model.free ? '[free]' : '[paid]';
        lines.push(`  ${tag} ${model.id}${model.label ? ` — ${model.label}` : ''}`);
      }
      if (candidates.length > limit) {
        lines.push(`Showing ${limit} of ${candidates.length}. Use /model <id> to set any model.`);
      } else {
        lines.push('Use /model <id> to set a model.');
      }
      if (!showAll) lines.push('Free variants have rate limits. Use /models all to include paid models.');
      return { ok: true, text: hideKeyText(lines.join('\n'), keyInfo?.secret) };
    }

    const sorted = [...models].sort((a, b) => a.id.localeCompare(b.id));
    const limit = id === 'ollama' ? 100 : 60;
    lines.push(`${meta.label} models (${sorted.length}):`);
    for (const model of sorted.slice(0, limit)) lines.push(`  ${model.id}`);
    if (sorted.length > limit) {
      lines.push(`Showing ${limit} of ${sorted.length}. Use /model <id> to set any model.`);
    } else {
      lines.push('Use /model <id> to set a model.');
    }
    return { ok: true, text: hideKeyText(lines.join('\n'), keyInfo?.secret) };
  }

  async function runCommand(session: SessionRecord, raw: string): Promise<CommandOutcome> {
    const trimmed = raw.trim();
    const match = /^\/([A-Za-z][A-Za-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(trimmed);
    if (!match) {
      const first = trimmed.split(/\s+/)[0] ?? trimmed;
      return { ok: false, error: `Unknown command: ${first}`, hint: 'Type /help to see available commands.' };
    }
    const command = (match[1] ?? '').toLowerCase();
    const arg = (match[2] ?? '').trim();

    switch (command) {
      case 'help':
        return { ok: true, text: PHONE_HELP_TEXT };
      case 'clear':
        session.history.length = 0;
        return { ok: true, text: 'Conversation cleared.', cleared: true };
      case 'exit':
      case 'quit':
        return {
          ok: true,
          text: 'Nothing to exit on the phone. Tap Unpair to end this session, or press Ctrl+C on the PC to stop the server.',
        };
      case 'status':
        return commandStatus(session);
      case 'provider':
        return commandProvider(arg, session);
      case 'model':
        return commandModel(arg, session);
      case 'models':
        return commandModels(arg);
      default:
        return { ok: false, error: `Unknown command: /${command}`, hint: 'Type /help to see available commands.' };
    }
  }

  function handleSession(req: IncomingMessage, res: ServerResponse): void {
    const auth = authSession(req);
    if (!auth) {
      const headers: Record<string, string> = {};
      if (readCookie(req, SESSION_COOKIE)) headers['Set-Cookie'] = clearSessionCookie();
      sendJson(res, 200, { paired: false }, headers);
      return;
    }
    sendJson(res, 200, { paired: true, ...statePayload(config), history: historyPayload(auth.session) });
  }

  async function handlePair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const clientKey = clientAddressKey(req);
    const limit = pairingLimiter.check(clientKey);
    if (!limit.allowed) {
      const retryAfterSeconds = limit.retryAfterSeconds ?? 1;
      req.resume();
      log('Pairing rate limited.');
      sendJson(
        res,
        429,
        {
          ok: false,
          error: 'Too many pairing attempts. Wait a little and try again.',
          reason: 'rate_limited',
          retryAfterSeconds,
        },
        { 'Retry-After': String(retryAfterSeconds) },
      );
      return;
    }
    const body = await readJsonBody(req);
    const result = manager.pair(body.code, clientKey);
    if (!result.ok) {
      if (result.reason === 'expired') {
        // Re-arm immediately so the next attempt uses the fresh code printed on the PC.
        manager.rotateCode('expired');
      }
      if (result.reason === 'locked') {
        log('Pairing locked for a client after too many wrong codes.');
        const retryAfterSeconds = result.retryAfterSeconds ?? 1;
        sendJson(
          res,
          429,
          {
            ok: false,
            error: result.message,
            reason: result.reason,
            retryAfterSeconds,
            ...(result.attemptsLeft !== undefined ? { attemptsLeft: result.attemptsLeft } : {}),
          },
          { 'Retry-After': String(retryAfterSeconds) },
        );
        return;
      }
      sendJson(res, 401, {
        ok: false,
        error: result.message,
        reason: result.reason,
        ...(result.attemptsLeft !== undefined ? { attemptsLeft: result.attemptsLeft } : {}),
      });
      return;
    }
    const maxAge = Math.max(1, Math.floor((result.expiresAt - now()) / 1000));
    log('Phone paired.');
    sendJson(
      res,
      200,
      { ok: true, ...statePayload(config), history: [] },
      { 'Set-Cookie': sessionCookie(result.token, maxAge) },
    );
  }

  const SESSION_BUSY_ERROR = 'A reply is still streaming. Wait for it to finish.';

  function sendSessionBusy(req: IncomingMessage, res: ServerResponse): void {
    req.resume();
    sendJson(res, 409, { ok: false, error: SESSION_BUSY_ERROR });
  }

  async function handleCommand(req: IncomingMessage, res: ServerResponse, session: SessionRecord): Promise<void> {
    if (session.busy) {
      sendSessionBusy(req, res);
      return;
    }
    session.busy = 'command';
    try {
      const body = await readJsonBody(req);
      const command = typeof body.command === 'string' ? body.command.trim() : '';
      if (!command) throw new HttpError(400, 'Type a command first.');
      if (command.length > MAX_COMMAND_CHARS) throw new HttpError(400, 'That command is too long.');
      if (!command.startsWith('/')) throw new HttpError(400, 'Commands start with /.');
      const outcome = await runCommand(session, command);
      if (session.revoked) {
        sendUnauthorized(req, res);
        return;
      }
      if (outcome.ok) {
        sendJson(res, 200, {
          ok: true,
          text: outcome.text,
          ...(outcome.cleared ? { cleared: true } : {}),
          ...statePayload(config),
        });
      } else {
        sendJson(res, 200, {
          ok: false,
          error: outcome.error,
          ...(outcome.hint ? { hint: outcome.hint } : {}),
          ...statePayload(config),
        });
      }
    } finally {
      if (session.busy === 'command') session.busy = null;
    }
  }

  async function handleUnpair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const token = readCookie(req, SESSION_COOKIE);
    if (!token) {
      sendJson(res, 401, { error: 'This phone is not paired.' });
      return;
    }
    const session = manager.authenticate(token);
    if (!session) {
      sendJson(res, 401, { error: 'This phone is not paired.' }, { 'Set-Cookie': clearSessionCookie() });
      return;
    }
    session.activeAbort?.abort();
    manager.revoke(token);
    log('Phone unpaired.');
    manager.rotateCode('unpaired');
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
  }

  async function handleChat(req: IncomingMessage, res: ServerResponse, session: SessionRecord): Promise<void> {
    if (session.busy) {
      sendSessionBusy(req, res);
      return;
    }
    session.busy = 'chat';
    const abort = new AbortController();
    session.activeAbort = abort;
    try {
      const body = await readJsonBody(req);
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) throw new HttpError(400, 'Type a message first.');
      if (message.length > MAX_MESSAGE_CHARS) {
        throw new HttpError(400, `That message is too long. Keep it under ${MAX_MESSAGE_CHARS} characters.`);
      }
      if (message.startsWith('/')) throw new HttpError(400, 'Use the command route for slash commands.');
      if (abort.signal.aborted || session.revoked) {
        sendUnauthorized(req, res);
        return;
      }

      const providerId = config.provider;
      const meta = PROVIDERS[providerId];
      const model = getActiveModel(config);
      if (!model) {
        sendJson(res, 400, { error: 'No model is selected for this provider.', hint: 'Run `keyhush init` on the PC to pick one.' });
        return;
      }
      if (providerId === 'custom' && !config.customBaseUrl) {
        sendJson(res, 400, { error: 'No custom endpoint is configured.', hint: 'Run `keyhush init` on the PC and choose Custom endpoint.' });
        return;
      }

      let keyInfo: ResolvedKey | null;
      try {
        keyInfo = await options.keys.get(providerId);
      } catch (error) {
        sendJson(res, 400, safeError(error));
        return;
      }
      if (meta.requiresKey && !keyInfo) {
        sendJson(res, 400, {
          error: `No API key found for ${meta.label}.`,
          hint: `Run \`keyhush init\` on the PC to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`,
        });
        return;
      }

      if (abort.signal.aborted || session.revoked) {
        sendUnauthorized(req, res);
        return;
      }
      res.writeHead(200, {
        ...baseHeaders(),
        'Content-Type': 'text/event-stream; charset=utf-8',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();

      const sendEvent = (event: Record<string, unknown>): void => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
      };
      const onClose = (): void => {
        if (!res.writableEnded) abort.abort();
      };
      res.on('close', onClose);

      const pending: SessionMessage[] = [...session.history, { role: 'user', content: message }];
      const requestMessages = pending.map((entry) => ({ role: entry.role, content: entry.content }));
      const baseUrl = providerId === 'custom' ? config.customBaseUrl : undefined;
      let reply = '';

      try {
        await options.providers[providerId].chat(
          { model, apiKey: keyInfo?.secret, baseUrl, messages: requestMessages, signal: abort.signal },
          (delta) => {
            if (!delta) return;
            reply += delta;
            sendEvent({ type: 'delta', text: delta });
          },
        );
        if (!reply) {
          throw new ProviderError('The provider returned an empty reply.', {
            kind: 'empty',
            hint: 'Try again, or pick another model with /models.',
          });
        }
        if (!abort.signal.aborted) {
          session.history.push(
            { role: 'user', content: message },
            { role: 'assistant', content: reply, providerId, model },
          );
          sendEvent({ type: 'done' });
        }
      } catch (error) {
        if (abort.signal.aborted || isAbortError(error) || (error instanceof ProviderError && error.kind === 'aborted')) {
          sendEvent({ type: 'error', code: 'stopped', message: 'Stopped. Your message was not added to the conversation.' });
        } else {
          const safe = safeError(error, keyInfo?.secret);
          sendEvent({
            type: 'error',
            code: 'error',
            message: safe.error,
            ...(safe.hint ? { hint: safe.hint } : {}),
            ...(reply ? { discarded: true } : {}),
          });
        }
      } finally {
        res.off('close', onClose);
        if (session.activeAbort === abort) session.activeAbort = null;
        if (!res.writableEnded) res.end();
      }
    } finally {
      if (session.activeAbort === abort) session.activeAbort = null;
      if (session.busy === 'chat') session.busy = null;
    }
  }

  function sendUnauthorized(req: IncomingMessage, res: ServerResponse): void {
    const headers: Record<string, string> = {};
    if (readCookie(req, SESSION_COOKIE)) headers['Set-Cookie'] = clearSessionCookie();
    sendJson(
      res,
      401,
      {
        error: 'This phone is not paired or the session ended. Pair again with the new code shown on the PC.',
        reason: 'session_expired',
      },
      headers,
    );
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      throw new HttpError(400, 'Bad request.');
    }
    const pathname = url.pathname;

    if (pathname === '/api/session') {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
      handleSession(req, res);
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      const asset = assets.get(pathname);
      if (asset) {
        sendBuffer(
          res,
          200,
          asset.body,
          asset.contentType,
          { 'Cache-Control': asset.cacheControl },
          method === 'HEAD',
        );
        return;
      }
    }

    if (pathname === '/api/providers') {
      if (method !== 'GET') throw new HttpError(405, 'Method not allowed.');
      checkOrigin(req);
      const auth = authSession(req);
      if (!auth) {
        sendUnauthorized(req, res);
        return;
      }
      sendJson(res, 200, await providersPayload());
      return;
    }
    if (pathname === '/api/models') {
      if (method !== 'GET') throw new HttpError(405, 'Method not allowed.');
      checkOrigin(req);
      const auth = authSession(req);
      if (!auth) {
        sendUnauthorized(req, res);
        return;
      }
      await handleModels(res, url);
      return;
    }

    if (pathname === '/api/pair') {
      if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      checkOrigin(req);
      await handlePair(req, res);
      return;
    }
    if (pathname === '/api/chat') {
      if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      checkOrigin(req);
      const auth = authSession(req);
      if (!auth) {
        sendUnauthorized(req, res);
        return;
      }
      await handleChat(req, res, auth.session);
      return;
    }
    if (pathname === '/api/command') {
      if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      checkOrigin(req);
      const auth = authSession(req);
      if (!auth) {
        sendUnauthorized(req, res);
        return;
      }
      await handleCommand(req, res, auth.session);
      return;
    }
    if (pathname === '/api/unpair') {
      if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      checkOrigin(req);
      await handleUnpair(req, res);
      return;
    }

    throw new HttpError(404, 'Not found.');
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await route(req, res);
    } catch (error) {
      if (res.writableEnded) return;
      if (error instanceof HttpError) {
        if (!res.headersSent) {
          sendJson(res, error.status, { error: error.message, ...(error.hint ? { hint: error.hint } : {}) });
        } else {
          res.end();
        }
        return;
      }
      log('A request failed.');
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'The server hit an unexpected error. Check the keyhush terminal on the PC.' });
      } else {
        res.end();
      }
    }
  }

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort, host);
  });

  server.on('error', () => {
    log('The server had a network error.');
  });
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  const pruneTimer = setInterval(() => {
    manager.pruneExpired();
    pairingLimiter.prune();
  }, 60_000);
  pruneTimer.unref();
  scheduleCodeExpiry();

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : requestedPort;

  let closing: Promise<void> | null = null;
  function close(): Promise<void> {
    if (closing) return closing;
    closing = new Promise<void>((resolve) => {
      clearInterval(pruneTimer);
      clearCodeExpiryTimer();
      manager.revokeAll();
      pairingLimiter.prune();
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
      server.closeAllConnections();
    });
    return closing;
  }

  return {
    server,
    host,
    port,
    get pairingCode(): string {
      return manager.code;
    },
    manager,
    close,
  };
}
