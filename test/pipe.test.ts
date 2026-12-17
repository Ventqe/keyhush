import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import {
  MAX_STDIN_BYTES,
  readStdinText,
  runPipeCommand,
  type PipeOutput,
} from '../src/commands/pipe.js';
import { createDefaultConfig, withCostCap, withProvider, type Config } from '../src/config/config.js';
import type { KeyStore, ResolvedKey } from '../src/config/key-store.js';
import type { ConfigPaths } from '../src/config/paths.js';
import { KeyStoreError, ProviderError, RequestAbortedError } from '../src/errors.js';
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
import { SPINNER_WORDS } from '../src/ui/spinner.js';
import { fakeOpenAIKey, makeSafePaths, makeTempDir } from './helpers.js';

type KeyMap = Partial<Record<ProviderId, string>>;

type ChatCallback = (request: ChatRequest, onText: TextHandler, id: ProviderId) => Promise<void> | void;

function keyStoreFor(keys: KeyMap): Pick<KeyStore, 'get'> {
  return {
    async get(provider: ProviderId): Promise<ResolvedKey | null> {
      const raw = keys[provider];
      return raw ? { secret: new Secret(raw), source: 'keychain' } : null;
    },
  };
}

function fakeProviders(onChat?: ChatCallback) {
  const chats: Array<{ id: ProviderId; request: ChatRequest }> = [];
  const build = (id: ProviderId): Provider => ({
    id,
    async chat(request, onText) {
      chats.push({ id, request });
      if (onChat) await onChat(request, onText, id);
      else onText(`reply from ${id}`);
    },
    async listModels(_request?: ModelListRequest): Promise<ModelInfo[]> {
      return [];
    },
  });
  const providers = Object.fromEntries(PROVIDER_IDS.map((id) => [id, build(id)])) as unknown as Providers;
  return { providers, chats };
}

function captureOutput(isTTY: boolean): { output: PipeOutput; text: () => string } {
  let text = '';
  return {
    output: {
      isTTY,
      write: (chunk: string) => {
        text += chunk;
        return true;
      },
    },
    text: () => text,
  };
}

interface RunOptions {
  prompt?: string;
  stdinText?: string;
  stdoutIsTTY?: boolean;
  stderrIsTTY?: boolean;
  config?: Config | null;
  omitConfig?: boolean;
  stdin?: NodeJS.ReadStream;
  paths?: ConfigPaths;
  keys?: KeyMap;
  keysError?: Error;
  cwd?: string;
  onChat?: ChatCallback;
  accessible?: boolean;
  env?: NodeJS.ProcessEnv;
  columns?: number;
}

async function runPipe(t: TestContext, options: RunOptions = {}) {
  const cwd = options.cwd ?? (await makeTempDir(t));
  const { providers, chats } = fakeProviders(options.onChat);
  const out = captureOutput(Boolean(options.stdoutIsTTY));
  const err = captureOutput(Boolean(options.stderrIsTTY));
  const keyMap = options.keys ?? { openai: fakeOpenAIKey() };
  const keys: Pick<KeyStore, 'get'> = options.keysError
    ? {
        async get(): Promise<ResolvedKey | null> {
          throw options.keysError;
        },
      }
    : keyStoreFor(keyMap);

  const baseOptions = {
    keys,
    providers,
    ...(options.stdin ? { stdin: options.stdin } : { stdinText: options.stdinText ?? '' }),
    stdout: out.output,
    stderr: err.output,
    cwd,
    env: options.env ?? {},
    ...(options.accessible !== undefined ? { accessible: options.accessible } : {}),
    ...(options.columns !== undefined ? { columns: options.columns } : {}),
    ...(options.paths ? { paths: options.paths } : {}),
  };
  const pipeOptions = options.omitConfig
    ? baseOptions
    : {
        ...baseOptions,
        config: options.config === undefined ? createDefaultConfig() : options.config,
      };

  const code = await runPipeCommand(options.prompt ?? '', pipeOptions);
  return { code, stdout: out.text(), stderr: err.text(), chats, cwd };
}

test('pipe sends prompt then piped stdin to the configured provider and prints only the reply', async (t) => {
  const raw = fakeOpenAIKey();
  const { code, stdout, stderr, chats } = await runPipe(t, {
    prompt: 'review this',
    stdinText: 'diff --git a/a.txt b/a.txt\n+hello\n',
    keys: { openai: raw },
    onChat: async (_request, onText) => {
      onText('Looks ');
      onText('good.');
    },
  });

  assert.equal(code, 0);
  assert.equal(chats.length, 1);
  assert.equal(chats[0]?.id, 'openai');
  assert.equal(chats[0]?.request.model, 'gpt-6-luna');
  assert.equal(chats[0]?.request.apiKey?.reveal(), raw);
  assert.deepEqual(chats[0]?.request.messages, [
    { role: 'user', content: 'review this\n\ndiff --git a/a.txt b/a.txt\n+hello' },
  ]);
  assert.equal(stdout, 'Looks good.\n');
  assert.equal(stderr, '');
  assert.ok(!stdout.includes('\x1b['));
  assert.ok(!stdout.includes(raw));
});

test('pipe works with stdin only and with a prompt only', async (t) => {
  const stdinOnly = await runPipe(t, {
    stdinText: 'explain this\n',
    onChat: async (_request, onText) => onText('done'),
  });
  assert.equal(stdinOnly.code, 0);
  assert.deepEqual(stdinOnly.chats[0]?.request.messages, [{ role: 'user', content: 'explain this' }]);
  assert.equal(stdinOnly.stdout, 'done\n');
  assert.equal(stdinOnly.stderr, '');

  const promptOnly = await runPipe(t, {
    prompt: 'just a question',
    onChat: async (_request, onText) => onText('answer\n'),
  });
  assert.equal(promptOnly.code, 0);
  assert.deepEqual(promptOnly.chats[0]?.request.messages, [{ role: 'user', content: 'just a question' }]);
  assert.equal(promptOnly.stdout, 'answer\n');
});

test('pipe keeps plain text clean when stdout is not a terminal and adds a final newline', async (t) => {
  const result = await runPipe(t, {
    prompt: 'Hi',
    onChat: async (_request, onText) => {
      onText('# Heading\n');
      onText('**bold**');
    },
  });

  assert.equal(result.code, 0);
  assert.equal(result.stdout, '# Heading\n**bold**\n');
  assert.equal(result.stderr, '');
  assert.ok(!result.stdout.includes('\x1b['));
  for (const word of SPINNER_WORDS) assert.ok(!result.stderr.includes(word));
});

test('pipe shows the spinner on stderr only when stdout is a terminal', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const promise = runPipe(t, {
    prompt: 'Hello',
    stdoutIsTTY: true,
    stderrIsTTY: true,
    onChat: async (_request, onText) => {
      await gate;
      onText('Hi');
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  release();
  const result = await promise;

  assert.equal(result.code, 0);
  assert.ok(SPINNER_WORDS.some((word) => result.stderr.includes(word)));
  assert.ok(result.stderr.includes('\x1b[2K'));
  for (const word of SPINNER_WORDS) assert.ok(!result.stdout.includes(word));
  assert.ok(!result.stdout.includes('\x1b[2K'));
  assert.equal(result.stdout, 'Hi\n');
});

test('nothing to send exits 2 without loading a provider or calling it', async (t) => {
  const result = await runPipe(t, {
    prompt: '   ',
    stdinText: '\n  \n',
    config: null,
  });

  assert.equal(result.code, 2);
  assert.equal(result.chats.length, 0);
  assert.match(result.stderr, /Nothing to send/);
  assert.equal(result.stdout, '');
});

test('pipe never starts setup and errors clearly when no config exists', async (t) => {
  const result = await runPipe(t, { prompt: 'Hello', config: null });

  assert.equal(result.code, 1);
  assert.equal(result.chats.length, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /No provider is configured yet/);
  assert.match(result.stderr, /keyhush init/);
  assert.ok(!result.stderr.includes('Paste'));
});

test('pipe errors clearly when the key, model, or custom endpoint is missing', async (t) => {
  const noKey = await runPipe(t, { prompt: 'Hello', keys: {} });
  assert.equal(noKey.code, 1);
  assert.equal(noKey.chats.length, 0);
  assert.match(noKey.stderr, /No API key found for OpenAI/);
  assert.match(noKey.stderr, /keyhush init/);
  assert.match(noKey.stderr, /OPENAI_API_KEY/);

  const noModelConfig: Config = {
    ...withProvider(createDefaultConfig(), 'custom'),
    customBaseUrl: 'http://localhost:8080/v1',
  };
  const noModel = await runPipe(t, { prompt: 'Hello', config: noModelConfig, keys: {} });
  assert.equal(noModel.code, 1);
  assert.equal(noModel.chats.length, 0);
  assert.match(noModel.stderr, /No model is selected/);

  const noEndpoint = await runPipe(t, {
    prompt: 'Hello',
    config: withProvider(createDefaultConfig(), 'custom', 'local-model'),
    keys: {},
  });
  assert.equal(noEndpoint.code, 1);
  assert.equal(noEndpoint.chats.length, 0);
  assert.match(noEndpoint.stderr, /No custom endpoint is configured/);

  const badKeys = await runPipe(t, {
    prompt: 'Hello',
    keysError: new KeyStoreError('The OS keychain is locked.'),
  });
  assert.equal(badKeys.code, 1);
  assert.equal(badKeys.chats.length, 0);
  assert.match(badKeys.stderr, /The OS keychain is locked/);
});

test('pipe reports a config read error without calling the provider', async (t) => {
  const { paths } = await makeSafePaths(t);
  const cwd = await makeTempDir(t);
  await mkdir(path.dirname(paths.configFile), { recursive: true });
  await writeFile(paths.configFile, '{ this is not json', 'utf8');

  const result = await runPipe(t, { prompt: 'Hello', omitConfig: true, paths, cwd });

  assert.equal(result.code, 1);
  assert.equal(result.chats.length, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /not valid JSON/);
});

test('pipe includes KEYHUSH.md from a parent folder as context without printing it', async (t) => {
  const root = await makeTempDir(t);
  const work = path.join(root, 'packages', 'app');
  await mkdir(work, { recursive: true });
  await writeFile(path.join(root, 'KEYHUSH.md'), '# Project notes\nAlways use tabs for indentation.\n', 'utf8');

  const result = await runPipe(t, {
    prompt: 'Explain this repo',
    cwd: work,
    onChat: async (_request, onText) => onText('Sure.'),
  });

  assert.equal(result.code, 0);
  assert.equal(result.chats.length, 1);
  const sent = result.chats[0]?.request.messages ?? [];
  assert.ok(sent.some((message) => message.content.includes('Always use tabs for indentation.')));
  assert.ok(sent.some((message) => message.content.includes('KEYHUSH.md')));
  assert.ok(sent.some((message) => message.content === 'Explain this repo'));
  assert.equal(result.stdout, 'Sure.\n');
  assert.ok(!result.stdout.includes('Always use tabs'));
});

test('pipe stops before the request when the estimated cost would pass the spend cap', async (t) => {
  const config = withCostCap(createDefaultConfig(), 'openai', 0.000001);
  const result = await runPipe(t, { prompt: 'Hello', config });

  assert.equal(result.code, 1);
  assert.equal(result.chats.length, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /spend cap/);
  assert.match(result.stderr, /USD/);
  assert.match(result.stderr, /\/cost cap/);
});

test('pipe notes unknown pricing and allows free local models', async (t) => {
  const customConfig: Config = {
    ...withProvider(createDefaultConfig(), 'custom', 'my-model'),
    customBaseUrl: 'http://localhost:8080/v1',
  };
  const unknown = await runPipe(t, {
    prompt: 'Hello',
    config: withCostCap(customConfig, 'custom', 0.01),
    keys: {},
    onChat: async (_request, onText) => onText('custom reply'),
  });
  assert.equal(unknown.code, 0);
  assert.equal(unknown.chats.length, 1);
  assert.equal(unknown.stdout, 'custom reply\n');
  assert.match(unknown.stderr, /pricing/);
  assert.match(unknown.stderr, /unknown/);
  assert.match(unknown.stderr, /spend cap was not checked/);

  // No cap: unknown pricing does not add a note to stderr.
  const plainUnknown = await runPipe(t, {
    prompt: 'Hello',
    config: customConfig,
    keys: {},
    onChat: async (_request, onText) => onText('custom reply'),
  });
  assert.equal(plainUnknown.code, 0);
  assert.equal(plainUnknown.stdout, 'custom reply\n');
  assert.equal(plainUnknown.stderr, '');

  const ollamaConfig = withProvider(createDefaultConfig(), 'ollama', 'gemma4');
  const local = await runPipe(t, {
    prompt: 'Hello',
    config: withCostCap(ollamaConfig, 'ollama', 0.000001),
    keys: {},
    onChat: async (_request, onText) => onText('local reply'),
  });
  assert.equal(local.code, 0);
  assert.equal(local.chats.length, 1);
  assert.equal(local.stdout, 'local reply\n');
  assert.equal(local.stderr, '');
});

test('pipe errors redact keys and handle empty replies and stops', async (t) => {
  const raw = fakeOpenAIKey();
  const failed = await runPipe(t, {
    prompt: 'Hello',
    keys: { openai: raw },
    onChat: async () => {
      throw new ProviderError(`Bad request for key ${raw}`, {
        kind: 'auth',
        hint: `Use a new key instead of ${raw}.`,
      });
    },
  });
  assert.equal(failed.code, 1);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /error:/);
  assert.match(failed.stderr, /Bad request for key/);
  assert.match(failed.stderr, /sk-\.\.\.4f2a/);
  assert.ok(!failed.stderr.includes(raw));
  assert.ok(!failed.stderr.includes('sk-proj-A1b2'));

  const empty = await runPipe(t, {
    prompt: 'Hello',
    onChat: async () => {},
  });
  assert.equal(empty.code, 1);
  assert.equal(empty.stdout, '');
  assert.match(empty.stderr, /The provider returned an empty reply/);

  const stopped = await runPipe(t, {
    prompt: 'Hello',
    onChat: async (_request, onText) => {
      onText('partial');
      throw new RequestAbortedError();
    },
  });
  assert.equal(stopped.code, 1);
  assert.equal(stopped.stdout, 'partial');
  assert.match(stopped.stderr, /Stopped\./);
});

test('screen reader mode in pipe prints plain wrapped lines with no ANSI, spinner or redraw', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const config: Config = { ...createDefaultConfig(), accessible: true };
  const promise = runPipe(t, {
    prompt: 'Explain',
    stdoutIsTTY: true,
    stderrIsTTY: true,
    config,
    columns: 32,
    onChat: async (_request, onText) => {
      await gate;
      onText('# Title\n');
      onText('This is a long sentence that should wrap cleanly inside the terminal width without breaking words awkwardly.\n');
      onText('**bold** text\n');
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  release();
  const result = await promise;

  assert.equal(result.code, 0);
  assert.ok(!result.stdout.includes('\x1b'));
  assert.ok(!result.stdout.includes('\r'));
  assert.ok(!result.stderr.includes('\x1b'));
  assert.ok(!result.stderr.includes('\r'));
  for (const word of SPINNER_WORDS) {
    assert.ok(!result.stdout.includes(word));
    assert.ok(!result.stderr.includes(word));
  }
  assert.ok(result.stdout.includes('Title'));
  assert.ok(!result.stdout.includes('# Title'));
  assert.ok(result.stdout.includes('bold text'));
  assert.ok(!result.stdout.includes('**'));
  const lines = result.stdout.trimEnd().split('\n');
  assert.ok(lines.length >= 3);
  for (const line of lines) assert.ok(line.length <= 32, `line too long: ${line}`);
  assert.ok(lines.some((line) => line.includes('long sentence')));
});

test('KEYHUSH_ACCESSIBLE=1 and the accessible option both disable ANSI and spinner', async (t) => {
  for (const variant of ['env', 'flag'] as const) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const promise = runPipe(t, {
      prompt: 'Hi',
      stdoutIsTTY: true,
      stderrIsTTY: true,
      ...(variant === 'env' ? { env: { KEYHUSH_ACCESSIBLE: '1' } } : { accessible: true }),
      onChat: async (_request, onText) => {
        await gate;
        onText('Hello **again**');
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    release();
    const result = await promise;
    assert.equal(result.code, 0);
    assert.ok(!result.stdout.includes('\x1b'));
    assert.ok(!result.stdout.includes('\r'));
    assert.ok(!result.stderr.includes('\x1b'));
    assert.ok(!result.stderr.includes('\r'));
    for (const word of SPINNER_WORDS) assert.ok(!result.stderr.includes(word));
    assert.equal(result.stdout, 'Hello again\n');
  }
});

test('NO_COLOR and TERM=dumb disable ANSI and spinner in pipe mode', async (t) => {
  for (const env of [{ NO_COLOR: '1' }, { TERM: 'dumb' }] as NodeJS.ProcessEnv[]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const promise = runPipe(t, {
      prompt: 'Hello',
      stdoutIsTTY: true,
      stderrIsTTY: true,
      env,
      onChat: async (_request, onText) => {
        await gate;
        onText('Hi there');
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    release();
    const result = await promise;
    assert.equal(result.code, 0);
    assert.ok(!result.stdout.includes('\x1b'));
    assert.ok(!result.stdout.includes('\r'));
    assert.ok(!result.stderr.includes('\x1b'));
    assert.ok(!result.stderr.includes('\r'));
    for (const word of SPINNER_WORDS) assert.ok(!result.stderr.includes(word));
    assert.equal(result.stdout, 'Hi there\n');
  }
});

test('accessible pipe errors and spend cap messages are plain single sentences without ANSI', async (t) => {
  const config: Config = { ...createDefaultConfig(), accessible: true };
  const noKey = await runPipe(t, {
    prompt: 'Hello',
    stdoutIsTTY: true,
    stderrIsTTY: true,
    config,
    keys: {},
  });
  assert.equal(noKey.code, 1);
  assert.ok(!noKey.stderr.includes('\x1b'));
  assert.match(noKey.stderr, /No API key/);
  assert.match(noKey.stderr, /keyhush init/);
  assert.ok(!noKey.stderr.includes('\n  '));
  assert.equal(noKey.stderr.trim().split('\n').length, 1);

  const capped = await runPipe(t, {
    prompt: 'Hello',
    stdoutIsTTY: true,
    stderrIsTTY: true,
    config: withCostCap(config, 'openai', 0.000001),
  });
  assert.equal(capped.code, 1);
  assert.ok(!capped.stderr.includes('\x1b'));
  assert.match(capped.stderr, /spend cap/i);
  assert.match(capped.stderr, /USD/);
  assert.match(capped.stderr, /\/cost cap/);
  assert.equal(capped.stderr.trim().split('\n').length, 1);

  const nothing = await runPipe(t, {
    prompt: '   ',
    stdoutIsTTY: true,
    stderrIsTTY: true,
    env: { KEYHUSH_ACCESSIBLE: '1' },
    config: null,
  });
  assert.equal(nothing.code, 2);
  assert.ok(!nothing.stderr.includes('\x1b'));
  assert.match(nothing.stderr, /Nothing to send/);
  assert.equal(nothing.stderr.trim().split('\n').length, 1);
});

test('piped stdin is capped at 1 MiB with a clear plain error and exit 1', async (t) => {
  const tooBig = 'a'.repeat(MAX_STDIN_BYTES + 1);
  const direct = await runPipe(t, { stdinText: tooBig });
  assert.equal(direct.code, 1);
  assert.equal(direct.chats.length, 0);
  assert.equal(direct.stdout, '');
  assert.match(direct.stderr, /Piped input is larger than 1 MB/);
  assert.match(direct.stderr, /short summary or file name/);
  assert.equal(direct.stderr.trim().split('\n').length, 1);

  const streamed = Readable.from([Buffer.alloc(MAX_STDIN_BYTES + 10, 0x61)]) as unknown as NodeJS.ReadStream;
  await assert.rejects(() => readStdinText(streamed), /larger than 1 MB/);

  // Exactly the cap is accepted.
  const atCap = await runPipe(t, { stdinText: 'b'.repeat(MAX_STDIN_BYTES) });
  assert.equal(atCap.code, 0);
  assert.equal(atCap.chats.length, 1);
});

test('whitespace-only replies fail as empty and are not written to stdout', async (t) => {
  const result = await runPipe(t, {
    prompt: 'Hello',
    stdoutIsTTY: true,
    stderrIsTTY: true,
    onChat: async (_request, onText) => {
      onText('   \n\t  ');
    },
  });
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /empty reply/i);
});

test('truncated, blocked and interrupted streams exit non-zero with clear errors', async (t) => {
  for (const [kind, message, hint] of [
    ['truncated', 'The reply stopped at the length limit.', 'Ask for a shorter answer.'],
    ['blocked', 'The provider blocked the reply.', 'Rephrase your message and try again.'],
    ['interrupted', 'The reply was cut off before it finished.', 'Check your connection and try again.'],
  ] as const) {
    const result = await runPipe(t, {
      prompt: 'Hello',
      onChat: async (_request, onText) => {
        onText('partial');
        throw new ProviderError(message, { kind, hint });
      },
    });
    assert.equal(result.code, 1, kind);
    assert.equal(result.stdout, 'partial', kind);
    assert.match(result.stderr, /error:/, kind);
    assert.equal(result.stderr.trim().split('\n').length, 1, kind);
  }
});

test('plain theme keeps the spinner on an interactive terminal', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const config: Config = { ...createDefaultConfig(), theme: 'plain' };
  const promise = runPipe(t, {
    prompt: 'Hello',
    stdoutIsTTY: true,
    stderrIsTTY: true,
    config,
    env: {},
    onChat: async (_request, onText) => {
      await gate;
      onText('Hi');
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  release();
  const result = await promise;
  assert.equal(result.code, 0);
  assert.ok(SPINNER_WORDS.some((word) => result.stderr.includes(word)));
  assert.equal(result.stdout, 'Hi\n');
});
