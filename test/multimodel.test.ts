import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { runChat } from '../src/commands/chat.js';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import { estimateMessagesTokens, estimateTokens } from '../src/cost/cost.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { ProviderError } from '../src/errors.js';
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
import { plainStyle } from '../src/ui/style.js';
import {
  ScriptedInput,
  fakeGroqKey,
  fakeOpenAIKey,
  fakeOpenRouterKey,
  makeTempDir,
} from './helpers.js';

type KeyMap = Partial<Record<ProviderId, string>>;

function keyStoreFor(keys: KeyMap): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

interface ChatContext {
  id: ProviderId;
  request: ChatRequest;
  onText: TextHandler;
  index: number;
}

type ChatBehavior = (context: ChatContext) => Promise<void> | void;

interface RunOptions {
  config?: Config;
  keys?: KeyMap;
  lines?: string[];
  input?: LineInput;
  chat?: ChatBehavior;
  usage?: { promptTokens?: number; completionTokens?: number } | null;
  cwd?: string;
  onOut?: (text: string) => void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class InteractiveInput implements LineInput {
  readonly interactive = true;
  closed = false;
  private index = 0;

  constructor(private readonly lines: readonly string[]) {}

  next(): Promise<string | null> {
    if (this.closed) return Promise.resolve(null);
    if (this.index >= this.lines.length) return Promise.resolve(null);
    const line = this.lines[this.index] ?? '';
    this.index++;
    return Promise.resolve(line);
  }

  setStyle(): void {}

  onInterrupt(): void {}

  close(): void {
    this.closed = true;
  }
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

async function run(options: RunOptions) {
  const cwd = options.cwd ?? process.cwd();
  const input = options.input ?? new ScriptedInput(options.lines ?? ['/exit']);
  let out = '';
  let err = '';
  const saved: Config[] = [];
  const chats: Array<{ id: ProviderId; model: string; request: ChatRequest }> = [];
  const usage = options.usage === undefined ? { promptTokens: 1200, completionTokens: 345 } : options.usage;

  const entry = (id: ProviderId): Provider => ({
    id,
    async chat(request, onText) {
      const index = chats.length;
      chats.push({ id, model: request.model, request });
      if (usage) request.onUsage?.(usage);
      if (options.chat) await options.chat({ id, request, onText, index });
      else onText(`reply from ${id}:${request.model}`);
    },
    async listModels(_request?: ModelListRequest): Promise<ModelInfo[]> {
      return [];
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
    style: plainStyle,
    cwd,
    checkOllama: async () => ({ running: false }),
  });

  return { input, out, err, saved, chats };
}

async function makeWorkDir(t: TestContext): Promise<string> {
  const base = await makeTempDir(t, 'keyhush-v04-');
  const work = path.join(base, 'work');
  await mkdir(work, { recursive: true });
  return work;
}

function baseConfig(provider: ProviderId, model?: string): Config {
  return withProvider(createDefaultConfig(), provider, model);
}

function lastMessageText(request: ChatRequest): string {
  return request.messages.at(-1)?.content ?? '';
}

function allMessageText(request: ChatRequest): string {
  return request.messages.map((message) => message.content).join('\n');
}

test('/help lists the multi-model commands and /undo works on empty history', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({
    cwd,
    lines: ['/help', '/undo', '/exit'],
  });

  assert.equal(result.chats.length, 0);
  for (const command of ['/compare', '/duo', '/swarm', '/undo']) {
    assert.ok(result.out.includes(command), `/help should mention ${command}`);
  }
  assert.ok(result.out.includes('Nothing to undo.'));
  assert.ok(!result.out.includes('\x1b['));
});

test('/compare runs two providers concurrently, labels replies, shows summary and faster model, remembers the pair, and /undo removes the whole exchange', async (t) => {
  const cwd = await makeWorkDir(t);
  const groqKey = fakeGroqKey();
  const openRouterKey = fakeOpenRouterKey();
  const openAIKey = fakeOpenAIKey();
  const config = baseConfig('groq', 'openai/gpt-oss-120b');
  config.models.openrouter = 'meta-llama/llama-3.3-70b-instruct';
  config.models.openai = 'gpt-6-luna';

  let active = 0;
  let maxActive = 0;
  const result = await run({
    config,
    cwd,
    keys: { groq: groqKey, openrouter: openRouterKey, openai: openAIKey },
    lines: [
      '/compare groq:openai/gpt-oss-120b, openrouter:meta-llama/llama-3.3-70b-instruct :: Which is better?',
      '/cost',
      '/undo',
      'After undo',
      '/exit',
    ],
    chat: async ({ id, onText }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (id === 'groq') {
          await delay(10);
          onText('Groq answer alpha');
        } else if (id === 'openrouter') {
          await delay(60);
          onText('OpenRouter answer beta');
        } else {
          await delay(5);
          onText('Normal reply after undo');
        }
      } finally {
        active -= 1;
      }
    },
  });

  assert.ok(maxActive >= 2, 'both compare requests should be in flight together');
  assert.equal(result.chats.length, 3, 'two compare requests plus the message after undo');

  const comparable = result.chats.slice(0, 2);
  const byId = new Map(comparable.map((entry) => [entry.id, entry]));
  assert.equal(byId.get('groq')?.request.model, 'openai/gpt-oss-120b');
  assert.equal(byId.get('openrouter')?.request.model, 'meta-llama/llama-3.3-70b-instruct');
  for (const entry of comparable) {
    assert.equal(lastMessageText(entry.request), 'Which is better?');
  }

  assert.ok(result.out.includes('groq:openai/gpt-oss-120b'));
  assert.ok(result.out.includes('openrouter:meta-llama/llama-3.3-70b-instruct'));
  assert.ok(result.out.includes('Groq answer alpha'));
  assert.ok(result.out.includes('OpenRouter answer beta'));
  assert.ok(result.out.includes('Compare summary'));
  assert.ok(result.out.includes('Faster:'));
  const fasterLine = result.out.split('\n').find((line) => line.includes('Faster:'));
  assert.ok(fasterLine, 'summary should have a Faster line');
  assert.ok(fasterLine?.includes('groq:openai/gpt-oss-120b'));
  assert.match(result.out, /1,?200/);
  assert.match(result.out, /345/);
  assert.match(result.out, /USD|estimate/i);

  assert.match(result.out, /requests\s+2\b/);
  assert.ok(result.saved.some((next) => next.multi?.compare?.[0] === 'groq:openai/gpt-oss-120b' && next.multi?.compare?.[1] === 'openrouter:meta-llama/llama-3.3-70b-instruct'));

  const undoPart = result.out.slice(result.out.indexOf('/undo'), result.out.indexOf('After undo'));
  assert.ok(undoPart.includes('Undo:'));
  assert.ok(undoPart.includes('2 messages'));
  assert.ok(undoPart.includes('/compare'));

  // After /undo, the next message is sent with no trace of the compare exchange.
  const last = result.chats.at(-1);
  assert.equal(last?.id, 'groq');
  assert.deepEqual(last?.request.messages, [{ role: 'user', content: 'After undo' }]);

  assert.equal(result.err, '');
  assert.ok(!result.out.includes(groqKey));
  assert.ok(!result.out.includes(openRouterKey));
  assert.ok(!result.out.includes(openAIKey));
});

test('/compare a | b stores a pair and plain /compare <question> reuses it', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({
    config: baseConfig('groq', 'openai/gpt-oss-120b'),
    cwd,
    keys: { groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/compare groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct',
      '/compare Which is faster?',
      '/exit',
    ],
    chat: async ({ id, onText }) => {
      onText(`reply from ${id}`);
    },
  });

  assert.equal(result.chats.length, 2);
  assert.deepEqual(result.saved[0]?.multi?.compare, [
    'groq:openai/gpt-oss-120b',
    'openrouter:meta-llama/llama-3.3-70b-instruct',
  ]);
  const ids = result.chats.map((entry) => entry.id).sort();
  assert.deepEqual(ids, ['groq', 'openrouter']);
  for (const entry of result.chats) {
    assert.equal(lastMessageText(entry.request), 'Which is faster?');
  }
  assert.ok(result.out.includes('reply from groq'));
  assert.ok(result.out.includes('reply from openrouter'));
  assert.ok(result.out.includes('Compare summary'));
  assert.equal(result.err, '');
});

test('plain /compare <question> uses the active model plus another ready configured model', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('groq', 'openai/gpt-oss-120b');
  config.models.openrouter = 'meta-llama/llama-3.3-70b-instruct';
  const result = await run({
    config,
    cwd,
    keys: { groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: ['/compare Explain this simply', '/exit'],
  });

  assert.equal(result.chats.length, 2);
  const ids = result.chats.map((entry) => entry.id).sort();
  assert.deepEqual(ids, ['groq', 'openrouter']);
  for (const entry of result.chats) {
    assert.equal(lastMessageText(entry.request), 'Explain this simply');
  }
  assert.ok(result.out.includes('Compare summary'));
  assert.equal(result.err, '');
});

test('/compare stops with a clear error before any request when a target provider has no key', async (t) => {
  const cwd = await makeWorkDir(t);
  const raw = fakeOpenAIKey();
  const result = await run({
    config: baseConfig('openai', 'gpt-6-luna'),
    cwd,
    keys: { openai: raw },
    lines: ['/compare groq:openai/gpt-oss-120b, openai:gpt-6-luna :: Review this', '/exit'],
  });

  assert.equal(result.chats.length, 0);
  assert.equal(result.saved.length, 0, 'an unready explicit pair should not be saved');
  const combined = `${result.out}\n${result.err}`;
  assert.ok(combined.includes('error:'));
  assert.match(combined, /Groq|groq/);
  assert.match(combined, /key|init/i);
  assert.ok(!result.out.includes('Compare summary'));
  assert.ok(!result.err.includes(raw));
  assert.ok(!result.out.includes(raw));
});

test('/compare streams replies live in labelled sections and shows the fast reply before the slow model finishes', async (t) => {
  const cwd = await makeWorkDir(t);
  let releaseSlow: () => void = () => {};
  const slowGate = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  let captured = '';
  let sawFastBeforeSlow = false;
  const pending = run({
    config: baseConfig('groq', 'openai/gpt-oss-120b'),
    cwd,
    keys: { groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/compare groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct Explain streaming',
      '/exit',
    ],
    onOut: (text) => {
      captured += text;
      if (captured.includes('FAST STREAMED') && !captured.includes('SLOW STREAMED')) sawFastBeforeSlow = true;
    },
    chat: async ({ id, onText }) => {
      if (id === 'groq') {
        onText('FAST ');
        await delay(5);
        onText('STREAMED');
      } else if (id === 'openrouter') {
        onText('Slow partial');
        await slowGate;
        onText(' SLOW STREAMED');
      } else {
        onText('other reply');
      }
    },
  });
  try {
    const deadline = Date.now() + 2000;
    while (!captured.includes('FAST STREAMED') && Date.now() < deadline) await delay(5);
    assert.ok(captured.includes('FAST STREAMED'), 'fast reply should stream before the slow model finishes');
    assert.ok(sawFastBeforeSlow, 'fast reply should appear while the slow reply is still waiting');
    assert.ok(!captured.includes('SLOW STREAMED'), 'slow reply should not appear before its gate opens');
    assert.ok(captured.includes('── groq:openai/gpt-oss-120b ──'));
  } finally {
    releaseSlow();
  }
  const result = await pending;
  assert.ok(result.out.includes('Slow partial'));
  assert.ok(result.out.includes('SLOW STREAMED'));
  assert.ok(result.out.includes('── openrouter:meta-llama/llama-3.3-70b-instruct ──'));
  assert.ok(result.out.indexOf('FAST STREAMED') < result.out.indexOf('SLOW STREAMED'));
  assert.equal(result.out.split('FAST STREAMED').length - 1, 1, 'the fast reply should be printed once');
  assert.ok(result.out.includes('Compare summary'));
  assert.ok(result.out.includes('Faster:'));
  assert.equal(result.err, '');
});

test('/compare keeps the working reply when one model fails at runtime and names the failed model in the summary', async (t) => {
  const cwd = await makeWorkDir(t);
  const groqKey = fakeGroqKey();
  const result = await run({
    config: baseConfig('groq', 'openai/gpt-oss-120b'),
    cwd,
    keys: { groq: groqKey, openrouter: fakeOpenRouterKey() },
    lines: [
      '/compare groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct Explain this',
      '/undo',
      '/status',
      '/exit',
    ],
    chat: async ({ id, onText }) => {
      if (id === 'groq') {
        throw new ProviderError(`Groq failed with key ${groqKey}`, { kind: 'auth', hint: 'Check the key.' });
      }
      onText('OpenRouter saved the day');
    },
  });

  const combined = `${result.out}\n${result.err}`;
  assert.ok(result.out.includes('OpenRouter saved the day'));
  assert.equal(combined.includes(groqKey), false, 'the failed key must be redacted');
  assert.match(combined, /failed/i);
  assert.ok(result.out.includes('Compare summary'));
  assert.ok(result.out.includes('Faster: openrouter:meta-llama/llama-3.3-70b-instruct'));
  assert.ok(result.out.includes('Undo:'));
  assert.ok(afterStatus(result.out).includes('0 messages (0 turns)'));
});

test('loose model lists plus task text work for /compare and /duo without saving task words in model IDs', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({
    config: baseConfig('groq', 'openai/gpt-oss-120b'),
    cwd,
    keys: { groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/compare groq:openai/gpt-oss-120b, openrouter:meta-llama/llama-3.3-70b-instruct Which is better, really?',
      '/duo groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct Review this function',
      '/exit',
    ],
    chat: async ({ id, request, onText }) => {
      const last = lastMessageText(request);
      if (last.includes('Draft answer')) onText('Verdict: PASS. Fixes: none.');
      else onText(`${id} reply for ${request.model}`);
    },
  });

  assert.equal(result.chats.length, 4);
  assert.equal(lastMessageText(result.chats[0]!.request), 'Which is better, really?');
  assert.equal(lastMessageText(result.chats[1]!.request), 'Which is better, really?');
  assert.equal(lastMessageText(result.chats[2]!.request), 'Review this function');
  const checkerRequest = lastMessageText(result.chats[3]!.request);
  assert.ok(checkerRequest.includes('Review this function'));
  assert.ok(checkerRequest.includes('Draft answer'));
  assert.ok(checkerRequest.includes('groq reply for openai/gpt-oss-120b'));

  const compareSave = result.saved.find((next) => next.multi?.compare?.length === 2);
  assert.deepEqual(compareSave?.multi?.compare, [
    'groq:openai/gpt-oss-120b',
    'openrouter:meta-llama/llama-3.3-70b-instruct',
  ]);
  const duoSave = result.saved.find((next) => next.multi?.duo?.length === 2);
  assert.deepEqual(duoSave?.multi?.duo, [
    'groq:openai/gpt-oss-120b',
    'openrouter:meta-llama/llama-3.3-70b-instruct',
  ]);
  assert.equal(result.err, '');
});

test('/duo writer | checker saves the pair, runs writer then checker, shows both stages, records both requests, and /undo removes the whole exchange', async (t) => {
  const cwd = await makeWorkDir(t);
  const groqKey = fakeGroqKey();
  const openRouterKey = fakeOpenRouterKey();
  const result = await run({
    config: baseConfig('groq', 'openai/gpt-oss-120b'),
    cwd,
    keys: { groq: groqKey, openrouter: openRouterKey },
    lines: [
      '/duo groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct',
      '/duo',
      '/duo Write a haiku about tea',
      '/cost',
      '/undo',
      'Next message',
      '/exit',
    ],
    chat: async ({ id, onText }) => {
      if (id === 'groq') onText('Draft: a tiny haiku about tea');
      else if (id === 'openrouter') onText('Verdict: PASS. No fixes needed.');
      else onText('normal reply');
    },
  });

  const writer = result.chats[0];
  const checker = result.chats[1];
  assert.ok(writer && checker);
  assert.equal(writer.id, 'groq');
  assert.equal(writer.request.model, 'openai/gpt-oss-120b');
  assert.equal(checker.id, 'openrouter');
  assert.equal(checker.request.model, 'meta-llama/llama-3.3-70b-instruct');
  assert.equal(lastMessageText(writer.request), 'Write a haiku about tea');
  const checkerPrompt = lastMessageText(checker.request);
  assert.ok(checkerPrompt.includes('Write a haiku about tea'));
  assert.ok(checkerPrompt.includes('Draft: a tiny haiku about tea'));
  assert.match(checkerPrompt, /verdict|fix|check/i);

  assert.ok(result.out.includes('Stage 1'));
  assert.ok(result.out.includes('writer'));
  assert.ok(result.out.includes('groq:openai/gpt-oss-120b'));
  assert.ok(result.out.includes('Stage 2'));
  assert.ok(result.out.includes('checker'));
  assert.ok(result.out.includes('openrouter:meta-llama/llama-3.3-70b-instruct'));
  assert.ok(result.out.includes('Draft: a tiny haiku about tea'));
  assert.ok(result.out.includes('Verdict: PASS. No fixes needed.'));
  assert.deepEqual(result.saved[0]?.multi?.duo, [
    'groq:openai/gpt-oss-120b',
    'openrouter:meta-llama/llama-3.3-70b-instruct',
  ]);
  assert.match(result.out, /requests\s+2\b/);

  const undoPart = result.out.slice(result.out.indexOf('/undo'), result.out.indexOf('Next message'));
  assert.ok(undoPart.includes('Undo:'));
  assert.ok(undoPart.includes('2 messages'));
  assert.ok(undoPart.includes('/duo'));

  const last = result.chats.at(-1);
  assert.equal(last?.id, 'groq');
  assert.deepEqual(last?.request.messages, [{ role: 'user', content: 'Next message' }]);
  assert.equal(result.err, '');
  assert.ok(!result.out.includes(groqKey));
  assert.ok(!result.out.includes(openRouterKey));
  assert.ok(!result.err.includes(groqKey));
  assert.ok(!result.err.includes(openRouterKey));
});

test('/duo with an explicit writer | checker :: task remembers the pair and uses default writer/checker when none is stored', async (t) => {
  const cwd = await makeWorkDir(t);
  const explicit = await run({
    config: baseConfig('openai', 'gpt-6-luna'),
    cwd,
    keys: { groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: ['/duo groq:openai/gpt-6-luna | openrouter:meta-llama/llama-3.3-70b-instruct :: Check this code', '/exit'],
    chat: async ({ id, request, onText }) => {
      if (id === 'groq') onText('Draft code review answer');
      else onText(`${id}:${request.model}:checked`);
    },
  });

  assert.equal(explicit.chats.length, 2);
  assert.deepEqual(explicit.saved[0]?.multi?.duo, [
    'groq:openai/gpt-6-luna',
    'openrouter:meta-llama/llama-3.3-70b-instruct',
  ]);
  assert.match(explicit.out, /Stage 1[\s\S]*Stage 2/);
  assert.equal(explicit.err, '');

  const config = baseConfig('groq', 'openai/gpt-oss-120b');
  config.models.openrouter = 'meta-llama/llama-3.3-70b-instruct';
  const defaults = await run({
    config,
    cwd,
    keys: { groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: ['/duo Default duo task', '/exit'],
    chat: async ({ id, onText }) => onText(`${id} stage`),
  });

  assert.equal(defaults.chats.length, 2);
  assert.deepEqual(defaults.chats.map((entry) => entry.id), ['groq', 'openrouter']);
  assert.ok(defaults.out.includes('Stage 1'));
  assert.ok(defaults.out.includes('Stage 2'));
  assert.equal(defaults.err, '');
});

test('/swarm shows a token/cost estimate for every model before running and refuses to send when the answer is not yes', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.groq = 'openai/gpt-oss-120b';
  config.models.openrouter = 'openrouter/free';

  const result = await run({
    config,
    cwd,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/swarm groq:openai/gpt-oss-120b, openrouter:openrouter/free, openai:gpt-6-luna :: What is life?',
      'n',
      '/exit',
    ],
  });

  assert.equal(result.chats.length, 0, 'cancelled swarm must not call any provider');
  assert.equal(result.saved.length, 0, 'cancelled swarm should not change saved model choices');
  assert.ok(result.out.includes('Swarm estimate (before any request)'));
  assert.ok(result.out.includes('Run? [y/N]'));
  assert.ok(result.out.includes('Swarm cancelled. Nothing was sent.'));

  for (const label of [
    'groq:openai/gpt-oss-120b',
    'openrouter:openrouter/free',
    'openai:gpt-6-luna',
  ]) {
    assert.ok(result.out.includes(label), `estimate should list ${label}`);
  }
  assert.ok((result.out.match(/worker/gi) ?? []).length >= 3);
  assert.ok((result.out.match(/merger/gi) ?? []).length >= 1);
  const estimatePart = result.out.slice(
    result.out.indexOf('Swarm estimate (before any request)'),
    result.out.indexOf('Run? [y/N]'),
  );
  assert.match(estimatePart, /worker/i);
  assert.match(estimatePart, /merger/i);
  assert.match(estimatePart, /token|\bin\b|\bout\b/i);
  assert.match(estimatePart, /\d/);
  assert.match(estimatePart, /USD|estimate|unknown|free/i);
  assert.equal(result.err, '');
});

test('/swarm runs workers in parallel on yes, continues when one model fails, names the failure, redacts keys, merges the successful replies, and /undo removes the whole exchange', async (t) => {
  const cwd = await makeWorkDir(t);
  const groqKey = fakeGroqKey();
  const openRouterKey = fakeOpenRouterKey();
  const openAIKey = fakeOpenAIKey();
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.groq = 'openai/gpt-oss-120b';
  config.models.openrouter = 'openrouter/free';

  let active = 0;
  let maxActive = 0;
  let mergedSeen = false;
  const result = await run({
    config,
    cwd,
    keys: { openai: openAIKey, groq: groqKey, openrouter: openRouterKey },
    lines: [
      '/swarm groq:openai/gpt-oss-120b, openrouter:openrouter/free, openai:gpt-6-luna :: Write a tagline',
      'y',
      '/undo',
      'After swarm',
      '/exit',
    ],
    chat: async ({ id, request, onText }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        const joined = allMessageText(request);
        if (id === 'openrouter') {
          await delay(10);
          throw new ProviderError(`OpenRouter failed with key ${openRouterKey}`, {
            kind: 'server',
            hint: `Replace the key ${openRouterKey} and try again.`,
          });
        }
        if (joined.includes('GROQ IDEA') || joined.includes('OPENAI IDEA')) {
          await delay(10);
          mergedSeen = true;
          onText('MERGED FINAL TAGLINE');
          return;
        }
        if (id === 'groq') {
          await delay(20);
          onText('GROQ IDEA');
          return;
        }
        await delay(20);
        onText('OPENAI IDEA');
      } finally {
        active -= 1;
      }
    },
  });

  assert.ok(maxActive >= 2, 'swarm workers should run in parallel');
  assert.equal(mergedSeen, true, 'merger should run after successful workers');
  const swarmCalls = result.chats.slice(0, 4);
  assert.equal(swarmCalls.length, 4, 'three workers plus one merger');
  assert.deepEqual(
    swarmCalls.slice(0, 3).map((entry) => entry.model).sort(),
    ['gpt-6-luna', 'openai/gpt-oss-120b', 'openrouter/free'].sort(),
  );
  assert.equal(swarmCalls[3]?.id, 'openai');
  assert.equal(swarmCalls[3]?.model, 'gpt-6-luna');
  const mergerRequest = allMessageText(swarmCalls[3]!.request);
  assert.ok(mergerRequest.includes('Write a tagline'));
  assert.ok(mergerRequest.includes('GROQ IDEA'));
  assert.ok(mergerRequest.includes('OPENAI IDEA'));
  assert.ok(!mergerRequest.includes('OpenRouter failed'));

  const estimateIndex = result.out.indexOf('Swarm estimate (before any request)');
  const runPromptIndex = result.out.indexOf('Run? [y/N]');
  assert.ok(estimateIndex >= 0);
  assert.ok(runPromptIndex > estimateIndex);
  assert.ok(result.out.includes('Swarm replies'));
  assert.ok(result.out.includes('GROQ IDEA'));
  assert.ok(result.out.includes('OPENAI IDEA'));
  const combined = `${result.out}\n${result.err}`;
  assert.match(combined, /failed/i);
  assert.ok(combined.includes('openrouter:openrouter/free'));
  assert.ok(result.out.includes('Merged answer'));
  assert.ok(result.out.includes('MERGED FINAL TAGLINE'));
  assert.match(combined, /OpenRouter failed/i);
  assert.ok(!result.err.includes(openRouterKey));
  assert.ok(!result.out.includes(openRouterKey));
  assert.ok(!result.err.includes(groqKey));
  assert.ok(!result.out.includes(groqKey));

  const undoPart = result.out.slice(result.out.indexOf('/undo'), result.out.indexOf('After swarm'));
  assert.ok(undoPart.includes('Undo:'));
  assert.ok(undoPart.includes('2 messages'));
  assert.ok(undoPart.includes('/swarm'));
  const last = result.chats.at(-1);
  assert.deepEqual(last?.request.messages, [{ role: 'user', content: 'After swarm' }]);
});

test('/swarm with no remembered models uses a sensible default set of three ready configured models, records all four requests in /cost, and supports undo', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.groq = 'openai/gpt-oss-120b';
  config.models.openrouter = 'openrouter/free';

  const result = await run({
    config,
    cwd,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: ['/swarm Default swarm task', 'y', '/cost', '/undo', '/exit'],
    chat: async ({ id, request, onText }) => {
      const joined = allMessageText(request);
      if (id === 'ollama' || /\bworker (openai|groq|openrouter)\b/.test(joined)) {
        onText('MERGED DEFAULT ANSWER');
      } else {
        onText(`worker ${id}`);
      }
    },
  });

  assert.equal(result.chats.length, 4, 'default swarm should use 3 ready models plus one merger');
  const workerModels = result.chats.slice(0, 3).map((entry) => `${entry.id}:${entry.model}`).sort();
  assert.deepEqual(workerModels, [
    'groq:openai/gpt-oss-120b',
    'openai:gpt-6-luna',
    'openrouter:openrouter/free',
  ]);
  assert.equal(result.chats[3]?.id, 'openai');
  assert.equal(result.chats[3]?.model, 'gpt-6-luna');
  assert.ok(result.out.includes('Swarm estimate (before any request)'));
  assert.ok(result.out.includes('Run? [y/N]'));
  assert.ok(result.out.includes('MERGED DEFAULT ANSWER'));
  assert.match(result.out, /requests\s+4\b/);
  const undoPart = result.out.slice(result.out.indexOf('/undo'));
  assert.ok(undoPart.includes('/swarm'));
  assert.ok(undoPart.includes('2 messages'));
  assert.equal(result.err, '');
});

test('/swarm models | models | models stores the worker list and optional merger, and plain /swarm <task> reuses them', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.groq = 'openai/gpt-6-luna';
  config.models.openrouter = 'openrouter/free';

  const result = await run({
    config,
    cwd,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/swarm groq:openai/gpt-6-luna | openrouter:openrouter/free | openai:gpt-6-luna -> ollama:gemma4',
      '/swarm Remembered swarm task',
      'y',
      '/exit',
    ],
    chat: async ({ id, request, onText }) => {
      const joined = allMessageText(request);
      if (id === 'ollama' || /\bworker (openai|groq|openrouter)\b/.test(joined)) {
        onText('OLLAMA MERGED');
      } else {
        onText(`worker ${id}`);
      }
    },
  });

  const savedSwarm = result.saved.find((next) => next.multi?.swarm?.length === 3);
  assert.ok(savedSwarm, 'swarm model list should be saved');
  assert.deepEqual(savedSwarm?.multi?.swarm, [
    'groq:openai/gpt-6-luna',
    'openrouter:openrouter/free',
    'openai:gpt-6-luna',
  ]);
  assert.equal(savedSwarm?.multi?.swarmMerger, 'ollama:gemma4');

  assert.equal(result.chats.length, 4);
  const ids = result.chats.map((entry) => entry.id);
  assert.equal(ids.filter((id) => id === 'ollama').length, 1);
  assert.equal(result.chats.at(-1)?.id, 'ollama');
  assert.ok(result.out.includes('OLLAMA MERGED'));
  assert.ok(result.out.includes('Merged answer'));
  assert.equal(result.err, '');
});

test('/swarm loose qualified list plus trailing task runs cleanly and saves only model IDs', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.groq = 'openai/gpt-oss-120b';
  config.models.openrouter = 'openrouter/free';
  const result = await run({
    config,
    cwd,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/swarm groq:openai/gpt-oss-120b, openrouter:openrouter/free, openai:gpt-6-luna Write a slogan',
      'y',
      '/exit',
    ],
    chat: async ({ id, request, onText }) => {
      if (allMessageText(request).includes('merging several model replies')) onText('TRAILING MERGED');
      else onText(`${id} trailing reply`);
    },
  });

  assert.equal(result.chats.length, 4);
  for (const worker of result.chats.slice(0, 3)) {
    assert.equal(lastMessageText(worker.request), 'Write a slogan');
  }
  assert.ok(result.out.includes('TRAILING MERGED'));
  assert.ok(result.out.includes('Merged answer'));
  const savedSwarm = result.saved.find((next) => next.multi?.swarm?.length === 3);
  assert.deepEqual(savedSwarm?.multi?.swarm, [
    'groq:openai/gpt-oss-120b',
    'openrouter:openrouter/free',
    'openai:gpt-6-luna',
  ]);
  assert.equal(result.err, '');
});

test('/swarm with a remembered merger that is not set up stops clearly instead of silently using another model', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.openrouter = 'openrouter/free';
  config.models.ollama = 'gemma4';
  config.multi = {
    swarm: ['openai:gpt-6-luna', 'openrouter:openrouter/free', 'ollama:gemma4'],
    swarmMerger: 'groq:openai/gpt-oss-120b',
  };
  const result = await run({
    config,
    cwd,
    keys: { openai: fakeOpenAIKey(), openrouter: fakeOpenRouterKey() },
    lines: ['/swarm A task', '/exit'],
  });

  assert.equal(result.chats.length, 0);
  const combined = `${result.out}\n${result.err}`;
  assert.match(combined, /remembered swarm merger/i);
  assert.match(combined, /groq/i);
  assert.match(combined, /key|init/i);
  assert.ok(!result.out.includes('Swarm estimate (before any request)'));
});

test('explicit /duo and /swarm choices are not saved when setup checks fail', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({
    config: baseConfig('openai', 'gpt-6-luna'),
    cwd,
    keys: { openai: fakeOpenAIKey() },
    lines: [
      '/duo groq:openai/gpt-oss-120b | openai:gpt-6-luna :: Review this',
      '/swarm groq:openai/gpt-oss-120b, openai:gpt-6-luna, openrouter:openrouter/free :: Task',
      '/exit',
    ],
  });

  assert.equal(result.chats.length, 0);
  assert.equal(result.saved.length, 0);
  const combined = `${result.out}\n${result.err}`;
  assert.match(combined, /Cannot use groq:openai\/gpt-oss-120b/);
  assert.match(combined, /No API key found for Groq/);
});

test('/swarm with fewer than three ready models gives a clear error and sends nothing', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({
    config: baseConfig('openai', 'gpt-6-luna'),
    cwd,
    keys: { openai: fakeOpenAIKey() },
    lines: ['/swarm Default task', '/exit'],
  });

  assert.equal(result.chats.length, 0);
  const combined = `${result.out}\n${result.err}`;
  assert.ok(combined.includes('error:'));
  assert.match(combined, /swarm/i);
  assert.match(combined, /3|three|models/i);
  assert.ok(!result.out.includes('Swarm estimate (before any request)'));
});

test('/compare respects a spend cap before sending multi-model requests', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.groq = 'openai/gpt-6-luna';
  config.costCaps = { openai: 0.000001, groq: 0.000001 };
  const result = await run({
    config,
    cwd,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey() },
    lines: ['/compare openai:gpt-6-luna, groq:openai/gpt-6-luna :: Explain this', '/exit'],
  });

  assert.equal(result.chats.length, 0);
  assert.equal(result.saved.length, 0, 'a stopped cap check should not save an explicit pair');
  const combined = `${result.out}\n${result.err}`;
  assert.ok(combined.includes('error:'));
  assert.match(combined, /spend cap/i);
  assert.match(combined, /cap|USD/i);
  assert.ok(!result.out.includes('Compare summary'));
});

test('/undo removes only the last exchange, works more than once, and keeps earlier context intact', async (t) => {
  const cwd = await makeWorkDir(t);
  let replyCount = 0;
  const result = await run({
    config: baseConfig('openai', 'gpt-6-luna'),
    cwd,
    keys: { openai: fakeOpenAIKey() },
    lines: ['First', 'Second', '/undo', 'Third', '/status', '/undo', '/undo', '/undo', '/exit'],
    chat: async ({ onText }) => {
      replyCount += 1;
      onText(`reply ${replyCount}`);
    },
  });

  assert.equal(result.chats.length, 3);
  assert.deepEqual(result.chats[0]?.request.messages, [{ role: 'user', content: 'First' }]);
  assert.deepEqual(result.chats[1]?.request.messages, [
    { role: 'user', content: 'First' },
    { role: 'assistant', content: 'reply 1' },
    { role: 'user', content: 'Second' },
  ]);
  assert.deepEqual(result.chats[2]?.request.messages, [
    { role: 'user', content: 'First' },
    { role: 'assistant', content: 'reply 1' },
    { role: 'user', content: 'Third' },
  ]);
  assert.ok(!allMessageText(result.chats[2]!.request).includes('Second'));
  assert.ok(result.out.includes('4 messages (2 turns)'));
  assert.ok(result.out.includes('Undo:'));
  assert.ok(result.out.includes('2 messages'));
  assert.ok(result.out.includes('Nothing to undo.'));
  assert.equal(result.err, '');
});

test('/clear resets the undo history so /undo says there is nothing to undo', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({
    config: baseConfig('openai', 'gpt-6-luna'),
    cwd,
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/clear', '/undo', '/exit'],
    chat: async ({ onText }) => onText('Hi'),
  });

  assert.equal(result.chats.length, 1);
  const afterClear = result.out.slice(result.out.indexOf('Conversation cleared.'));
  assert.ok(afterClear.includes('Nothing to undo.'));
  assert.equal(result.err, '');
});

test('/duo writer error is redacted and does not leave a partial exchange in history', async (t) => {
  const cwd = await makeWorkDir(t);
  const groqKey = fakeGroqKey();
  const result = await run({
    config: baseConfig('groq', 'openai/gpt-6-luna'),
    cwd,
    keys: { groq: groqKey, openrouter: fakeOpenRouterKey() },
    lines: [
      '/duo groq:openai/gpt-6-luna | openrouter:meta-llama/llama-3.3-70b-instruct :: Task',
      '/status',
      '/exit',
    ],
    chat: async () => {
      throw new ProviderError(`Writer failed with key ${groqKey}`, {
        kind: 'auth',
        hint: `Use another key, not ${groqKey}.`,
      });
    },
  });

  assert.equal(result.chats.length, 1, 'checker must not run after a failed writer');
  assert(afterStatus(result.out).includes('0 messages (0 turns)'), 'failed duo should not add history');
  const combined = `${result.out}\n${result.err}`;
  assert.ok(combined.includes('error:'));
  assert.match(combined, /Writer failed/);
  assert.ok(!result.err.includes(groqKey));
  assert.ok(!result.out.includes(groqKey));
});

test('/compare waits for visible rendered text before printing a model header', async (t) => {
  const cwd = await makeWorkDir(t);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let captured = '';
  const pending = run({
    config: baseConfig('groq', 'openai/gpt-oss-120b'),
    cwd,
    keys: { groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/compare groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct Explain this',
      '/exit',
    ],
    onOut: (text) => {
      captured += text;
    },
    chat: async ({ id, onText }) => {
      if (id === 'groq') {
        onText('FAST ');
        await gate;
        onText('TEXT');
      } else {
        onText('Slow reply\n');
      }
    },
  });
  try {
    await delay(20);
    assert.ok(!captured.includes('── groq:openai/gpt-6-luna ──') && !captured.includes('── groq:openai/gpt-oss-120b ──'));
    assert.ok(!captured.includes('FAST'), 'partial line before a newline must not be printed yet');
  } finally {
    release();
  }
  const result = await pending;
  assert.ok(result.out.includes('── groq:openai/gpt-oss-120b ──'));
  assert.ok(result.out.includes('FAST TEXT'));
  assert.ok(result.out.includes('Slow reply'));
});

test('/duo does not save the pair or say nothing was sent when the checker cap stops the run', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.costCaps = { groq: 0.000001 };
  const input = new InteractiveInput([
    '/duo openai:gpt-6-luna | groq:openai/gpt-oss-120b :: Review this',
    'n',
    '/cost',
    '/exit',
  ]);
  const result = await run({
    config,
    cwd,
    input,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey() },
    chat: async ({ request, onText }) => {
      onText(lastMessageText(request).includes('Draft answer') ? 'checker' : 'writer draft');
    },
  });
  assert.equal(result.chats.length, 1, 'only the writer should have run');
  assert.ok(!result.saved.some((next) => next.multi?.duo?.length === 2), 'the pair must not be saved yet');
  assert.ok(result.out.includes('Continue anyway? [y/N]'));
  assert.ok(result.out.includes('The writer reply was already sent and counted.'));
  assert.ok(!result.out.includes('Nothing was sent'));
  assert.match(result.out, /requests\s+1\b/);
});

test('pending images are refused by compare, duo and swarm until /image off', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'photo.png'), PNG_BYTES);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.groq = 'openai/gpt-oss-120b';
  config.models.openrouter = 'openrouter/free';
  const result = await run({
    config,
    cwd,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/image photo.png',
      '/image',
      '/compare what is this?',
      '/duo review this',
      '/swarm do this',
      '/status',
      '/image off',
      '/image',
      '/exit',
    ],
  });
  assert.equal(result.chats.length, 0);
  for (const command of ['compare', 'duo', 'swarm']) {
    assert.ok(result.err.includes(`/image off before using /${command}.`));
  }
  assert.ok(result.out.includes('Attached: photo.png'));
  assert.ok(result.out.includes('Attached image removed.'));
  const tail = result.out.slice(result.out.lastIndexOf('/image off'));
  assert.ok(tail.includes('No image attached.'));
});

test('/compare records failed-model usage in /cost', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({
    config: baseConfig('groq', 'openai/gpt-oss-120b'),
    cwd,
    keys: { groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    lines: [
      '/compare groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct Explain this',
      '/cost',
      '/exit',
    ],
    chat: async ({ id, onText }) => {
      if (id === 'groq') throw new ProviderError('Groq failed', { kind: 'server' });
      onText('OpenRouter answer\n');
    },
  });
  assert.match(result.out, /requests\s+2\b/);
  assert.ok(result.out.includes('Stopped and failed calls are included.'));
});

test('/swarm recomputes the merger estimate from the real worker replies', async (t) => {
  const cwd = await makeWorkDir(t);
  const config = baseConfig('openai', 'gpt-6-luna');
  config.models.groq = 'openai/gpt-oss-120b';
  config.models.openrouter = 'openrouter/free';
  const result = await run({
    config,
    cwd,
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey(), openrouter: fakeOpenRouterKey() },
    usage: null,
    lines: [
      '/swarm groq:openai/gpt-oss-120b, openrouter:openrouter/free, openai:gpt-6-luna :: Write a tagline',
      'y',
      '/cost',
      '/exit',
    ],
    chat: async ({ id, request, onText }) => {
      if (allMessageText(request).includes('merging several model replies')) {
        onText('MERGED');
      } else if (id === 'groq') {
        onText('G'.repeat(12000));
      } else if (id === 'openrouter') {
        onText('O'.repeat(8000));
      } else {
        onText('A'.repeat(4000));
      }
    },
  });
  assert.equal(result.chats.length, 4);
  const replyFor = (entry: (typeof result.chats)[number]): string => {
    if (allMessageText(entry.request).includes('merging several model replies')) return 'MERGED';
    if (entry.id === 'groq') return 'G'.repeat(12000);
    if (entry.id === 'openrouter') return 'O'.repeat(8000);
    return 'A'.repeat(4000);
  };
  let promptTotal = 0;
  let completionTotal = 0;
  for (const entry of result.chats) {
    promptTotal += estimateMessagesTokens(entry.request.messages);
    completionTotal += estimateTokens(replyFor(entry));
  }
  assert.ok(
    result.out.includes(`tokens    ${promptTotal + completionTotal} total (${promptTotal} in, ${completionTotal} out)`),
    'merger token estimate should use the real merger messages',
  );
});

function afterStatus(out: string): string {
  const index = out.lastIndexOf('Status\n');
  return index >= 0 ? out.slice(index) : out;
}
