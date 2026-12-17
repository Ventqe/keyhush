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
}

/** Read all of stdin as UTF-8. A TTY is never read, so interactive use never blocks here. */
export async function readStdinText(stdin: NodeJS.ReadStream | NodeJS.ReadableStream): Promise<string> {
  if ((stdin as { isTTY?: boolean }).isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of stdin as AsyncIterable<Buffer | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function formatMoney(amount: number, currency: string): string {
  const decimals = amount > 0 && amount < 0.01 ? 6 : 4;
  return `${amount.toFixed(decimals)} ${currency}`;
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

  let errStyle: Style = createStyle(stderr as { isTTY?: boolean }, env, 'hush');
  const errorLine = (message: string, hint?: string): void => {
    stderr.write(`${errStyle.red('error: ')}${redactText(message)}\n`);
    if (hint) stderr.write(`${errStyle.dim(`  ${redactText(hint)}`)}\n`);
  };
  let spinner: Spinner | null = null;

  try {
    // 1. Gather input: prompt args plus piped text. Never read a TTY.
    let stdinText = '';
    if (options.stdinText !== undefined) {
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

    errStyle = createStyle(stderr as { isTTY?: boolean }, env, getTheme(config));
    const stdoutStyle = createStyle(stdout as { isTTY?: boolean }, env, getTheme(config));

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
      stderr.write(
        `${errStyle.dim(
          `note: pricing for ${meta.label} / ${model} is unknown, so the spend cap was not checked.`,
        )}\n`,
      );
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
    const spinnerEnabled = Boolean(stdout.isTTY);
    const stderrStyle = createStyle(stderr as { isTTY?: boolean }, env, getTheme(config));
    spinner = new Spinner({
      out: (text) => {
        stderr.write(text);
      },
      enabled: spinnerEnabled,
      style: stderrStyle,
    });
    const ttyStream = spinnerEnabled ? new MarkdownStream(stdoutStyle) : null;
    let reply = '';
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
          beginReply();
          reply += delta;
          if (ttyStream) {
            const ready = ttyStream.write(delta);
            if (ready) stdout.write(ready);
          } else {
            stdout.write(delta);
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

    if (!reply) {
      throw new ProviderError('The provider returned an empty reply.', {
        kind: 'empty',
        hint: 'Try again, or pick another model with /models.',
      });
    }

    if (ttyStream) {
      const tail = ttyStream.flush();
      if (tail) stdout.write(tail);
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
