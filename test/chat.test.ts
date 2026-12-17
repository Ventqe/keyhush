import assert from 'node:assert/strict';
import test from 'node:test';
import { runChat } from '../src/commands/chat.js';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { ProviderError, RequestAbortedError } from '../src/errors.js';
import { PROVIDER_IDS } from '../src/providers/catalog.js';
import { ollamaNotRunningError } from '../src/providers/ollama.js';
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
import { ScriptedInput, fakeGroqKey, fakeOpenAIKey, fakeOpenRouterKey } from './helpers.js';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class InteractiveScriptedInput implements LineInput {
  readonly interactive = true;
  readonly styles: Style[] = [];
  closed = false;
  private readonly lines: string[];
  private readonly waiters: Array<(line: string | null) => void> = [];
  private ended = false;

  constructor(lines: readonly string[]) {
    this.lines = [...lines];
  }

  next(): Promise<string | null> {
    if (this.closed) return Promise.resolve(null);
    const line = this.lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.ended) return Promise.resolve(null);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  pushLine(line: string): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter(line);
    else this.lines.push(line);
  }

  finish(): void {
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }

  setStyle(style: Style): void {
    this.styles.push(style);
  }

  onInterrupt(): void {}

  close(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }
}

type KeyMap = Partial<Record<ProviderId, string>>;

function keyStoreFor(keys: KeyMap): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

type ChatCallback = (request: ChatRequest, onText: TextHandler, id: ProviderId) => Promise<void> | void;
type ModelsCallback = (request: ModelListRequest | undefined, id: ProviderId) => Promise<ModelInfo[]> | ModelInfo[];

type TestInput = ScriptedInput | InteractiveScriptedInput;

interface RunOptions {
  config?: Config;
  keys?: KeyMap;
  lines?: string[];
  input?: TestInput;
  style?: Style;
  onOut?: (text: string) => void;
  onChat?: ChatCallback;
  onModels?: ModelsCallback;
  checkOllama?: () => Promise<{ running: boolean; version?: string }>;
}

async function run(options: RunOptions) {
  const input: TestInput = options.input ?? new ScriptedInput(options.lines ?? ['/exit']);
  let out = '';
  let err = '';
  const saved: Config[] = [];
  const chats: Array<{ id: ProviderId; request: ChatRequest }> = [];
  const modelCalls: Array<{ id: ProviderId; baseUrl?: string; hasKey: boolean }> = [];

  const entry = (id: ProviderId): Provider => ({
    id,
    async chat(request, onText) {
      chats.push({ id, request });
      if (options.onChat) await options.onChat(request, onText, id);
      else onText(`reply from ${id}`);
    },
    async listModels(request) {
      modelCalls.push({ id, baseUrl: request?.baseUrl, hasKey: Boolean(request?.apiKey) });
      return options.onModels ? await options.onModels(request, id) : [];
    },
  });

  const providers = Object.fromEntries(PROVIDER_IDS.map((id) => [id, entry(id)])) as unknown as Providers;

  await runChat({
    config: options.config ?? createDefaultConfig(),
    keys: keyStoreFor(options.keys ?? {}),
    providers,
    saveConfig: async (next) => {
      saved.push(next);
    },
    input,
    out: (text) => {
      out += text;
      options.onOut?.(text);
    },
    err: (text) => {
      err += text;
    },
    style: options.style ?? plainStyle,
    checkOllama: options.checkOllama ?? (async () => ({ running: false })),
  });

  return { input, out, err, saved, chats, modelCalls };
}

test('streams replies, keeps multi-turn history, and /clear resets it', async () => {
  const raw = fakeOpenAIKey();
  const replies = [['Hi', '!'], ['Again']];
  let call = 0;

  const result = await run({
    keys: { openai: raw },
    lines: ['Hello', 'Second', '/status', '/clear', '/status', '/exit'],
    onChat: async (_request, onText) => {
      for (const chunk of replies[call++] ?? []) onText(chunk);
    },
  });

  assert.equal(result.chats.length, 2);
  assert.equal(result.chats[0]?.id, 'openai');
  assert.equal(result.chats[0]?.request.model, 'gpt-6-luna');
  assert.equal(result.chats[0]?.request.apiKey?.reveal(), raw);
  assert.deepEqual(result.chats[0]?.request.messages, [{ role: 'user', content: 'Hello' }]);
  assert.deepEqual(result.chats[1]?.request.messages, [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'Hi!' },
    { role: 'user', content: 'Second' },
  ]);

  assert.ok(result.out.includes('you › Hello\nai › Hi!\n\n'));
  assert.ok(result.out.includes('you › Second\nai › Again\n\n'));
  assert.ok(result.out.includes('Conversation cleared.'));
  assert.equal(result.err, '');

  const firstStatus = result.out.slice(result.out.indexOf('\nStatus\n') + 1, result.out.indexOf('you › /clear'));
  assert.ok(firstStatus.includes('4 messages (2 turns)'));
  assert.ok(firstStatus.includes('sk-...4f2a'));
  assert.ok(firstStatus.includes('OS keychain'));
  assert.ok(!result.out.includes(raw));

  const secondStatus = result.out.slice(result.out.lastIndexOf('Status'));
  assert.ok(secondStatus.includes('0 messages (0 turns)'));
  assert.ok(result.input.closed);
});

test('/model and /provider change the selection, save config, and keep models per provider', async () => {
  const result = await run({
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey() },
    lines: [
      '/model gpt-test',
      '/status',
      '/provider groq',
      '/model openai/gpt-oss-20b',
      '/provider openai',
      '/model',
      '/exit',
    ],
  });

  assert.equal(result.chats.length, 0);
  assert.equal(result.saved.length, 4);
  assert.deepEqual(
    result.saved.map((config) => [config.provider, config.models.openai, config.models.groq]),
    [
      ['openai', 'gpt-test', 'openai/gpt-oss-120b'],
      ['groq', 'gpt-test', 'openai/gpt-oss-120b'],
      ['groq', 'gpt-test', 'openai/gpt-oss-20b'],
      ['openai', 'gpt-test', 'openai/gpt-oss-20b'],
    ],
  );

  assert.ok(result.out.includes('Model set to gpt-test'));
  assert.ok(result.out.includes('Switched to Groq'));
  assert.ok(result.out.includes('Switched to OpenAI'));

  const status = result.out.slice(result.out.indexOf('\nStatus\n'), result.out.indexOf('you › /provider groq'));
  assert.ok(status.includes('model     gpt-test'));
  assert.ok(status.includes('sk-...4f2a'));

  const lastModel = result.out.slice(result.out.lastIndexOf('you › /model\n'));
  assert.ok(lastModel.includes('model     gpt-test'));
  assert.ok(lastModel.includes('provider  OpenAI'));
  assert.equal(result.err, '');
  assert.ok(!result.out.includes(fakeOpenAIKey()));
  assert.ok(!result.out.includes(fakeGroqKey()));
});

test('/provider warns when the new provider has no key, and a message stops before any request', async () => {
  const result = await run({ keys: {}, lines: ['/provider groq', 'Hello', '/status', '/exit'] });

  assert.equal(result.saved.length, 1);
  assert.equal(result.saved[0]?.provider, 'groq');
  assert.equal(result.chats.length, 0);
  assert.ok(result.out.includes('note:'));
  assert.ok(result.out.includes('no API key found for Groq'));
  assert.ok(result.out.includes('KEYHUSH_GROQ_API_KEY'));
  assert.ok(result.err.includes('No API key found for Groq.'));
  assert.ok(result.err.includes('keyhush init'));
  assert.ok(!result.out.includes('ai ›'));
  assert.ok(result.out.includes('0 messages (0 turns)'));
  assert.ok(result.out.includes('not set'));
});

test('a failed streaming reply is redacted, the partial turn is discarded, and history stays empty', async () => {
  const raw = fakeOpenAIKey();
  const result = await run({
    keys: { openai: raw },
    lines: ['Hello', '/status', '/exit'],
    onChat: async (_request, onText) => {
      onText('partial');
      throw new ProviderError(`Bad request for key ${raw}`, {
        kind: 'auth',
        hint: 'Run `keyhush init` to save a new key.',
      });
    },
  });

  assert.equal(result.chats.length, 1);
  assert.ok(result.out.includes('ai › partial\n'));
  assert.ok(result.out.includes('partial reply was discarded'));
  assert.ok(result.err.includes('error:'));
  assert.ok(result.err.includes('sk-...4f2a'));
  assert.ok(result.err.includes('keyhush init'));
  assert.ok(!result.err.includes(raw));
  assert.ok(!result.out.includes(raw));
  assert.ok(result.out.includes('0 messages (0 turns)'));
});

test('an empty reply is treated as an error and is not added to history', async () => {
  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/status', '/exit'],
    onChat: async () => {},
  });

  assert.equal(result.chats.length, 1);
  assert.ok(result.err.includes('The provider returned an empty reply.'));
  assert.ok(result.out.includes('0 messages (0 turns)'));
});

test('/models for OpenRouter shows free models by default and paid models only with "all"', async () => {
  const raw = fakeOpenRouterKey();
  const catalog: ModelInfo[] = [
    { id: 'openrouter/free', label: 'Free Models Router', free: true },
    { id: 'z-ai/glm-5.3:free', label: 'GLM 5.3 (free)', free: true },
    { id: 'paid/model-x', label: 'Paid Model X', free: false },
  ];
  const result = await run({
    config: withProvider(createDefaultConfig(), 'openrouter'),
    keys: { openrouter: raw },
    lines: ['/models', '/models all', '/exit'],
    onModels: async () => catalog,
  });

  assert.equal(result.modelCalls.length, 2);
  assert.equal(result.modelCalls[0]?.hasKey, true);

  const freePart = result.out.slice(
    result.out.indexOf('OpenRouter free chat models'),
    result.out.indexOf('you › /models all'),
  );
  assert.ok(freePart.includes('2 free of 3 chat models'));
  assert.ok(freePart.includes('[free] openrouter/free'));
  assert.ok(freePart.includes('Free Models Router'));
  assert.ok(freePart.includes('z-ai/glm-5.3:free'));
  assert.ok(!freePart.includes('paid/model-x'));

  const allPart = result.out.slice(result.out.indexOf('OpenRouter chat models'));
  assert.ok(allPart.includes('3 total'));
  assert.ok(allPart.includes('paid/model-x'));
  assert.ok(allPart.includes('[paid]'));
  assert.equal(result.err, '');
  assert.ok(!result.out.includes(raw));
});

test('/provider ollama checks the local server, blocks when stopped, and picks an installed model when running', async () => {
  const stopped = await run({
    lines: ['/provider ollama', '/exit'],
    checkOllama: async () => ({ running: false }),
  });
  assert.equal(stopped.saved.length, 0);
  assert.ok(stopped.err.includes('Ollama is not running at http://localhost:11434.'));
  assert.ok(stopped.err.includes('ollama serve'));

  const running = await run({
    lines: ['/provider local', '/exit'],
    checkOllama: async () => ({ running: true, version: '0.12.3' }),
    onModels: async (_request, id) => (id === 'ollama' ? [{ id: 'qwen3:8b' }, { id: 'gemma4' }] : []),
  });
  assert.equal(running.saved.length, 1);
  assert.equal(running.saved[0]?.provider, 'ollama');
  assert.equal(running.saved[0]?.models.ollama, 'gemma4');
  assert.ok(running.out.includes('Using local model gemma4.'));
  assert.ok(running.out.includes('Switched to Ollama (local)'));
  assert.ok(!running.out.includes('no API key found'));
  assert.equal(running.err, '');

  const noModels = await run({
    lines: ['/provider ollama', '/exit'],
    checkOllama: async () => ({ running: true }),
    onModels: async () => [],
  });
  assert.equal(noModels.saved.length, 0);
  assert.ok(noModels.err.includes('no models installed'));
  assert.ok(noModels.err.includes('ollama pull gemma4'));
});

test('/models for Ollama shows a clear not-running message', async () => {
  const result = await run({
    config: withProvider(createDefaultConfig(), 'ollama', 'gemma4'),
    lines: ['/models', '/exit'],
    onModels: async () => {
      throw ollamaNotRunningError();
    },
  });

  assert.equal(result.modelCalls.length, 1);
  assert.ok(result.err.includes('Ollama is not running at http://localhost:11434.'));
  assert.ok(result.err.includes('ollama serve'));
});

test('Ctrl+C stops a streaming reply and does not keep the partial turn', async () => {
  const input = new ScriptedInput(['Hello', '/status', '/exit']);

  const result = await run({
    input,
    keys: { openai: fakeOpenAIKey() },
    onChat: async (request, onText) => {
      onText('partial');
      await new Promise<void>((_resolve, reject) => {
        if (request.signal?.aborted) {
          reject(new RequestAbortedError());
          return;
        }
        request.signal?.addEventListener('abort', () => reject(new RequestAbortedError()), { once: true });
        // Interrupt only after the stream is live and the abort listener is set,
        // so slow CI machines cannot fire the interrupt before the request starts.
        input.interrupt();
      });
    },
  });

  assert.ok(result.out.includes('ai › partial\n'));
  assert.ok(result.out.includes('Stopped.'));
  assert.ok(result.out.includes('Your message was not added to the conversation.'));
  assert.ok(result.out.includes('0 messages (0 turns)'));
  assert.equal(result.err, '');
});

test('/help and invalid commands stay safe and suggest the right next step', async () => {
  const result = await run({
    lines: ['/help', '/nope', '/model', '/provider mystery', '/provider custom', '/exit'],
  });

  assert.equal(result.chats.length, 0);
  assert.equal(result.saved.length, 0);
  assert.ok(result.out.includes('/models [all]'));
  assert.ok(result.out.includes('Multi-line input:'));
  assert.ok(result.out.includes('Shift+Enter'));
  assert.ok(result.out.includes('model     gpt-6-luna'));
  assert.ok(result.out.includes('provider  OpenAI'));
  assert.ok(result.err.includes('Unknown command: /nope'));
  assert.ok(result.err.includes('Type /help'));
  assert.ok(result.err.includes('Unknown provider: mystery'));
  assert.ok(result.err.includes('No custom endpoint is configured yet.'));
});

test('/theme lists themes, saves the chosen theme, updates the style, and rejects unknown names', async () => {
  const result = await run({
    lines: ['/theme', '/theme dark', '/theme', '/theme nope', '/theme plain', '/theme hush', '/exit'],
  });

  assert.equal(result.chats.length, 0);
  assert.equal(result.saved.length, 3);
  assert.deepEqual(
    result.saved.map((config) => config.theme),
    ['dark', 'plain', 'hush'],
  );
  assert.ok(result.out.includes('Themes'));
  assert.ok(result.out.includes('Hush teal'));
  assert.ok(result.out.includes('(current)'));
  assert.ok(result.out.includes('Theme set to Dark'));
  assert.ok(result.out.includes('Theme set to Plain'));
  assert.ok(result.out.includes('Theme set to Hush teal'));
  assert.equal(result.input.styles.length, 3);
  assert.deepEqual(result.input.styles.map((style) => style.theme), ['dark', 'plain', 'hush']);
  assert.ok(result.err.includes('Unknown theme: nope'));
  assert.ok(result.err.includes('Choose one of: hush, dark, light, plain'));
});

test('non-TTY replies render markdown as plain text with no ANSI and no spinner', async () => {
  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/exit'],
    onChat: async (_request, onText) => {
      onText('# Heading\n\n');
      onText('**bold** and `code`\n');
      onText('- item\n');
    },
  });

  assert.ok(!result.out.includes('\x1b['));
  assert.ok(!result.err.includes('\x1b['));
  assert.ok(result.out.includes('Heading'));
  assert.ok(!result.out.includes('# Heading'));
  assert.ok(result.out.includes('bold and code'));
  assert.ok(result.out.includes('- item'));
  for (const word of SPINNER_WORDS) assert.ok(!result.out.includes(word));
  assert.equal(result.err, '');
});

test('the reply label waits for visible rendered text while the spinner keeps running', async () => {
  let captured = '';
  let labelBeforeText = false;
  let spinnerWhileWaiting = false;
  const input = new InteractiveScriptedInput(['Hello', '/exit']);
  const result = await run({
    input,
    style: createStyle({ isTTY: true }, {}, 'hush'),
    keys: { openai: fakeOpenAIKey() },
    onOut: (text) => {
      captured += text;
    },
    onChat: async (_request, onText) => {
      onText('# Ti');
      await delay(25);
      labelBeforeText = captured.includes('ai ›');
      spinnerWhileWaiting = SPINNER_WORDS.some((word) => captured.includes(word));
      onText('tle\n');
    },
  });
  assert.equal(labelBeforeText, false, 'reply label must not print before visible rendered text');
  assert.equal(spinnerWhileWaiting, true, 'spinner should keep running while markdown buffers a partial line');
  const plainOut = result.out.replace(/\x1b\[[0-9;]*m/g, '');
  assert.ok(plainOut.includes('ai › Title\n'));
});

test('whitespace-only replies are treated as empty and are not added to history', async () => {
  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/status', '/exit'],
    onChat: async (_request, onText) => {
      onText('   \n\t');
    },
  });
  assert.ok(result.err.includes('empty reply'));
  assert.ok(result.out.includes('0 messages (0 turns)'));
  assert.ok(!result.out.includes('ai ›'));
});

test('lines typed during a reply are queued and used for the next prompt', async () => {
  const input = new InteractiveScriptedInput(['Hello']);
  let calls = 0;
  const result = await run({
    input,
    keys: { openai: fakeOpenAIKey() },
    onChat: async (_request, onText) => {
      calls += 1;
      if (calls === 1) {
        onText('first reply');
        input.pushLine('Second');
      } else {
        onText('second reply');
        input.finish();
      }
    },
  });
  assert.equal(result.chats.length, 2);
  assert.ok(result.out.includes('first reply'));
  assert.ok(result.out.includes('second reply'));
  assert.deepEqual(result.chats[1]?.request.messages, [
    { role: 'user', content: 'Hello' },
    { role: 'assistant', content: 'first reply' },
    { role: 'user', content: 'Second' },
  ]);
});

test('/theme plain restyles the input and keeps the spinner running', async () => {
  const input = new InteractiveScriptedInput(['/theme plain', 'Hello', '/exit']);
  let sawSpinner = false;
  const result = await run({
    input,
    style: createStyle({ isTTY: true }, {}, 'hush'),
    keys: { openai: fakeOpenAIKey() },
    onOut: (text) => {
      if (SPINNER_WORDS.some((word) => text.includes(word))) sawSpinner = true;
    },
    onChat: async (_request, onText) => {
      await delay(20);
      onText('Hi\n');
    },
  });
  assert.equal(input.styles.at(-1)?.theme, 'plain');
  assert.equal(sawSpinner, true, 'plain theme should not remove the spinner');
  assert.ok(result.out.includes('Theme set to Plain'));
  assert.ok(result.out.includes('ai › Hi'));
});

test('/models <filter> narrows the list and reports when nothing matches', async () => {
  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    lines: ['/models luna', '/models nothing-here', '/exit'],
    onModels: async () => [{ id: 'gpt-6-luna' }, { id: 'gpt-6-mini' }, { id: 'o3-mini' }],
  });
  const lunaPart = result.out.slice(
    result.out.indexOf('you › /models luna'),
    result.out.indexOf('you › /models nothing-here'),
  );
  assert.ok(lunaPart.includes('gpt-6-luna'));
  assert.ok(!lunaPart.includes('gpt-6-mini'));
  assert.ok(!lunaPart.includes('o3-mini'));
  assert.ok(result.out.includes('No OpenAI models match "nothing-here".'));
});

test('/model strips quotes and rejects spaces or control characters', async () => {
  const result = await run({
    lines: ['/model "gpt-quoted"', '/model bad model', '/model "a b"', '/model', '/exit'],
  });
  assert.equal(result.saved.length, 1);
  assert.equal(result.saved[0]?.models.openai, 'gpt-quoted');
  assert.ok(result.out.includes('Model set to gpt-quoted'));
  assert.equal((result.err.match(/Model IDs cannot contain spaces/g) ?? []).length, 2);
});

test('/cost includes stopped and failed calls, and aborted partial replies are estimated', async () => {
  const input = new ScriptedInput(['Hello', '/cost', '/status', '/exit']);
  const timer = setTimeout(() => input.interrupt(), 15);
  const result = await run({
    input,
    keys: { openai: fakeOpenAIKey() },
    onChat: async (request, onText) => {
      onText('partial answer');
      await new Promise<void>((_resolve, reject) => {
        if (request.signal?.aborted) {
          reject(new RequestAbortedError());
          return;
        }
        request.signal?.addEventListener('abort', () => reject(new RequestAbortedError()), { once: true });
      });
    },
  });
  clearTimeout(timer);
  assert.ok(result.out.includes('Stopped.'));
  assert.match(result.out, /requests\s+1\b/);
  assert.ok(result.out.includes('estimated from text'));
  assert.ok(result.out.includes('Stopped and failed calls are included.'));
  assert.ok(result.out.includes('0 messages (0 turns)'));
});

test('failed call usage counts toward the provider spend cap', async () => {
  const config: Config = { ...createDefaultConfig(), costCaps: { openai: 0.001 } };
  const result = await run({
    config,
    keys: { openai: fakeOpenAIKey() },
    lines: ['First', 'Second', '/exit'],
    onChat: async (request) => {
      request.onUsage?.({ promptTokens: 1_000_000, completionTokens: 0 });
      throw new ProviderError('Provider failed after usage', { kind: 'server' });
    },
  });
  assert.equal(result.chats.length, 1);
  assert.ok(result.err.includes('Provider failed after usage'));
  assert.ok(result.err.includes('would pass your spend cap'));
});

test('spend caps use per-provider spend while /cost keeps the currency overview', async () => {
  const config: Config = { ...createDefaultConfig(), costCaps: { groq: 0.001 } };
  const result = await run({
    config,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey() },
    lines: ['Hello', '/clear', '/provider groq', 'Second', '/cost', '/exit'],
    onChat: async (_request, onText, id) => {
      onText(id === 'openai' ? 'A'.repeat(40000) : 'short');
    },
  });
  assert.equal(result.chats.length, 2);
  assert.ok(!result.err.includes('spend cap'));
  assert.ok(result.out.includes('spend cap 0.001 USD (Groq)'));
  assert.match(result.out, /requests\s+2\b/);
  assert.ok(!result.out.includes('over cap'));
});

test('/cost summary says stopped and failed calls are included', async () => {
  const result = await run({ lines: ['/cost', '/exit'] });
  assert.ok(result.out.includes('Stopped and failed calls are included.'));
});
