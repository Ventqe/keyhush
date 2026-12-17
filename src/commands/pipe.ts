import { isDumbTerminal, resolveAccessible } from '../accessibility.js';
import { getActiveModel, getCostCap, getTheme, loadConfig, type Config } from '../config/config.js';
import { createKeyStore, type KeyStore, type ResolvedKey } from '../config/key-store.js';
import { resolveConfigPaths, type ConfigPaths } from '../config/paths.js';
import { KeyhushError, ProviderError, describeError, isAbortError } from '../errors.js';
import { estimateRequest, checkRequestAgainstCap } from '../cost/cost.js';
import { loadProjectMemory, injectMemory } from '../memory.js';
import { PROVIDERS } from '../providers/catalog.js';
import { createProviders } from '../providers/index.js';
import type { ChatMessage, Providers } from '../providers/types.js';
import { redactText } from '../security/secrets.js';
import { MarkdownStream } from '../ui/markdown.js';
import { Spinner } from '../ui/spinner.js';
import { createStyle, type Style } from '../ui/style.js';

export interface PipeOutput {
  write(text: string): unknown;
  isTTY?: boolean;
  columns?: number;
}

export interface PipeCommandOptions {
  paths?: ConfigPaths;
  config?: Config | null;
  keys?: Pick<KeyStore, 'get'>;
  providers?: Providers;
  stdin?: NodeJS.ReadStream;
  stdinText?: string;
  stdout?: PipeOutput;
  stderr?: PipeOutput;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  accessible?: boolean;
  columns?: number;
}

/** Largest piped stdin accepted in one-shot mode. */
export const MAX_STDIN_BYTES = 1024 * 1024;

function stdinTooLargeError(): KeyhushError {
  return new KeyhushError('Piped input is larger than 1 MB.', {
    hint: 'Reduce the input, or put a short summary or file name in the prompt instead.',
  });
}

/** Read all of stdin as UTF-8, up to MAX_STDIN_BYTES. A TTY is never read. */
export async function readStdinText(stdin: NodeJS.ReadStream | NodeJS.ReadableStream): Promise<string> {
  if ((stdin as { isTTY?: boolean }).isTTY) return '';
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stdin as AsyncIterable<Buffer | string>) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
    if (total + buffer.byteLength > MAX_STDIN_BYTES) throw stdinTooLargeError();
    chunks.push(buffer);
    total += buffer.byteLength;
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function formatMoney(amount: number, currency: string): string {
  const decimals = amount > 0 && amount < 0.01 ? 6 : 4;
  return `${amount.toFixed(decimals)} ${currency}`;
}

/** Join what went wrong and the next step into one short line. */
function joinErrorText(info: { message: string; hint?: string }): string {
  if (!info.hint || info.message.includes(info.hint)) return info.message;
  return `${info.message} ${info.hint}`;
}

/** Wrap one plain line to the terminal width without adding ANSI or control codes. */
function wrapPlainLine(line: string, width: number): string {
  if (width <= 0 || line.length <= width) return line;
  const indent = /^\s*/.exec(line)?.[0] ?? '';
  const words = line.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return line;
  const out: string[] = [];
  let current = indent;
  for (const word of words) {
    const candidate = current.trim().length === 0 ? `${current}${word}` : `${current} ${word}`;
    if (candidate.length <= width) {
      current = candidate;
      continue;
    }
    if (current.trim().length > 0) {
      out.push(current);
      current = indent;
    }
    let rest = word;
    while (current.length + rest.length > width) {
      const room = Math.max(1, width - current.length);
      out.push(`${current}${rest.slice(0, room)}`);
      rest = rest.slice(room);
      current = indent;
    }
    current = `${current}${rest}`;
  }
  if (current.length > 0) out.push(current);
  return out.join('\n');
}

/** Wrap complete lines from a markdown stream, keeping trailing newlines. */
function wrapPlainChunk(chunk: string, width: number): string {
  if (!chunk) return '';
  const parts = chunk.split('\n');
  return parts
    .map((line, index) => (index === parts.length - 1 && line === '' ? '' : wrapPlainLine(line, width)))
    .join('\n');
}

/**
 * One-shot / pipe mode: send one prompt (plus optional piped stdin and
 * KEYHUSH.md context) to the configured provider, stream the reply to stdout
 * and exit. No banner, no chat loop, no prompts, no init wizard.
 */
export async function runPipeCommand(prompt: string, options: PipeCommandOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const stdout: PipeOutput = options.stdout ?? process.stdout;
  const stderr: PipeOutput = options.stderr ?? process.stderr;
  const flagAccessible = Boolean(options.accessible);
  const envColumns = Number.parseInt(env.COLUMNS ?? '', 10);
  const width = Math.max(
    20,
    options.columns ?? stdout.columns ?? (Number.isFinite(envColumns) && envColumns > 0 ? envColumns : 80),
  );

  let accessible = resolveAccessible(options.config ?? null, env, flagAccessible).enabled;
  let errStyle: Style = createStyle(stderr as { isTTY?: boolean }, env, 'hush', { accessible });
  const errorLine = (message: string, hint?: string): void => {
    const info = hint ? { message, hint } : { message };
    stderr.write(`${errStyle.red('error: ')}${redactText(joinErrorText(info))}\n`);
  };
  let spinner: Spinner | null = null;

  try {
    // 1. Gather input: prompt args plus piped text. Never read a TTY.
    let stdinText = '';
    if (options.stdinText !== undefined) {
      if (Buffer.byteLength(options.stdinText, 'utf8') > MAX_STDIN_BYTES) throw stdinTooLargeError();
      stdinText = options.stdinText;
    } else {
      const stdin = options.stdin ?? process.stdin;
      if (!stdin.isTTY) stdinText = await readStdinText(stdin);
    }

    const promptText = prompt.trim();
    const pipedText = stdinText.replace(/\s+$/, '');
    let userContent = '';
    if (promptText && pipedText) userContent = `${promptText}\n\n${pipedText}`;
    else if (promptText) userContent = promptText;
    else userContent = pipedText;

    if (!userContent.trim()) {
      errorLine('Nothing to send. Type a prompt or pipe text into keyhush.');
      return 2;
    }

    // 2. Load config. Never start the setup wizard in pipe mode.
    let paths: ConfigPaths | undefined = options.paths;
    let config: Config | null;
    if (options.config !== undefined) {
      config = options.config;
    } else {
      paths = paths ?? (await resolveConfigPaths({ cwd, env }));
      config = await loadConfig(paths);
    }
    if (!config) {
      throw new KeyhushError('No provider is configured yet. Run `keyhush init` in a terminal, then try again.');
    }

    accessible = resolveAccessible(config, env, flagAccessible).enabled;
    errStyle = createStyle(stderr as { isTTY?: boolean }, env, getTheme(config), { accessible });
    const stdoutStyle = createStyle(stdout as { isTTY?: boolean }, env, getTheme(config), { accessible });

    const providerId = config.provider;
    const meta = PROVIDERS[providerId];
    const model = getActiveModel(config);
    if (!model) {
      throw new KeyhushError('No model is selected for this provider.', { hint: 'Run `keyhush init` to pick one.' });
    }
    if (providerId === 'custom' && !config.customBaseUrl) {
      throw new KeyhushError('No custom endpoint is configured.', {
        hint: 'Run `keyhush init` and choose Custom endpoint.',
      });
    }

    const keys = options.keys ?? createKeyStore(paths ?? (await resolveConfigPaths({ cwd, env })), { env });
    let keyInfo: ResolvedKey | null;
    try {
      keyInfo = await keys.get(providerId);
    } catch (error) {
      const info = describeError(error);
      throw new KeyhushError(info.message, info.hint ? { hint: info.hint } : {});
    }
    if (meta.requiresKey && !keyInfo) {
      throw new KeyhushError(`No API key found for ${meta.label}.`, {
        hint: `Run \`keyhush init\` to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`,
      });
    }

    // 3. Project memory: optional KEYHUSH.md in this folder or a parent.
    const memory = await loadProjectMemory(cwd);
    const baseMessages: ChatMessage[] = [{ role: 'user', content: userContent }];
    const messages = injectMemory(baseMessages, memory);

    // 4. Spend cap: check the estimate before any network request. Pipe mode is
    // non-interactive, so it stops instead of asking.
    const estimate = estimateRequest(providerId, model, messages);
    const cap = getCostCap(config, providerId);
    if (!estimate.known && cap !== undefined) {
      const note = `note: pricing for ${meta.label} / ${model} is unknown, so the spend cap was not checked.`;
      if (accessible) stderr.write(`${wrapPlainChunk(note, width)}\n`);
      else stderr.write(`${errStyle.dim(note)}\n`);
    }
    const capCheck = checkRequestAgainstCap({ cap, spent: 0, estimate });
    if (capCheck.checked && !capCheck.ok) {
      const currency = capCheck.currency ?? estimate.currency;
      const estimatedAmount = estimate.amount ?? 0;
      const capAmount = capCheck.cap ?? cap ?? 0;
      errorLine(
        `Estimated cost ${formatMoney(estimatedAmount, currency)} would pass your spend cap of ${formatMoney(
          capAmount,
          currency,
        )}. The request was not sent. Raise the cap in chat with /cost cap <amount>, or clear it with /cost cap off.`,
      );
      return 1;
    }

    // 5. Stream the reply. stdout gets only reply text; the spinner goes to
    // stderr and only when stdout is a terminal.
    const providers = options.providers ?? createProviders();
    const baseUrl = providerId === 'custom' ? config.customBaseUrl : undefined;
    // The spinner is gated on an interactive terminal, accessibility and
    // colour-suppression switches, not on the theme's colour setting.
    const spinnerEnabled =
      Boolean(stdout.isTTY) && !accessible && env.NO_COLOR === undefined && !isDumbTerminal(env);
    const stderrStyle = createStyle(stderr as { isTTY?: boolean }, env, getTheme(config), { accessible });
    spinner = new Spinner({
      out: (text) => {
        stderr.write(text);
      },
      enabled: spinnerEnabled,
      style: stderrStyle,
      accessible,
    });
    const lineMode = accessible || (Boolean(stdout.isTTY) && (spinnerEnabled || !stdoutStyle.enabled));
    const ttyStream = lineMode ? new MarkdownStream(stdoutStyle) : null;
    let reply = '';
    let pendingWhitespace = '';
    let started = false;
    const beginReply = (): void => {
      if (started) return;
      started = true;
      spinner?.stop();
    };

    spinner.start();
    try {
      await providers[providerId].chat(
        {
          model,
          apiKey: keyInfo?.secret,
          baseUrl,
          messages,
          signal: new AbortController().signal,
        },
        (delta) => {
          if (!delta) return;
          reply += delta;
          // Hold leading whitespace so a whitespace-only reply is treated as empty
          // and never written to stdout.
          if (!/\S/.test(reply)) {
            pendingWhitespace += delta;
            return;
          }
          beginReply();
          const readyDelta = pendingWhitespace ? pendingWhitespace + delta : delta;
          pendingWhitespace = '';
          if (ttyStream) {
            const ready = ttyStream.write(readyDelta);
            if (ready) stdout.write(accessible ? wrapPlainChunk(ready, width) : ready);
          } else {
            stdout.write(readyDelta);
          }
        },
      );
    } catch (error) {
      spinner.stop();
      if (isAbortError(error) || (error instanceof ProviderError && error.kind === 'aborted')) {
        errorLine('Stopped.');
        return 1;
      }
      throw error;
    }
    spinner.stop();

    if (!reply.trim()) {
      throw new ProviderError('The provider returned an empty reply.', {
        kind: 'empty',
        hint: 'Try again, or pick another model with /models.',
      });
    }

    if (ttyStream) {
      const tail = ttyStream.flush();
      if (tail) stdout.write(accessible ? wrapPlainChunk(tail, width) : tail);
    }
    if (!reply.endsWith('\n')) stdout.write('\n');
    return 0;
  } catch (error) {
    spinner?.stop();
    if (isAbortError(error) || (error instanceof ProviderError && error.kind === 'aborted')) {
      errorLine('Stopped.');
      return 1;
    }
    const info = describeError(error);
    errorLine(info.message, info.hint);
    return 1;
  }
}
