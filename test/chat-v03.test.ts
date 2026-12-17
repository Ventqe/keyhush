import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { runChat } from '../src/commands/chat.js';
import { createDefaultConfig, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import { MAX_IMAGE_BYTES } from '../src/image.js';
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
import { plainStyle, type Style } from '../src/ui/style.js';
import { ScriptedInput, fakeGroqKey, fakeOpenAIKey, makeTempDir } from './helpers.js';

type KeyMap = Partial<Record<ProviderId, string>>;

function keyStoreFor(keys: KeyMap): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

class InteractiveInput implements LineInput {
  readonly interactive = true;
  closed = false;
  private index = 0;

  constructor(private readonly lines: readonly string[]) {}

  readonly styles: Style[] = [];

  next(): Promise<string | null> {
    if (this.closed) return Promise.resolve(null);
    if (this.index >= this.lines.length) return Promise.resolve(null);
    const line = this.lines[this.index] ?? '';
    this.index++;
    return Promise.resolve(line);
  }

  setStyle(style: Style): void {
    this.styles.push(style);
  }

  onInterrupt(): void {}

  close(): void {
    this.closed = true;
  }
}

interface RunOptions {
  config?: Config;
  keys?: KeyMap;
  lines?: string[];
  input?: LineInput;
  cwd?: string;
  providerUsage?: { promptTokens?: number; completionTokens?: number };
  onChat?: (request: ChatRequest, onText: TextHandler, id: ProviderId) => Promise<void> | void;
  onModels?: (request: ModelListRequest | undefined, id: ProviderId) => Promise<ModelInfo[]> | ModelInfo[];
  checkOllama?: () => Promise<{ running: boolean; version?: string }>;
}

async function run(options: RunOptions) {
  const input = options.input ?? new ScriptedInput(options.lines ?? ['/exit']);
  let out = '';
  let err = '';
  const saved: Config[] = [];
  const chats: Array<{ id: ProviderId; request: ChatRequest }> = [];

  const entry = (id: ProviderId): Provider => ({
    id,
    async chat(request, onText) {
      chats.push({ id, request });
      if (options.providerUsage) request.onUsage?.(options.providerUsage);
      if (options.onChat) await options.onChat(request, onText, id);
      else onText(`reply from ${id}`);
    },
    async listModels(request) {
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
    },
    err: (text) => {
      err += text;
    },
    style: plainStyle,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    checkOllama: options.checkOllama ?? (async () => ({ running: false })),
  });

  return { input, out, err, saved, chats };
}

async function makeWorkDir(t: TestContext): Promise<string> {
  const base = await makeTempDir(t, 'keyhush-v03-');
  const work = path.join(base, 'work');
  await mkdir(work, { recursive: true });
  return work;
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test('/memory reports none, /memory init creates a starter, and /status shows it', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    cwd,
    lines: ['/memory', '/memory init', '/memory init', '/memory', '/status', 'Hello', '/status', '/exit'],
    onChat: async (_request, onText) => {
      onText('ok');
    },
  });

  assert.ok(result.out.includes('No KEYHUSH.md found in this folder or its parents.'));
  assert.ok(result.out.includes('/memory init'));
  assert.ok(result.out.includes('Created KEYHUSH.md'));
  assert.ok(result.out.includes('KEYHUSH.md already exists'));
  assert.ok(result.out.includes('Memory: KEYHUSH.md'));
  assert.ok(result.out.includes('memory    KEYHUSH.md'));

  const starter = await readFile(path.join(cwd, 'KEYHUSH.md'), 'utf8');
  assert.ok(starter.trim().length > 0);
  assert.ok(!starter.includes(fakeOpenAIKey()));

  assert.equal(result.chats.length, 1);
  const messages = result.chats[0]?.request.messages ?? [];
  assert.ok(messages.length >= 2, 'memory message plus the user message');
  assert.ok(messages.some((message) => message.content.includes('KEYHUSH.md')));
  assert.deepEqual(messages[messages.length - 1], { role: 'user', content: 'Hello' });

  const statusAfter = result.out.slice(result.out.lastIndexOf('Status'));
  assert.ok(statusAfter.includes('2 messages (1 turn)'));
  assert.equal(result.err, '');
});

test('memory in a parent directory is loaded and matched text is injected into requests', async (t) => {
  const base = await makeTempDir(t, 'keyhush-v03-');
  await writeFile(path.join(base, 'KEYHUSH.md'), '# Project rules\n\nParent rule: use tabs.\n', 'utf8');
  const cwd = path.join(base, 'a', 'b');
  await mkdir(cwd, { recursive: true });

  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    cwd,
    lines: ['/memory', '/status', 'Hello', '/exit'],
  });

  assert.ok(result.out.includes('Memory:'));
  assert.ok(result.out.includes('KEYHUSH.md'));
  assert.ok(result.out.includes('memory    '));
  assert.equal(result.chats.length, 1);
  const messages = result.chats[0]?.request.messages ?? [];
  assert.ok(messages.some((message) => message.content.includes('Parent rule: use tabs.')));
  assert.deepEqual(messages[messages.length - 1], { role: 'user', content: 'Hello' });
  assert.equal(result.err, '');
});

test('/memory rejects an unknown option without touching files', async (t) => {
  const cwd = await makeWorkDir(t);
  const result = await run({ cwd, lines: ['/memory bogus', '/exit'] });
  assert.ok(result.err.includes('Unknown /memory option: bogus'));
  assert.ok(result.err.includes('/memory init'));
});

test('/image attaches a local PNG to the next message, shows it, and consumes it', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'photo.png'), PNG_BYTES);

  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    cwd,
    lines: ['/image', '/image photo.png', '/status', '/image', 'Describe it', '/status', '/image', '/exit'],
    onChat: async (_request, onText) => {
      onText('A tiny image.');
    },
  });

  assert.ok(result.out.includes('No image attached.'));
  assert.ok(result.out.includes('Attached image: photo.png'));
  assert.ok(result.out.includes('Attached: photo.png'));
  assert.ok(result.out.includes('image     photo.png'));

  assert.equal(result.chats.length, 1);
  const lastMessage = result.chats[0]?.request.messages.at(-1);
  assert.ok(lastMessage);
  assert.equal(lastMessage.role, 'user');
  assert.equal(lastMessage.content, 'Describe it');
  assert.deepEqual(lastMessage.images, [
    { name: 'photo.png', mimeType: 'image/png', dataBase64: PNG_BYTES.toString('base64') },
  ]);

  // After a successful turn the attachment is consumed.
  const tail = result.out.slice(result.out.indexOf('you › Describe it'));
  assert.ok(tail.includes('No image attached.'));
  const statusAfter = result.out.slice(result.out.lastIndexOf('Status'));
  assert.ok(!statusAfter.includes('image     '));
  assert.equal(result.err, '');
});

test('/image accepts a quoted path with spaces', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'my photo.png'), PNG_BYTES);
  const result = await run({ cwd, lines: ['/image "my photo.png"', '/exit'] });
  assert.ok(result.out.includes('Attached image: my photo.png'));
  assert.equal(result.err, '');
});

test('/image gives plain errors for missing, non-image, folder and oversized files', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'notes.txt'), 'not an image', 'utf8');
  await mkdir(path.join(cwd, 'folder'), { recursive: true });
  const big = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  PNG_BYTES.copy(big);
  await writeFile(path.join(cwd, 'big.png'), big);

  const result = await run({
    cwd,
    lines: ['/image missing.png', '/image notes.txt', '/image folder', '/image big.png', '/image', '/exit'],
  });

  assert.equal((result.err.match(/error:/g) ?? []).length, 4);
  assert.ok(result.err.includes('no image attached') || result.out.includes('No image attached.'));
  assert.equal(result.chats.length, 0);
  assert.ok(!result.err.includes(fakeOpenAIKey()));
});

test('/image refuses Groq with a friendly error and sends nothing', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'photo.png'), PNG_BYTES);

  const result = await run({
    config: withProvider(createDefaultConfig(), 'groq'),
    keys: { groq: fakeGroqKey() },
    cwd,
    lines: ['/image photo.png', '/image', '/exit'],
  });

  assert.ok(result.err.includes('error:'));
  assert.match(result.err, /groq/i);
  assert.match(result.err, /image/i);
  assert.match(result.err, /\/image off/);
  assert.ok(result.out.includes('No image attached.'));
  assert.equal(result.chats.length, 0);
});

test('an attached image blocks sending after switching to a provider without vision, and /clear removes it', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'photo.png'), PNG_BYTES);

  const result = await run({
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey() },
    cwd,
    lines: ['/image photo.png', '/provider groq', 'Hello', '/clear', '/image', '/exit'],
  });

  assert.ok(result.out.includes('Attached image: photo.png'));
  assert.ok(result.out.includes('Attached image removed.'));
  assert.ok(result.err.includes('error:'));
  assert.match(result.err, /groq/i);
  assert.equal(result.chats.length, 0);
  assert.ok(result.out.slice(result.out.lastIndexOf('/clear')).includes('No image attached.'));
});

test('a failed request keeps the attachment so the user can retry', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'photo.png'), PNG_BYTES);
  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    cwd,
    lines: ['/image photo.png', 'Hello', '/image', '/exit'],
    onChat: async () => {
      throw new Error('network down');
    },
  });
  assert.equal(result.chats.length, 1);
  const tail = result.out.slice(result.out.indexOf('you › Hello'));
  assert.ok(tail.includes('Attached: photo.png'));
  assert.ok(result.err.includes('error:'));
});

test('/cost shows token usage and estimated cost, with provider usage or text estimates', async (t) => {
  const reported = await run({
    keys: { openai: fakeOpenAIKey() },
    providerUsage: { promptTokens: 12, completionTokens: 8 },
    lines: ['/cost', 'Hello', '/cost', '/exit'],
  });
  assert.ok(reported.out.includes('No requests yet this session.'));
  assert.ok(reported.out.includes('requests  1'));
  assert.ok(reported.out.includes('tokens    20 total (12 in, 8 out)'));
  assert.ok(!reported.out.includes('estimated from text'));
  assert.ok(reported.out.includes('estimate from the pricing table'));
  assert.ok(reported.out.includes('USD'));
  assert.ok(reported.out.includes('spend cap none'));
  assert.equal(reported.err, '');

  const estimated = await run({
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/cost', '/exit'],
    onChat: async (_request, onText) => {
      onText('Hello there');
    },
  });
  assert.ok(estimated.out.includes('requests  1'));
  assert.ok(estimated.out.includes('estimated from text'));
  assert.ok(estimated.out.includes('estimate from the pricing table'));
  assert.ok(estimated.out.includes('USD'));
  assert.equal(estimated.err, '');
});

test('/cost reports unknown pricing honestly', async (t) => {
  const result = await run({
    config: withProvider(createDefaultConfig(), 'openai', 'mystery-model'),
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/cost', '/exit'],
  });
  assert.equal(result.chats.length, 1);
  assert.ok(result.out.includes('unknown for 1 request'));
  assert.ok(result.out.includes('no price in the pricing table for this model'));
  assert.ok(result.out.includes('Pricing for mystery-model is unknown'));
});

test('a cap with unknown pricing prints a note once and still sends', async (t) => {
  const config: Config = {
    ...withProvider(createDefaultConfig(), 'openai', 'mystery-model'),
    costCaps: { openai: 0.5 },
  };
  const result = await run({
    config,
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', 'Again', '/cost', '/exit'],
  });
  assert.equal(result.chats.length, 2);
  assert.equal((result.err.match(/pricing for mystery-model is unknown/g) ?? []).length, 1);
  assert.ok(result.err.includes('cannot be checked'));
  assert.ok(result.out.includes('spend cap 0.50 USD'));
});

test('/cost cap sets, shows, validates and removes a cap in the provider currency', async () => {
  const result = await run({
    lines: [
      '/cost cap',
      '/cost cap 0.50',
      '/cost',
      '/cost cap',
      '/cost cap nope',
      '/cost cap -1',
      '/cost cap off',
      '/cost cap',
      '/cost nonsense',
      '/exit',
    ],
  });

  assert.ok(result.out.includes('Spend cap: none for OpenAI.'));
  assert.ok(result.out.includes('Spend cap set to 0.50 USD for OpenAI.'));
  assert.ok(result.out.includes('spend cap 0.50 USD (OpenAI)'));
  assert.ok(result.out.includes('Spend cap: 0.50 USD for OpenAI.'));
  assert.ok(result.out.includes('Spend cap removed for OpenAI.'));
  assert.ok(result.err.includes('not a valid cap amount'));
  assert.ok(result.err.includes('plain number'));
  assert.ok(result.err.includes('Unknown /cost option: nonsense'));

  assert.equal(result.saved.length, 2);
  assert.equal(result.saved[0]?.costCaps?.openai, 0.5);
  assert.equal(result.saved[1]?.costCaps?.openai, undefined);
  assert.equal(result.chats.length, 0);
});

test('a request that would pass a non-interactive cap stops before the provider call', async () => {
  const config: Config = {
    ...createDefaultConfig(),
    costCaps: { openai: 0.000001 },
  };
  const result = await run({
    config,
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/exit'],
  });
  assert.equal(result.chats.length, 0);
  assert.ok(result.out.includes('ai ›') === false);
  assert.ok(result.err.includes('Estimated cost'));
  assert.ok(result.err.includes('would pass your spend cap of 0.000001 USD'));
  assert.ok(result.err.includes('The request was stopped to stay under the cap.'));
  assert.ok(result.err.includes('/cost cap'));
});

test('a cap that is not exceeded allows the request', async () => {
  const config: Config = {
    ...createDefaultConfig(),
    costCaps: { openai: 5 },
  };
  const result = await run({
    config,
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/exit'],
  });
  assert.equal(result.chats.length, 1);
  assert.ok(!result.out.includes('Continue anyway?'));
  assert.ok(!result.err.includes('spend cap'));
});

test('an interactive cap breach asks before going over and obeys yes or no', async () => {
  const config: Config = {
    ...createDefaultConfig(),
    costCaps: { openai: 0.000001 },
  };

  const yes = await run({
    config,
    keys: { openai: fakeOpenAIKey() },
    input: new InteractiveInput(['Hello', 'y', '/exit']),
  });
  assert.equal(yes.chats.length, 1);
  assert.ok(yes.out.includes('Continue anyway? [y/N]'));

  const no = await run({
    config,
    keys: { openai: fakeOpenAIKey() },
    input: new InteractiveInput(['Hello', 'n', '/exit']),
  });
  assert.equal(no.chats.length, 0);
  assert.ok(no.out.includes('Continue anyway? [y/N]'));
  assert.ok(no.out.includes('Request stopped. Nothing was sent.'));
});

test('free local Ollama requests pass a cap and show as free', async () => {
  const config: Config = {
    ...withProvider(createDefaultConfig(), 'ollama', 'gemma4'),
    costCaps: { ollama: 0.01 },
  };
  const result = await run({
    config,
    keys: {},
    lines: ['Hello', '/cost', '/exit'],
  });
  assert.equal(result.chats.length, 1);
  assert.ok(!result.err.includes('spend cap'));
  assert.ok(result.out.includes('free      1 request (free or local)'));
  assert.ok(result.out.includes('spend cap 0.01 USD'));
  assert.equal(result.err, '');
});

test('/clear keeps session spend totals and the cap guard', async () => {
  const result = await run({
    keys: { openai: fakeOpenAIKey() },
    lines: ['Hello', '/clear', '/cost', '/exit'],
  });
  assert.equal(result.chats.length, 1);
  assert.ok(result.out.includes('Conversation cleared.'));
  const costPart = result.out.slice(result.out.lastIndexOf('\nCost'));
  assert.ok(costPart.includes('requests  1'));
  assert.ok(costPart.includes('estimate from the pricing table'));
});

test('/image off and its aliases remove the pending attachment', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'photo.png'), PNG_BYTES);
  const result = await run({
    cwd,
    keys: { openai: fakeOpenAIKey() },
    lines: [
      '/image photo.png',
      '/image off',
      '/image',
      '/image photo.png',
      '/image clear',
      '/image',
      '/image photo.png',
      '/image remove',
      '/image',
      '/exit',
    ],
  });
  assert.equal(result.chats.length, 0);
  assert.equal((result.out.match(/Attached image removed\./g) ?? []).length, 3);
  assert.equal((result.out.match(/No image attached\./g) ?? []).length, 3);
  assert.equal(result.err, '');
});

test('an earlier image is omitted from history when switching to a provider without vision', async (t) => {
  const cwd = await makeWorkDir(t);
  await writeFile(path.join(cwd, 'photo.png'), PNG_BYTES);
  const result = await run({
    keys: { openai: fakeOpenAIKey(), groq: fakeGroqKey() },
    cwd,
    lines: ['/image photo.png', 'Describe it', '/provider groq', 'What was in the image?', '/exit'],
    onChat: async (_request, onText, id) => {
      onText(id === 'openai' ? 'A tiny image.' : 'I cannot see images.');
    },
  });
  assert.equal(result.chats.length, 2);
  const firstUser = result.chats[0]?.request.messages.at(-1);
  assert.equal(firstUser?.images?.length, 1);
  assert.equal(firstUser?.images?.[0]?.name, 'photo.png');

  const groqMessages = result.chats[1]?.request.messages ?? [];
  const oldUser = groqMessages.find((message) => message.role === 'user' && message.content.includes('Describe it'));
  assert.ok(oldUser, 'earlier user message should still be in history');
  assert.equal(oldUser?.images, undefined);
  assert.match(oldUser?.content ?? '', /\[Image omitted: photo\.png\. Groq does not accept images\.\]/);
  const latestUser = groqMessages.at(-1);
  assert.equal(latestUser?.content, 'What was in the image?');
  assert.equal(latestUser?.images, undefined);
  assert.equal(result.err, '');
});
