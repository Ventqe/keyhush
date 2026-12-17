import assert from 'node:assert/strict';
import test from 'node:test';
import { runChat } from '../src/commands/chat.js';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { ProviderError, RequestAbortedError } from '../src/errors.js';
import { PROVIDER_IDS } from '../src/providers/catalog.js';
import type {
  ChatRequest,
  ModelInfo,
  ModelListRequest,
  Provider,
  ProviderId,
  Providers,
  TextHandler,
} from '../src/providers/types.js';
import { Secret } from '../src/security/secrets.js';
import type { LineInput } from '../src/ui/line-input.js';
import { SPINNER_WORDS } from '../src/ui/spinner.js';
import { createStyle, plainStyle, type Style } from '../src/ui/style.js';
import { ScriptedInput, fakeAnthropicKey, fakeGroqKey, fakeOpenAIKey } from './helpers.js';

type KeyMap = Partial<Record<ProviderId, string>>;

function keyStoreFor(keys: KeyMap): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

class InteractiveScriptedInput implements LineInput {
  readonly interactive = true;
  private readonly lines: string[];
  private handler: (() => void) | null = null;
  closed = false;

  constructor(lines: readonly string[]) {
    this.lines = [...lines];
  }

  readonly styles: Style[] = [];

  next(): Promise<string | null> {
    if (this.closed) return Promise.resolve(null);
    return Promise.resolve(this.lines.length > 0 ? (this.lines.shift() ?? null) : null);
  }

  setStyle(style: Style): void {
    this.styles.push(style);
  }

  onInterrupt(handler: () => void): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  interrupt(): void {
    this.handler?.();
  }
}

function multiConfig(overrides: Partial<Config> = {}): Config {
  let config = createDefaultConfig();
  config = withProvider(config, 'openai', 'gpt-test');
  config = withProvider(config, 'groq', 'groq-test');
  config = withProvider(config, 'anthropic', 'claude-test');
  config = withProvider(config, 'openai', 'gpt-test');
  return { ...config, ...overrides };
}

type ChatBehavior = (id: ProviderId, request: ChatRequest, onText: TextHandler) => Promise<void> | void;

interface RunOptions {
  config?: Config;
  keys?: KeyMap;
  lines?: string[];
  input?: LineInput;
  style?: Style;
  columns?: number;
  accessible?: boolean;
  accessibleForced?: boolean;
  onChat?: ChatBehavior;
  checkOllama?: () => Promise<{ running: boolean; version?: string }>;
}

async function run(options: RunOptions = {}) {
  const config = options.config ?? multiConfig();
  const accessible = options.accessible ?? config.accessible === true;
  const style =
    options.style ??
    (accessible ? createStyle({ isTTY: true }, {}, 'hush', { accessible: true }) : plainStyle);
  const input = options.input ?? new ScriptedInput(options.lines ?? ['/exit']);
  let out = '';
  let err = '';
  const saved: Config[] = [];
  const calls: Array<{ id: ProviderId; request: ChatRequest }> = [];
  const keys = options.keys ?? {
    openai: fakeOpenAIKey(),
    groq: fakeGroqKey(),
    anthropic: fakeAnthropicKey(),
  };

  const entry = (id: ProviderId): Provider => ({
    id,
    async chat(request, onText) {
      calls.push({ id, request });
      if (options.onChat) await options.onChat(id, request, onText);
      else onText(`Reply from ${id} for ${request.model}.`);
    },
    async listModels(_request?: ModelListRequest): Promise<ModelInfo[]> {
      return [];
    },
  });
  const providers = Object.fromEntries(PROVIDER_IDS.map((id) => [id, entry(id)])) as unknown as Providers;

  await runChat({
    config,
    keys: keyStoreFor(keys),
    providers,
    saveConfig: async (next) => {
      saved.push(next);
    },
    input,
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    style,
    ...(options.columns !== undefined ? { columns: options.columns } : {}),
    ...(options.accessibleForced !== undefined ? { accessibleForced: options.accessibleForced } : {}),
    checkOllama: options.checkOllama ?? (async () => ({ running: false })),
  });

  return { input, out, err, saved, calls };
}

const BOX_CHARS = /[─│┌┐└┘╭╮╰╯═║╔╗╚╝█▀▄›❯]/;

test('accessible chat skips the banner, wraps plain line-by-line output, and emits no ANSI or spinner', async () => {
  const input = new InteractiveScriptedInput(['Hello', '/help', '/status', '/provider', '/theme', '/exit']);
  const result = await run({
    accessible: true,
    input,
    columns: 32,
    onChat: async (_id, _request, onText) => {
      onText('# Heading\n\n');
      onText('This is a very long sentence that must wrap cleanly within the terminal width.\n');
      onText('- item one\n');
    },
  });

  assert.equal(result.err, '');
  assert.ok(!result.out.includes('Welcome to keyhush'));
  assert.ok(!result.out.includes('\x1b'));
  assert.ok(!result.out.includes('\r'));
  assert.ok(!BOX_CHARS.test(result.out), 'accessible output must not use box drawing or fancy prompts');
  for (const word of SPINNER_WORDS) assert.ok(!result.out.includes(word), `spinner word leaked: ${word}`);

  assert.ok(result.out.includes('AI:\n'));
  assert.ok(result.out.includes('Heading'));
  assert.ok(!result.out.includes('# Heading'));
  const flat = result.out.replace(/\n/g, ' ');
  assert.ok(result.out.includes('/help - Show this help'));
  assert.ok(flat.includes('/a11y [on|off] - Turn screen reader mode on or off'));
  assert.ok(!result.out.includes('/help              Show this help'));
  assert.ok(result.out.includes('Provider: OpenAI'));
  assert.ok(result.out.includes('Model: gpt-test'));
  assert.ok(result.out.includes('Screen reader mode: on'));
  assert.ok(result.out.includes('* OpenAI (current)'));
  assert.ok(result.out.includes('Model: gpt-test'));
  assert.ok(result.out.includes('Key: sk-...'));
  assert.ok(flat.includes('- contrast - Bold paired colours readable on dark and light terminals'));
  assert.ok(flat.includes('* hush - Teal accent colours (default) (current)'));
  assert.ok(!result.out.includes('model     gpt-test'));
  assert.ok(!result.out.includes('provider  OpenAI'));

  const lines = result.out.split('\n').filter((line) => line.length > 0);
  assert.ok(lines.length > 5);
  for (const line of lines) {
    assert.ok(line.length <= 32, `line longer than terminal width 32: ${JSON.stringify(line)}`);
  }
});

test('accessible /compare, /duo, /swarm with keyboard y and /undo are plain and box-free', async () => {
  const input = new InteractiveScriptedInput([
    '/compare compare question',
    '/duo duo task',
    '/swarm swarm task',
    'y',
    '/undo',
    '/status',
    '/exit',
  ]);
  const result = await run({
    accessible: true,
    input,
    columns: 64,
    onChat: async (id, request, onText) => {
      onText(`Answer from ${id} using ${request.model}.\n`);
    },
  });

  assert.equal(result.err, '');
  assert.ok(!result.out.includes('\x1b'));
  assert.ok(!result.out.includes('\r'));
  assert.ok(!BOX_CHARS.test(result.out), 'accessible multi-model output must not use box drawing');
  assert.ok(!result.out.includes('\u2500\u2500'));

  assert.ok(result.out.includes('Compare: '));
  assert.ok(result.out.includes('Answer from '));
  assert.ok(result.out.includes('Compare summary'));
  assert.ok(result.out.includes('Stage 1: writer'));
  assert.ok(result.out.includes('Stage 2: checker'));
  assert.ok(result.out.includes('Duo summary'));
  assert.ok(result.out.includes('Swarm estimate (before any request)'));
  assert.ok(result.out.includes('Worker '));
  assert.ok(result.out.includes('Merger '));
  assert.ok(result.out.includes('Run? [y/N]'));
  assert.ok(result.out.includes('Swarm summary'));
  assert.ok(result.out.includes('Merged answer'));
  assert.ok(result.out.includes('Undo: removed 2 messages from history'));
  assert.ok(result.out.includes('History: 4 messages (2 turns)'));
  assert.ok(!result.out.includes('worker  '));
  assert.ok(!result.out.includes('Stage 1 —'));
  assert.ok(result.calls.length >= 8, `expected 2 compare + 2 duo + 4 swarm calls, got ${result.calls.length}`);
  assert.equal(input.closed, true);
});

test('accessible /swarm Run? [y/N] accepts keyboard n and sends nothing', async () => {
  const input = new InteractiveScriptedInput(['/swarm swarm task', 'n', '/exit']);
  const result = await run({ accessible: true, input });

  assert.equal(result.calls.length, 0);
  assert.ok(result.out.includes('Run? [y/N]'));
  assert.ok(result.out.includes('Swarm cancelled. Nothing was sent.'));
  assert.ok(!result.out.includes('\x1b'));
  assert.equal(result.err, '');
});

test('/a11y toggles screen reader mode, saves the setting, wraps output, and rejects bad options plainly', async () => {
  const style = createStyle({ isTTY: true }, {}, 'hush');
  const input = new ScriptedInput(['/a11y', '/a11y on', 'Hello', '/a11y off', '/exit']);
  const result = await run({
    config: multiConfig({ accessible: false }),
    input,
    style,
    columns: 36,
  });

  assert.ok(result.out.includes('Screen reader mode is off.'));
  assert.ok(result.out.includes('Use /a11y on or /a11y off.'));
  assert.ok(result.out.includes('Screen reader mode is on.'));
  assert.ok(result.out.includes('Screen reader mode is off.'));
  assert.deepEqual(
    result.saved.map((config) => config.accessible),
    [true, false],
  );

  const onStart = result.out.indexOf('Screen reader mode is on.');
  const onEnd = result.out.indexOf('Screen reader mode is off.', onStart + 1);
  assert.ok(onStart >= 0 && onEnd > onStart);
  const accessiblePart = result.out.slice(onStart, onEnd);
  assert.ok(!accessiblePart.includes('\x1b'), 'output must be plain after /a11y on');
  assert.ok(accessiblePart.includes('\nAI:\n'));
  assert.ok(accessiblePart.includes('you> Hello'));
  assert.ok(accessiblePart.includes('Reply from openai for gpt-test.'));
  for (const line of result.out.split('\n').filter((line) => line.length > 0)) {
    if (result.out.indexOf(line) >= onStart) {
      assert.ok(line.length <= 36, `wrapped line too long: ${JSON.stringify(line)}`);
    }
  }
  assert.equal(result.err, '');

  const bad = await run({
    accessible: true,
    lines: ['/a11y maybe', '/exit'],
  });
  assert.equal(bad.err.trim().split('\n').length, 1);
  assert.ok(!bad.err.includes('\x1b'));
  assert.ok(bad.err.includes('Unknown /a11y option: maybe.'));
  assert.ok(bad.err.includes('Use /a11y on or /a11y off.'));
});

test('/a11y off keeps screen reader mode on when a flag or env var forces it, but saves off', async () => {
  const result = await run({
    config: multiConfig({ accessible: true }),
    accessible: true,
    accessibleForced: true,
    lines: ['/a11y off', '/a11y', '/exit'],
  });

  assert.equal(result.saved.length, 1);
  assert.equal(result.saved[0]?.accessible, false);
  const flattened = result.out.replace(/\n/g, ' ');
  assert.ok(flattened.includes('Screen reader mode stays on for this run because --accessible or KEYHUSH_ACCESSIBLE is set.'));
  assert.ok(result.out.includes('Saved setting updated to off.'));
  assert.ok(result.out.includes('Screen reader mode is on.'));
  assert.ok(result.out.includes('It is on for this run because --accessible or KEYHUSH_ACCESSIBLE is set.'));
  assert.ok(!result.out.includes('\x1b'));
  assert.equal(result.err, '');
});

test('NO_COLOR chat emits no ANSI, no spinner and renders markdown plain; /theme contrast saves and applies', async () => {
  const noColorStyle = createStyle({ isTTY: true }, { NO_COLOR: '1' }, 'hush');
  assert.equal(noColorStyle.enabled, false);
  const input = new InteractiveScriptedInput(['Hello', '/exit']);
  const noColor = await run({
    config: multiConfig(),
    input,
    style: noColorStyle,
    onChat: async (_id, _request, onText) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      onText('# Title\n\n');
      onText('**bold** and `code`\n');
    },
  });

  assert.equal(noColor.err, '');
  assert.ok(!noColor.out.includes('\x1b'));
  assert.ok(!noColor.out.includes('\r'));
  for (const word of SPINNER_WORDS) assert.ok(!noColor.out.includes(word), `spinner leaked: ${word}`);
  assert.ok(noColor.out.includes('Title'));
  assert.ok(!noColor.out.includes('# Title'));
  assert.ok(noColor.out.includes('bold and code'));
  assert.ok(!noColor.out.includes('**'));

  const contrast = await run({
    config: multiConfig(),
    lines: ['/theme contrast', '/theme', '/exit'],
    style: createStyle({ isTTY: true }, {}, 'hush'),
  });
  assert.equal(contrast.saved.length, 1);
  assert.equal(contrast.saved[0]?.theme, 'contrast');
  const contrastPlain = contrast.out.replace(/\x1b\[[0-9;]*m/g, '');
  assert.ok(contrastPlain.includes('Theme set to High contrast (contrast).'));
  assert.ok(contrastPlain.includes('High contrast'));
  assert.equal(contrast.err, '');
});

test('Ctrl+C during an accessible reply stops it, keeps the app running and accepts the next prompt', async () => {
  const input = new InteractiveScriptedInput(['First', '/status', '/exit']);
  const result = await run({
    accessible: true,
    input,
    onChat: async (_id, request, onText) => {
      onText('partial');
      await new Promise<void>((_resolve, reject) => {
        if (request.signal?.aborted) {
          reject(new RequestAbortedError());
          return;
        }
        request.signal?.addEventListener('abort', () => reject(new RequestAbortedError()), { once: true });
        // Interrupt only after the stream is live and the abort listener is set.
        input.interrupt();
      });
    },
  });

  assert.ok(result.out.includes('partial'));
  assert.ok(result.out.includes('Stopped.'));
  assert.ok(result.out.includes('Your message was not added to the conversation.'));
  assert.ok(result.out.includes('0 messages (0 turns)'));
  assert.ok(!result.out.includes('\x1b'));
  assert.ok(!result.out.includes('\r'));
  assert.equal(result.err, '');
  assert.equal(input.closed, true);
});

test('accessible provider errors are plain single-line messages with a next step and no raw JSON', async () => {
  const rawJson = JSON.stringify({
    error: {
      message: 'Rate limit reached for gpt-test',
      type: 'rate_limit_exceeded',
    },
  });
  const modelJson = JSON.stringify({
    error: {
      code: 'model_not_found',
      message: 'The model bad-model does not exist',
    },
  });
  const result = await run({
    accessible: true,
    columns: 300,
    lines: ['First', 'Second', '/exit'],
    onChat: async (_id, request) => {
      const last = request.messages.at(-1)?.content;
      if (last === 'First') {
        throw new ProviderError(rawJson, { kind: 'rate_limit', provider: 'OpenAI' });
      }
      throw new ProviderError(modelJson, { kind: 'missing_model', provider: 'OpenAI', model: 'bad-model' });
    },
  });

  const errorLines = result.err.trim().split('\n');
  assert.equal(errorLines.length, 2, `expected two plain error lines, got: ${result.err}`);
  assert.ok(!result.err.includes('\x1b'));
  assert.ok(!result.err.includes('{'));
  assert.ok(!result.err.includes('}'));
  assert.ok(!result.err.includes('rate_limit_exceeded'));
  assert.ok(!result.err.includes('model_not_found'));
  assert.ok(!result.err.includes('\n  '));

  assert.ok(errorLines[0]?.includes('error:'));
  assert.match(errorLines[0] ?? '', /rate limiting/i);
  assert.match(errorLines[0] ?? '', /Wait a moment/i);
  assert.ok(errorLines[1]?.includes('bad-model'));
  assert.match(errorLines[1] ?? '', /was not found/i);
  assert.match(errorLines[1] ?? '', /\/models/);
});

test('accessible cost cap warnings and prompts are plain, wrapped and send nothing without yes', async () => {
  const config: Config = { ...createDefaultConfig(), accessible: true, costCaps: { openai: 0.000001 } };
  const blocked = await run({
    config,
    accessible: true,
    columns: 400,
    lines: ['Hello', '/exit'],
  });

  assert.equal(blocked.calls.length, 0);
  assert.ok(blocked.err.trim().split('\n').length === 1);
  assert.ok(!blocked.err.includes('\x1b'));
  assert.ok(blocked.err.includes('Estimated cost'));
  assert.ok(blocked.err.includes('would pass your spend cap'));
  assert.ok(blocked.err.includes('The request was stopped to stay under the cap.'));
  assert.ok(blocked.err.includes('/cost cap'));

  const input = new InteractiveScriptedInput(['Hello', 'n', '/exit']);
  const prompted = await run({ config, accessible: true, input });
  assert.equal(prompted.calls.length, 0);
  assert.ok(prompted.out.includes('Continue anyway? [y/N]'));
  assert.ok(prompted.out.includes('Request stopped. Nothing was sent.'));
  assert.ok(!prompted.out.includes('\x1b'));
  assert.ok(!prompted.out.includes('\r'));
  assert.equal(prompted.err, '');
});
