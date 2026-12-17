import { resolveAccessible } from './accessibility.js';
import { runChat } from './commands/chat.js';
import { runInit } from './commands/init.js';
import { runPipeCommand } from './commands/pipe.js';
import { runServeCommand } from './commands/serve.js';
import { getActiveModel, getTheme, loadConfig, needsKeyScan, saveConfig, withKeyScanShown, type Config } from './config/config.js';
import { formatKeyScan, scanSavedKeys, shouldSkipKeyScan } from './config/key-scan.js';
import { createKeyStore } from './config/key-store.js';
import { resolveConfigPaths, type ConfigPaths } from './config/paths.js';
import { ConfigError, describeError, formatErrorText } from './errors.js';
import { configuredTargets, formatModelTarget } from './multimodel.js';
import { createProviders, checkOllama } from './providers/index.js';
import { PROVIDER_IDS, PROVIDERS, parseProviderId } from './providers/catalog.js';
import type { ProviderId } from './providers/types.js';
import { createLineInput } from './ui/input-box.js';
import type { LineInput } from './ui/line-input.js';
import type { CompletionContext } from './ui/completion.js';
import { TerminalPrompter } from './ui/prompt.js';
import { createStyle, type Style } from './ui/style.js';
import { APP_NAME, VERSION } from './version.js';

export function helpText(): string {
  return `${APP_NAME} v${VERSION} — private, bring-your-own-key AI chat for the terminal

Usage
  keyhush                 Start chatting (runs guided setup on first use)
  keyhush chat            Start chatting
  keyhush "<prompt>"      One-shot: send one prompt and print the reply
  keyhush -- "<prompt>"   One-shot: send a prompt that starts with - or looks like a command
  keyhush ... | keyhush  One-shot: send piped text as the prompt
  keyhush serve           Phone chat page through this PC (this PC only by default)
  keyhush init            Guided setup: saved-key scan, choose provider, paste a key (hidden), pick a model
  keyhush init --skip-scan  Same setup, but skip the saved-key scan (also KEYHUSH_SKIP_KEY_SCAN=1)
  keyhush --skip-scan     Skip the first-run saved-key scan for this run
  keyhush --accessible    Start chatting in screen reader mode (works with chat, serve, init)
  keyhush login           Alias for init
  keyhush logout [name]   Remove a saved API key (default: active provider)
  keyhush --version       Show version
  keyhush --help          Show this help

Pipe / one-shot mode
  git diff | keyhush "review this"
  echo "explain this" | keyhush
  keyhush "summarise README.md"
  Piped stdin (if any) and the prompt are sent once. The reply streams to stdout,
  then keyhush exits. Exit codes: 0 success, 1 error, 2 nothing to send.
  Piped stdin is limited to 1 MB; larger input stops with a clear error.
  It uses the configured provider, key and model and never prompts for a key.
  If setup is missing it stops with a clear error.
  The spinner goes to stderr only when stdout is a terminal, so piped output is
  plain text. Project memory (KEYHUSH.md) is included and your spend cap applies.

Serve options
  keyhush serve --lan          Listen on your local network (off by default)
  keyhush serve --host <addr>  Bind one address (default 127.0.0.1)
  keyhush serve --port <n>     Port to listen on (default 7575)
  keyhush serve --accessible   Plain pairing message: no QR code, box or colour
  LAN mode uses plain HTTP and is not encrypted on Wi-Fi. Use a trusted Wi-Fi or
  Tailscale outside home. Never expose the port to the internet.

Project memory
  If KEYHUSH.md exists in this folder or a parent folder, keyhush reads it and
  adds it as context for chat and pipe mode. Use /memory and /memory init in chat.

Multi-model chat commands
  /compare [question]  Ask 2 models the same question (set pair: /compare a | b)
  /duo <task>          One model writes, a second checks (set pair: /duo writer | checker)
  /swarm <task>        3+ models answer in parallel; one merges. Shows the cost estimate first
  /undo                Remove your last message and reply from conversation history

Providers
  openai, anthropic, gemini, groq, openrouter, deepseek, mistral, xai, qwen,
  together, cerebras, perplexity, cohere, fireworks, deepinfra, novita,
  hyperbolic, sambanova, nvidia, zai, moonshot, minimax, siliconflow,
  ollama, lmstudio, llamacpp, custom
  Cloud providers need an API key. Ollama, LM Studio (http://localhost:1234/v1)
  and llama.cpp (http://localhost:8080/v1) run locally and need no key.

Environment
  KEYHUSH_<PROVIDER>_API_KEY   Provider key (wins over saved keys)
  OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY
  DEEPSEEK_API_KEY, MISTRAL_API_KEY, XAI_API_KEY, TOGETHER_API_KEY, CEREBRAS_API_KEY
  DASHSCOPE_API_KEY, PERPLEXITY_API_KEY, COHERE_API_KEY, FIREWORKS_API_KEY,
  DEEPINFRA_API_KEY, NOVITA_API_KEY, HYPERBOLIC_API_KEY, SAMBANOVA_API_KEY,
  NVIDIA_API_KEY, ZAI_API_KEY, MOONSHOT_API_KEY, MINIMAX_API_KEY,
  SILICONFLOW_API_KEY
  KEYHUSH_CUSTOM_API_KEY       Key for a custom endpoint (optional)
  KEYHUSH_SKIP_KEY_SCAN=1      Skip the saved-key scan on first run and in init
  KEYHUSH_CONFIG_DIR           Config folder (refused if it is inside a Git repo)
  KEYHUSH_ACCESSIBLE=1         Screen reader mode: plain text, no animation or redraws (0/off turns it off)
  NO_COLOR=1                   Turn off all colour and ANSI escapes
  TERM=dumb                    Skips spinners and uses plain line input

Accessibility
  keyhush --accessible         Screen reader mode: plain line-by-line text, no spinner or box drawing
  /a11y on | /a11y off         Inside chat: turn screen reader mode on or off, and save it
  /theme contrast              High contrast theme for dark and light terminals (/theme plain stays)
  Tab                          Complete slash commands and arguments
  Ctrl+C                       Stop a streaming reply and return to the prompt. At an empty prompt, exit.
  Ctrl+D                       Exit at an empty prompt

Inside chat, type /help for commands, including /compare, /duo, /swarm, /undo, /memory, /image and /cost.
Use /doctor for a short pass/fail check of keyhush, Node.js, your config and configured providers.
Use /a11y on, /a11y off, /theme contrast, or /theme plain for accessibility options in chat.
`;
}

function printError(style: Style, error: unknown, write: (text: string) => void): void {
  const info = describeError(error);
  write(`${style.red('error: ')}${formatErrorText(info)}\n`);
}

async function runInitWizard(paths: ConfigPaths, existing: Config | null, accessibleFlag = false, skipScan = false): Promise<boolean> {
  const accessible = resolveAccessible(existing, process.env, accessibleFlag).enabled;
  const style = createStyle(process.stdout, process.env, existing ? getTheme(existing) : 'hush', { accessible });
  const prompter = new TerminalPrompter(process.stdin, process.stdout, style);
  const keys = createKeyStore(paths, { env: process.env });
  const providers = createProviders();
  return runInit(
    {
      existing,
      paths,
      keys,
      providers,
      style,
      env: process.env,
      checkOllama: () => checkOllama(fetch),
      skipKeyScan: skipScan,
    },
    prompter,
  );
}

/**
 * Load config for the setup wizard. A corrupt config file must not block the
 * recovery command it recommends: warn, then let setup start with fresh settings.
 */
export async function recoverConfigForInit(
  paths: ConfigPaths,
): Promise<{ existing: Config | null; warning?: string }> {
  try {
    return { existing: await loadConfig(paths) };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return { existing: null, warning: formatErrorText(describeError(error)) };
  }
}

async function runInitCommand(accessibleFlag = false, skipScan = false): Promise<number> {
  const paths = await resolveConfigPaths();
  const recovered = await recoverConfigForInit(paths);
  if (recovered.warning) {
    process.stderr.write(`warning: ${recovered.warning} Starting setup with fresh settings.\n`);
  }
  const ok = await runInitWizard(paths, recovered.existing, accessibleFlag, skipScan);
  return ok ? 0 : 1;
}

function completionFor(config: Config): CompletionContext {
  const targets: string[] = [];
  const add = (provider: ProviderId, model: string | null): void => {
    if (!model) return;
    const label = formatModelTarget({ provider, model });
    if (!targets.includes(label)) targets.push(label);
  };
  add(config.provider, getActiveModel(config));
  for (const target of configuredTargets(config)) add(target.provider, target.model);
  return { targets };
}

async function runLogoutCommand(arg: string | undefined): Promise<number> {
  const paths = await resolveConfigPaths();

  let provider: ProviderId;
  if (arg) {
    // Do not read config here: logout must work even when config.json is corrupt.
    const parsed = parseProviderId(arg);
    if (!parsed) {
      process.stderr.write(`error: unknown provider: ${arg}. Choose one of: ${PROVIDER_IDS.join(', ')}.\n`);
      return 2;
    }
    provider = parsed;
  } else {
    const config = await loadConfig(paths);
    if (!config) {
      process.stderr.write('error: no provider is configured. Run `keyhush logout <provider>` or `keyhush init` first.\n');
      return 1;
    }
    provider = config.provider;
  }

  const meta = PROVIDERS[provider];
  if (!meta.requiresKey && !meta.keyOptional) {
    process.stdout.write(`${meta.label} does not use an API key.\n`);
    return 0;
  }

  const keys = createKeyStore(paths, { env: process.env });
  const removed = await keys.delete(provider);
  if (removed) {
    process.stdout.write(`Removed the saved ${meta.label} API key from the OS keychain and the fallback file.\n`);
  } else {
    process.stdout.write(`No saved ${meta.label} API key was found.\n`);
  }

  const override = keys.envOverride(provider);
  if (override) {
    process.stdout.write(`Note: environment variable ${override.name} is still set. Unset it in your shell to remove that key too.\n`);
  }
  return 0;
}

async function runChatCommand(accessibleFlag = false, skipScan = false): Promise<number> {
  const paths = await resolveConfigPaths();
  let config: Config | null = await loadConfig(paths);

  if (!config) {
    if (!(process.stdin.isTTY && process.stdout.isTTY)) {
      process.stderr.write('No provider is configured yet. Run `keyhush init` in a terminal, then try again.\n');
      return 1;
    }
    const ok = await runInitWizard(paths, null, accessibleFlag, skipScan);
    if (!ok) return 1;
    config = await loadConfig(paths);
    if (!config) {
      process.stderr.write('No configuration was saved. Run `keyhush init` to try again.\n');
      return 1;
    }
  }

  const resolution = resolveAccessible(config, process.env, accessibleFlag);
  const accessible = resolution.enabled;
  const style = createStyle(process.stdout, process.env, getTheme(config), { accessible });
  const keys = createKeyStore(paths, { env: process.env });
  const providers = createProviders();

  // First-run masked key scan: show saved keys once, then remember it.
  // Skipping it (flag or env) marks it as handled so it does not repeat.
  if (needsKeyScan(config)) {
    if (!shouldSkipKeyScan(process.env, skipScan)) {
      const scan = await scanSavedKeys(keys);
      for (const line of formatKeyScan(scan, style)) process.stdout.write(`${line}\n`);
      process.stdout.write('\n');
    }
    const marked = withKeyScanShown(config, true);
    try {
      await saveConfig(paths, marked);
      config = marked;
    } catch {
      // Do not block chat if the config cannot be saved; the scan can show again.
    }
  }

  const input: LineInput = createLineInput(process.stdin, process.stdout, style, process.env, {
    accessible,
    completion: completionFor(config),
  });

  await runChat({
    config,
    keys,
    providers,
    saveConfig: (next) => saveConfig(paths, next),
    input,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    style,
    columns: process.stdout.columns,
    checkOllama: () => checkOllama(fetch),
    accessibleForced: resolution.forced,
    recreateInput: ({ accessible: nextAccessible, style: nextStyle, completion }) =>
      createLineInput(process.stdin, process.stdout, nextStyle, process.env, {
        accessible: nextAccessible,
        completion,
      }),
  });
  return 0;
}

export interface ParsedCliArgs {
  accessible: boolean;
  skipScan: boolean;
  args: string[];
  /** Arguments after an end-of-options `--`, or null when no separator was given. */
  afterSeparator: string[] | null;
}

/** Split global flags, command arguments and prompt text around an end-of-options `--`. */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const raw = [...argv];
  const separator = raw.indexOf('--');
  const head = separator === -1 ? raw : raw.slice(0, separator);
  const afterSeparator = separator === -1 ? null : raw.slice(separator + 1);
  const accessible = head.includes('--accessible');
  const skipScan = head.includes('--skip-scan');
  return {
    accessible,
    skipScan,
    args: head.filter((arg) => arg !== '--accessible' && arg !== '--skip-scan'),
    afterSeparator,
  };
}

/** Parse argv and run one command. Returns the process exit code. */
export async function runCli(argv: readonly string[]): Promise<number> {
  const parsed = parseCliArgs(argv);
  const accessibleFlag = parsed.accessible;
  const skipScanFlag = parsed.skipScan;
  const args = parsed.args;
  const afterSeparator = parsed.afterSeparator;
  const first = args[0];

  // Version and help only count as the first argument, never inside prompt text.
  if (first === '--version' || first === '-v' || first === 'version') {
    process.stdout.write(`${APP_NAME} ${VERSION}\n`);
    return 0;
  }
  if (first === '--help' || first === '-h' || first === 'help') {
    process.stdout.write(helpText());
    return 0;
  }

  try {
    // No arguments: chat in a terminal, one-shot from piped stdin.
    if (first === undefined) {
      if (afterSeparator !== null) {
        return await runPipeCommand(afterSeparator.join(' '), { accessible: accessibleFlag });
      }
      if (process.stdin.isTTY) return await runChatCommand(accessibleFlag, skipScanFlag);
      return await runPipeCommand('', { accessible: accessibleFlag });
    }
    if (first.startsWith('-')) {
      process.stderr.write(
        `error: unknown option: ${first}. Run \`keyhush --help\` to see valid options.\n\n${helpText()}`,
      );
      return 2;
    }

    const command = first.toLowerCase();
    switch (command) {
      case 'chat':
        return await runChatCommand(accessibleFlag, skipScanFlag);
      case 'serve':
        return await runServeCommand(args.slice(1), { accessible: accessibleFlag });
      case 'init':
      case 'login':
        return await runInitCommand(accessibleFlag, skipScanFlag);
      case 'logout':
      case 'forget':
        return await runLogoutCommand(args[1]);
      default: {
        // Anything else is a one-shot prompt: `keyhush "review this"`.
        // All arguments after `--` are prompt text, even flags or command words.
        const promptArgs = afterSeparator !== null ? [...args, ...afterSeparator] : args;
        return await runPipeCommand(promptArgs.join(' '), { accessible: accessibleFlag });
      }
    }
  } catch (error) {
    const accessible = resolveAccessible(null, process.env, accessibleFlag).enabled;
    const style = createStyle(process.stderr, process.env, 'hush', { accessible });
    printError(style, error, (text) => process.stderr.write(text));
    return 1;
  }
}
