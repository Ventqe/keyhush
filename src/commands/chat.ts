import {
  canSelectProvider,
  getActiveModel,
  getCostCap,
  getTheme,
  withCostCap,
  withModel,
  withProvider,
  withTheme,
  type Config,
} from '../config/config.js';
import type { KeyStore, ResolvedKey } from '../config/key-store.js';
import {
  SessionCostTracker,
  checkRequestAgainstCap,
  estimateCost,
  estimateRequest,
  estimateTokens,
  formatAmount,
  parseCapAmount,
  type TokenUsage,
} from '../cost/cost.js';
import { lookupPrice, type Currency } from '../cost/pricing.js';
import { ProviderError, describeError, isAbortError } from '../errors.js';
import {
  formatImageSize,
  imageNotSupportedError,
  loadImageAttachment,
  providerSupportsImages,
  type LoadedImage,
} from '../image.js';
import { createMemoryStarter, injectMemory, loadProjectMemory, type ProjectMemory } from '../memory.js';
import { OLLAMA_BASE_URL, PROVIDER_IDS, PROVIDERS, baseUrlForProvider, parseProviderId } from '../providers/catalog.js';
import { checkOllama, type OllamaStatus } from '../providers/ollama.js';
import type { ChatMessage, ModelInfo, Providers, ProviderId } from '../providers/types.js';
import { redactText } from '../security/secrets.js';
import { renderBanner } from '../ui/banner.js';
import type { LineInput } from '../ui/line-input.js';
import { MarkdownStream } from '../ui/markdown.js';
import { Spinner } from '../ui/spinner.js';
import { THEME_NAMES, THEMES, parseThemeName, type Style } from '../ui/style.js';

export interface ChatDeps {
  config: Config;
  keys: Pick<KeyStore, 'get'>;
  providers: Providers;
  saveConfig: (config: Config) => Promise<void>;
  input: LineInput;
  out: (text: string) => void;
  err: (text: string) => void;
  style: Style;
  columns?: number;
  cwd?: string;
  checkOllama?: () => Promise<OllamaStatus>;
}

function sourceLabel(info: ResolvedKey): string {
  if (info.source === 'env') return `environment variable ${info.envVar ?? 'variable'}`;
  if (info.source === 'keychain') return 'OS keychain';
  return 'owner-only file fallback';
}

const HELP_TEXT = [
  'Commands',
  '  /help              Show this help',
  '  /model [id]        Show or set the model for this provider',
  '  /models [all]      List available models (OpenRouter: free models by default)',
  '  /provider [name]   Show or switch provider',
  '  /status            Show provider, model, masked key, endpoint, memory and history size',
  '  /theme [name]      Show or change the colour theme (hush, dark, light, plain)',
  '  /memory [init]     Show project memory (KEYHUSH.md) or create a starter file',
  '  /image <path>      Attach a local image to your next message (vision models)',
  '  /cost [cap <amt>]  Show session token usage and estimated cost, or set a spend cap',
  '  /clear             Clear the conversation and any attached image',
  '  /exit              Quit (alias: /quit)',
  '',
  'Tips',
  '  Ctrl+C stops a streaming reply. Ctrl+C again (or Ctrl+D) exits.',
  '  Keys are never printed in full. /status shows a masked key only.',
  '  /cost cap 0.50 sets a cap in the provider currency; /cost cap off removes it.',
].join('\n');

class ChatSession {
  private config: Config;
  private readonly keys: Pick<KeyStore, 'get'>;
  private readonly providers: Providers;
  private readonly saveConfig: (config: Config) => Promise<void>;
  private readonly input: LineInput;
  private readonly out: (text: string) => void;
  private readonly err: (text: string) => void;
  private style: Style;
  private readonly interactive: boolean;
  private readonly cwd: string;
  private readonly history: ChatMessage[] = [];
  private readonly costTracker = new SessionCostTracker();
  private readonly capUnknownWarned = new Set<string>();
  private pendingImage: LoadedImage | null = null;
  private activeAbort: AbortController | null = null;

  constructor(private readonly deps: ChatDeps) {
    this.config = deps.config;
    this.keys = deps.keys;
    this.providers = deps.providers;
    this.saveConfig = deps.saveConfig;
    this.input = deps.input;
    this.out = deps.out;
    this.err = deps.err;
    this.style = deps.style;
    this.interactive = deps.input.interactive;
    this.cwd = deps.cwd ?? process.cwd();
  }

  async run(): Promise<void> {
    this.input.onInterrupt(() => {
      if (this.activeAbort) this.activeAbort.abort();
      else this.input.close();
    });

    if (this.interactive) {
      await this.printBanner();
      if (this.config.provider === 'ollama') await this.warnIfOllamaStopped();
    }

    for (;;) {
      const line = await this.input.next(this.interactive ? this.promptLabel() : undefined);
      if (line === null) break;
      const text = line.trim();
      if (!text) continue;
      if (!this.interactive) this.out(`${this.style.cyan('you › ')}${text}\n`);

      if (text.startsWith('/')) {
        const shouldExit = await this.handleCommand(text);
        if (shouldExit) break;
        continue;
      }
      await this.sendMessage(text);
    }

    this.input.close();
    if (this.interactive) this.out(`\n${this.style.dim('Bye.')}\n`);
  }

  private promptLabel(): string {
    return this.style.teal(this.style.bold('you › '));
  }

  private aiLabel(): string {
    return this.style.teal(this.style.bold('ai › '));
  }

  private async printBanner(): Promise<void> {
    const model = getActiveModel(this.config) ?? null;
    this.out(
      renderBanner(this.style, {
        provider: this.config.provider,
        model,
        width: this.deps.columns ?? 80,
      }),
    );
  }

  private async getOllamaStatus(): Promise<OllamaStatus> {
    try {
      return this.deps.checkOllama ? await this.deps.checkOllama() : await checkOllama();
    } catch {
      return { running: false };
    }
  }

  private async warnIfOllamaStopped(): Promise<void> {
    const status = await this.getOllamaStatus();
    if (status.running) return;
    this.out(`${this.style.yellow('!')} Ollama is not running at ${OLLAMA_BASE_URL}.\n`);
    this.out(`  Start it with \`ollama serve\`, then try again. Install: https://ollama.com/download\n\n`);
  }

  private errorLine(message: string, hint?: string): void {
    this.err(`${this.style.red('error: ')}${redactText(message)}\n`);
    if (hint) this.err(`${this.style.dim(`  ${redactText(hint)}`)}\n`);
  }

  private printError(error: unknown): void {
    const info = describeError(error);
    this.errorLine(info.message, info.hint);
  }

  private async persist(next: Config): Promise<boolean> {
    try {
      await this.saveConfig(next);
      this.config = next;
      return true;
    } catch (error) {
      this.printError(error);
      return false;
    }
  }

  private formatCapValue(amount: number): string {
    return Number.isInteger(amount * 100) ? amount.toFixed(2) : String(amount);
  }

  private async sendMessage(text: string): Promise<void> {
    const providerId = this.config.provider;
    const meta = PROVIDERS[providerId];
    const model = getActiveModel(this.config);

    if (!model) {
      this.errorLine('No model is selected for this provider.', 'Run `keyhush init` to pick one.');
      return;
    }
    if (providerId === 'custom' && !this.config.customBaseUrl) {
      this.errorLine('No custom endpoint is configured.', 'Run `keyhush init` and choose Custom endpoint.');
      return;
    }

    let keyInfo: ResolvedKey | null;
    try {
      keyInfo = await this.keys.get(providerId);
    } catch (error) {
      this.printError(error);
      return;
    }
    if (meta.requiresKey && !keyInfo) {
      this.errorLine(
        `No API key found for ${meta.label}.`,
        `Run \`keyhush init\` to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`,
      );
      return;
    }

    if (this.pendingImage && !providerSupportsImages(providerId)) {
      this.errorLine(
        imageNotSupportedError(providerId),
        'Switch provider with /provider, or use /clear to remove the image.',
      );
      return;
    }

    let memory: ProjectMemory | null = null;
    try {
      memory = await loadProjectMemory(this.cwd);
    } catch (error) {
      this.printError(error);
    }

    const userMessage: ChatMessage = {
      role: 'user',
      content: text,
      ...(this.pendingImage ? { images: [this.pendingImage.image] } : {}),
    };
    const pending: ChatMessage[] = [...this.history, userMessage];
    const requestMessages = injectMemory(pending, memory);

    const estimate = estimateRequest(providerId, model, requestMessages);
    const cap = getCostCap(this.config, providerId);
    const check = checkRequestAgainstCap({
      cap,
      spent: this.costTracker.spentIn(estimate.currency),
      estimate,
    });
    if (!estimate.known && cap !== undefined) {
      const warningKey = `${providerId}:${model}`;
      if (!this.capUnknownWarned.has(warningKey)) {
        this.capUnknownWarned.add(warningKey);
        this.err(
          `${this.style.dim(`note: pricing for ${model} is unknown, so the spend cap cannot be checked.`)}\n`,
        );
      }
    }
    if (check.checked && !check.ok) {
      const currency = check.currency ?? estimate.currency;
      const estimateText = formatAmount(estimate.amount ?? 0, currency);
      const capText = `${this.formatCapValue(cap ?? 0)} ${currency}`;
      const spentText = formatAmount(check.spent ?? 0, currency);
      const projectedText = check.projected !== undefined ? formatAmount(check.projected, currency) : '';
      const message = `Estimated cost ${estimateText} would pass your spend cap of ${capText} (spent ${spentText} this session${projectedText ? `, projected ${projectedText}` : ''}).`;
      if (!this.interactive) {
        this.errorLine(
          `${message} The request was stopped to stay under the cap.`,
          'Use /cost cap <amount> or /cost cap off to change it.',
        );
        return;
      }
      this.out(`${this.style.yellow(`${message} Continue anyway? [y/N] `)}\n`);
      let answer: string | null = null;
      try {
        answer = await this.input.next();
      } catch {
        answer = null;
      }
      const yes = (answer ?? '').trim().toLowerCase();
      if (yes !== 'y' && yes !== 'yes') {
        this.out('Request stopped. Nothing was sent.\n');
        return;
      }
    }

    const abort = new AbortController();
    this.activeAbort = abort;
    const baseUrl = providerId === 'custom' ? this.config.customBaseUrl : undefined;
    const spinnerEnabled = this.interactive && this.style.enabled;
    const spinner = new Spinner({ out: this.out, enabled: spinnerEnabled, style: this.style });
    const stream = new MarkdownStream(this.style);
    let labelWritten = false;
    const writeLabel = (): void => {
      if (labelWritten) return;
      labelWritten = true;
      spinner.stop();
      this.out(this.aiLabel());
    };
    if (!spinnerEnabled) writeLabel();
    else spinner.start();

    let reply = '';
    const providerUsage: { promptTokens?: number; completionTokens?: number } = {};
    try {
      await this.providers[providerId].chat(
        {
          model,
          apiKey: keyInfo?.secret,
          baseUrl,
          messages: requestMessages,
          signal: abort.signal,
          onUsage: (usage) => {
            if (
              typeof usage.promptTokens === 'number' &&
              Number.isFinite(usage.promptTokens) &&
              usage.promptTokens >= 0
            ) {
              providerUsage.promptTokens = usage.promptTokens;
            }
            if (
              typeof usage.completionTokens === 'number' &&
              Number.isFinite(usage.completionTokens) &&
              usage.completionTokens >= 0
            ) {
              providerUsage.completionTokens = usage.completionTokens;
            }
          },
        },
        (delta) => {
          if (!delta) return;
          writeLabel();
          reply += delta;
          const ready = stream.write(delta);
          if (ready) this.out(ready);
        },
      );
      if (!reply) {
        throw new ProviderError('The provider returned an empty reply.', {
          kind: 'empty',
          hint: 'Try again, or pick another model with /models.',
        });
      }
      spinner.stop();
      const tail = stream.flush();
      if (tail) this.out(tail);
      this.out('\n\n');
      // Add the turn only after it completes. A failed or stopped turn is not kept.
      const promptTokens = providerUsage.promptTokens ?? estimate.inputTokens;
      const completionTokens = providerUsage.completionTokens ?? estimateTokens(reply);
      const usage: TokenUsage = {
        promptTokens,
        completionTokens,
        estimated: providerUsage.promptTokens === undefined || providerUsage.completionTokens === undefined,
      };
      this.costTracker.record(usage, estimateCost(providerId, model, promptTokens, completionTokens));
      this.history.push(userMessage, { role: 'assistant', content: reply });
      this.pendingImage = null;
    } catch (error) {
      spinner.stop();
      const tail = stream.flush();
      if (tail) this.out(tail);
      this.out('\n');
      if (isAbortError(error) || (error instanceof ProviderError && error.kind === 'aborted')) {
        this.out(`${this.style.yellow('Stopped.')} ${this.style.dim('Your message was not added to the conversation.')}\n`);
      } else {
        this.printError(error);
        if (reply) this.out(`${this.style.dim('  (The partial reply was discarded.)')}\n`);
      }
    } finally {
      spinner.stop();
      this.activeAbort = null;
    }
  }

  private async handleCommand(text: string): Promise<boolean> {
    const match = /^\/([A-Za-z][A-Za-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(text);
    if (!match) {
      this.errorLine(`Unknown command: ${text.split(/\s+/)[0] ?? text}`);
      return false;
    }
    const command = (match[1] ?? '').toLowerCase();
    const arg = (match[2] ?? '').trim();

    switch (command) {
      case 'help':
        this.out(`${this.style.bold('keyhush commands')}\n${HELP_TEXT}\n`);
        return false;
      case 'exit':
      case 'quit':
        return true;
      case 'clear': {
        const hadImage = this.pendingImage !== null;
        this.history.length = 0;
        this.pendingImage = null;
        this.out(
          `${this.style.green('Conversation cleared.')}${hadImage ? ' Attached image removed.' : ''}\n`,
        );
        return false;
      }
      case 'model':
        await this.commandModel(arg);
        return false;
      case 'models':
        await this.commandModels(arg);
        return false;
      case 'provider':
        await this.commandProvider(arg);
        return false;
      case 'status':
        await this.commandStatus();
        return false;
      case 'theme':
        await this.commandTheme(arg);
        return false;
      case 'memory':
        await this.commandMemory(arg);
        return false;
      case 'image':
        await this.commandImage(arg);
        return false;
      case 'cost':
        await this.commandCost(arg);
        return false;
      default:
        this.errorLine(`Unknown command: /${command}`, 'Type /help to see available commands.');
        return false;
    }
  }

  private async commandModel(arg: string): Promise<void> {
    const meta = PROVIDERS[this.config.provider];
    const current = getActiveModel(this.config);
    if (!arg) {
      this.out(`model     ${current ?? '(none)'}\n`);
      this.out(`provider  ${meta.label}\n`);
      this.out(`${this.style.dim('Use /model <id> to change it, or /models to list available models.')}\n`);
      return;
    }

    let next: Config;
    try {
      next = withModel(this.config, arg);
    } catch (error) {
      this.printError(error);
      return;
    }
    if (!(await this.persist(next))) return;
    this.out(`${this.style.green('Model set to')} ${next.models[next.provider] ?? arg} ${this.style.dim(`(${meta.label})`)}. ${this.style.dim('History kept.')}\n`);
  }

  private async commandProvider(arg: string): Promise<void> {
    if (!arg) {
      await this.listProviders();
      return;
    }

    const target = parseProviderId(arg);
    if (!target) {
      this.errorLine(`Unknown provider: ${arg}`, `Choose one of: ${PROVIDER_IDS.join(', ')}.`);
      return;
    }
    if (target === this.config.provider) {
      this.out(`Already using ${PROVIDERS[target].label} (model: ${getActiveModel(this.config) ?? 'none'}).\n`);
      return;
    }

    let ollamaModel: string | undefined;
    if (target === 'ollama') {
      const status = await this.getOllamaStatus();
      if (!status.running) {
        this.errorLine(`Ollama is not running at ${OLLAMA_BASE_URL}.`, 'Start it with `ollama serve`, then try /provider ollama again. Install: https://ollama.com/download');
        return;
      }
      if (!this.config.models.ollama) {
        // First switch to Ollama: pick an installed model automatically.
        let listed: ModelInfo[];
        try {
          listed = await this.providers.ollama.listModels();
        } catch (error) {
          this.printError(error);
          return;
        }
        if (listed.length === 0) {
          this.errorLine('Ollama is running, but it has no models installed.', 'Add one first, for example: ollama pull gemma4');
          return;
        }
        const ids = listed.map((model) => model.id).sort((a, b) => a.localeCompare(b));
        ollamaModel = ids.includes('gemma4') ? 'gemma4' : ids[0];
        this.out(`${this.style.dim(`Using local model ${ollamaModel}.`)} \n`);
      }
    }

    const candidate = ollamaModel
      ? { ...this.config, models: { ...this.config.models, ollama: ollamaModel } }
      : this.config;
    const allowed = canSelectProvider(candidate, target);
    if (!allowed.ok) {
      this.errorLine(allowed.reason ?? `Cannot select ${PROVIDERS[target].label}.`);
      return;
    }

    const next = withProvider(this.config, target, ollamaModel);
    if (!(await this.persist(next))) return;

    const meta = PROVIDERS[target];
    const switchedModel = getActiveModel(next) ?? '(none)';
    this.out(`${this.style.green('Switched to')} ${meta.label} ${this.style.dim(`(model: ${switchedModel})`)}. ${this.style.dim('History kept.')}\n`);

    if (meta.requiresKey) {
      try {
        const info = await this.keys.get(target);
        if (!info) {
          this.out(`${this.style.yellow('note:')} no API key found for ${meta.label}. Run \`keyhush init\` to add one, or set ${meta.apiKeyEnvVars.join(' or ')}.\n`);
        }
      } catch (error) {
        this.printError(error);
      }
    }
  }

  private async listProviders(): Promise<void> {
    this.out(`${this.style.bold('Providers')}\n`);
    for (const id of PROVIDER_IDS) {
      const meta = PROVIDERS[id];
      const active = id === this.config.provider;
      const model = this.config.models[id] ?? meta.defaultModel ?? '(no model)';
      let keyText: string;
      if (id === 'ollama') {
        keyText = 'no key needed';
      } else {
        try {
          const info = await this.keys.get(id);
          keyText = info
            ? `${info.secret.toString()} (${sourceLabel(info)})`
            : meta.keyOptional
              ? 'no key (optional)'
              : 'no key';
        } catch (error) {
          keyText = `unavailable (${describeError(error).message})`;
        }
      }
      const marker = active ? this.style.green('*') : ' ';
      const label = meta.label.padEnd(18);
      this.out(
        `${marker} ${label} ${this.style.dim('model:')} ${model.padEnd(26)} ${this.style.dim('key:')} ${redactText(keyText)}\n`,
      );
    }
    this.out(`${this.style.dim('Use /provider <name> to switch.')}\n`);
  }

  private async commandStatus(): Promise<void> {
    const id = this.config.provider;
    const meta = PROVIDERS[id];
    const model = getActiveModel(this.config) ?? '(none)';
    const endpoint = baseUrlForProvider(id, this.config.customBaseUrl) ?? '(not set)';
    let keyText: string;

    if (id === 'ollama') {
      keyText = 'no key needed';
    } else {
      try {
        const info = await this.keys.get(id);
        keyText = info
          ? `${info.secret.toString()} (${sourceLabel(info)})`
          : meta.keyOptional
            ? 'no key (optional)'
            : `not set (run keyhush init or set ${meta.apiKeyEnvVars.join(' or ')})`;
      } catch (error) {
        keyText = `unavailable (${describeError(error).message})`;
      }
    }

    let memoryText = 'none';
    try {
      const memory = await loadProjectMemory(this.cwd);
      if (memory) memoryText = `${memory.displayPath} (${memory.bytes} bytes${memory.truncated ? ', truncated' : ''})`;
    } catch {
      memoryText = 'unavailable';
    }

    const turns = this.history.length / 2;
    this.out(`${this.style.bold('Status')}\n`);
    this.out(`  provider  ${meta.label}\n`);
    this.out(`  model     ${model}\n`);
    this.out(`  theme     ${getTheme(this.config)}\n`);
    this.out(`  key       ${redactText(keyText)}\n`);
    this.out(`  endpoint  ${endpoint}\n`);
    this.out(`  memory    ${memoryText}\n`);
    if (this.pendingImage) {
      this.out(`  image     ${this.pendingImage.name} (${formatImageSize(this.pendingImage.bytes)})\n`);
    }
    this.out(`  history   ${this.history.length} messages (${turns} turns)\n`);

    if (id === 'ollama') {
      const status = await this.getOllamaStatus();
      if (status.running) {
        this.out(`  ollama    ${this.style.green('running')}${status.version ? ` (version ${status.version})` : ''}\n`);
      } else {
        this.out(`  ollama    ${this.style.red('NOT RUNNING')} at ${OLLAMA_BASE_URL}\n`);
        this.out(`${this.style.dim('            Start it with `ollama serve`.')}\n`);
      }
    }
  }

  private async commandTheme(arg: string): Promise<void> {
    const current = getTheme(this.config);
    if (!arg) {
      this.out(`${this.style.bold('Themes')}\n`);
      for (const name of THEME_NAMES) {
        const info = THEMES[name];
        const marker = name === current ? this.style.teal('*') : ' ';
        const suffix = name === current ? ` ${this.style.dim('(current)')}` : '';
        this.out(`  ${marker} ${name.padEnd(6)} ${this.style.dim(info.description)}${suffix}\n`);
      }
      this.out(`${this.style.dim('Use /theme <name> to change it. The choice is saved in your config.')}\n`);
      return;
    }

    const parsed = parseThemeName(arg);
    if (!parsed) {
      this.errorLine(`Unknown theme: ${arg}`, `Choose one of: ${THEME_NAMES.join(', ')}.`);
      return;
    }
    if (parsed === current) {
      this.out(`Already using the ${parsed} theme.\n`);
      return;
    }

    const next = withTheme(this.config, parsed);
    if (!(await this.persist(next))) return;
    this.style = this.style.withTheme(parsed);
    this.out(`${this.style.green('Theme set to')} ${THEMES[parsed].label} ${this.style.dim(`(${parsed})`)}.\n`);
  }

  private async commandMemory(arg: string): Promise<void> {
    const option = arg.trim().toLowerCase();
    if (!option) {
      try {
        const memory = await loadProjectMemory(this.cwd);
        if (!memory) {
          this.out('No KEYHUSH.md found in this folder or its parents.\n');
          this.out(`${this.style.dim('Use /memory init to create a starter file.')}\n`);
          return;
        }
        this.out(
          `Memory: ${memory.displayPath} (${memory.bytes} bytes${memory.truncated ? ', truncated' : ''})\n`,
        );
        this.out(
          `${this.style.dim('It is added as context for each message. Keep secrets out of it.')}\n`,
        );
      } catch (error) {
        this.printError(error);
      }
      return;
    }
    if (option === 'init') {
      try {
        const result = await createMemoryStarter(this.cwd);
        if (result.created) {
          this.out(`${this.style.green('Created KEYHUSH.md')} (${result.displayPath}).\n`);
          this.out(
            `${this.style.dim('It will be used as context for your next message. Edit it and keep secrets out of it.')}\n`,
          );
        } else {
          this.out(`KEYHUSH.md already exists: ${result.displayPath}\n`);
          this.out(`${this.style.dim('Edit that file to change it.')}\n`);
        }
      } catch (error) {
        this.printError(error);
      }
      return;
    }
    this.errorLine(
      `Unknown /memory option: ${arg}`,
      'Use /memory to see the loaded file, or /memory init to create a starter KEYHUSH.md.',
    );
  }

  private async commandImage(arg: string): Promise<void> {
    if (!arg) {
      if (this.pendingImage) {
        this.out(
          `Attached: ${this.pendingImage.name} (${formatImageSize(this.pendingImage.bytes)}, ${this.pendingImage.mimeType}). It will be sent with your next message. Use /clear to remove it.\n`,
        );
      } else {
        this.out('No image attached. Use /image <path> to attach a PNG, JPEG, GIF or WebP image.\n');
      }
      return;
    }
    if (!providerSupportsImages(this.config.provider)) {
      this.errorLine(
        imageNotSupportedError(this.config.provider),
        'Switch provider with /provider, or send a text-only message.',
      );
      return;
    }
    let rawPath = arg.trim();
    if (
      rawPath.length >= 2 &&
      ((rawPath.startsWith('"') && rawPath.endsWith('"')) || (rawPath.startsWith("'") && rawPath.endsWith("'")))
    ) {
      rawPath = rawPath.slice(1, -1);
    }
    try {
      const loaded = await loadImageAttachment(rawPath, this.cwd);
      this.pendingImage = loaded;
      this.out(
        `${this.style.green('Attached image:')} ${loaded.name} (${formatImageSize(loaded.bytes)}, ${loaded.mimeType}). ${this.style.dim('It will be sent with your next message. Use /clear to remove it.')}\n`,
      );
    } catch (error) {
      this.printError(error);
    }
  }

  private async commandCost(arg: string): Promise<void> {
    const parts = arg.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      this.printCostSummary();
      return;
    }
    const sub = (parts[0] ?? '').toLowerCase();
    if (sub !== 'cap') {
      this.errorLine(
        `Unknown /cost option: ${parts[0] ?? ''}`,
        'Use /cost to see session usage, or /cost cap <amount> to set a spend cap.',
      );
      return;
    }

    const providerId = this.config.provider;
    const meta = PROVIDERS[providerId];
    const model = getActiveModel(this.config) ?? '';
    const currency: Currency = lookupPrice(providerId, model).currency;
    const capValue = parts.slice(1).join(' ').trim();
    if (!capValue) {
      const current = getCostCap(this.config, providerId);
      if (current === undefined) this.out(`Spend cap: none for ${meta.label}.\n`);
      else this.out(`Spend cap: ${this.formatCapValue(current)} ${currency} for ${meta.label}.\n`);
      this.out(`${this.style.dim(`Use /cost cap <amount> (plain number, ${currency}) or /cost cap off.`)}\n`);
      return;
    }

    const lowered = capValue.toLowerCase();
    if (lowered === 'off' || /^0+(?:\.0+)?$/.test(lowered)) {
      const had = getCostCap(this.config, providerId) !== undefined;
      const next = withCostCap(this.config, providerId, undefined);
      if (!(await this.persist(next))) return;
      this.out(
        `${this.style.green('Spend cap removed')} for ${meta.label}.${had ? '' : ' (There was no cap set.)'}\n`,
      );
      return;
    }

    const amount = parseCapAmount(capValue);
    if (amount === null) {
      this.errorLine(
        'That is not a valid cap amount.',
        `Use a plain number such as /cost cap 0.50. The cap is in ${currency}.`,
      );
      return;
    }
    const next = withCostCap(this.config, providerId, amount);
    if (!(await this.persist(next))) return;
    this.out(`${this.style.green('Spend cap set to')} ${this.formatCapValue(amount)} ${currency} for ${meta.label}.\n`);
  }

  private printCostSummary(): void {
    const totals = this.costTracker.getTotals();
    const providerId = this.config.provider;
    const meta = PROVIDERS[providerId];
    const model = getActiveModel(this.config) ?? '';
    const price = lookupPrice(providerId, model);
    const currency: Currency = price.currency;
    const cap = getCostCap(this.config, providerId);

    this.out(`${this.style.bold('Cost')} ${this.style.dim('(estimates)')}\n`);
    if (totals.requests === 0) {
      this.out('  No requests yet this session.\n');
    } else {
      this.out(`  requests  ${totals.requests}\n`);
      this.out(
        `  tokens    ${totals.totalTokens} total (${totals.promptTokens} in, ${totals.completionTokens} out)${totals.anyEstimatedUsage ? ` ${this.style.dim('(estimated from text)')}` : ''}\n`,
      );
      const entries = Object.entries(totals.costByCurrency) as Array<[Currency, number]>;
      for (const [cur, amount] of entries) {
        this.out(`  cost      ${formatAmount(amount, cur)} ${this.style.dim('(estimate from the pricing table)')}\n`);
      }
      if (entries.length === 0 && totals.unknownCostRequests === 0) {
        this.out(`  cost      ${formatAmount(0, currency)} ${this.style.dim('(estimate from the pricing table)')}\n`);
      }
      if (totals.freeRequests > 0) {
        this.out(`  free      ${totals.freeRequests} request${totals.freeRequests === 1 ? '' : 's'} (free or local)\n`);
      }
      if (totals.unknownCostRequests > 0) {
        this.out(
          `  cost      unknown for ${totals.unknownCostRequests} request${totals.unknownCostRequests === 1 ? '' : 's'} ${this.style.dim('(no price in the pricing table for this model)')}\n`,
        );
      }
    }
    if (!price.known) {
      this.out(
        `${this.style.dim(`Pricing for ${model || 'this model'} is unknown, so cost is not estimated. Add it to the pricing table to get an estimate.`)}\n`,
      );
    }
    if (cap === undefined) {
      this.out(`  spend cap none ${this.style.dim(`(use /cost cap <amount> in ${currency} or /cost cap off)`)}\n`);
    } else {
      const spent = this.costTracker.spentIn(currency);
      const remaining = cap - spent;
      this.out(`  spend cap ${this.formatCapValue(cap)} ${currency} (${meta.label})\n`);
      if (remaining >= 0) {
        this.out(`  remaining ${formatAmount(remaining, currency)} ${this.style.dim('(session estimate)')}\n`);
      } else {
        this.out(`  ${this.style.yellow('over cap')} by ${formatAmount(-remaining, currency)}\n`);
      }
    }
  }

  private async commandModels(arg: string): Promise<void> {
    const showAll = arg.toLowerCase() === 'all';
    const id = this.config.provider;
    const meta = PROVIDERS[id];
    const baseUrl = id === 'custom' ? this.config.customBaseUrl : undefined;

    if (id === 'custom' && !baseUrl) {
      this.errorLine('No custom endpoint is configured.', 'Run `keyhush init` and choose Custom endpoint.');
      return;
    }

    let keyInfo: ResolvedKey | null = null;
    try {
      keyInfo = await this.keys.get(id);
    } catch (error) {
      this.printError(error);
      return;
    }
    if (meta.requiresKey && !keyInfo) {
      this.errorLine(`No API key found for ${meta.label}.`, `Run \`keyhush init\` to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`);
      return;
    }

    if (this.interactive) {
      this.out(
        this.style.dim(
          id === 'ollama' ? `Checking Ollama at ${OLLAMA_BASE_URL} ...` : `Fetching models from ${meta.label} ...`,
        ) + '\n',
      );
    }

    let models: ModelInfo[];
    try {
      models = await this.providers[id].listModels({ apiKey: keyInfo?.secret, baseUrl });
    } catch (error) {
      this.printError(error);
      return;
    }

    if (models.length === 0) {
      if (id === 'ollama') {
        this.out('Ollama is running, but it has no models installed.\n');
        this.out('Add one first, for example: ollama pull gemma4\n');
      } else if (id === 'openrouter' && !showAll) {
        this.out('OpenRouter did not list any free chat models right now. Use /models all to see every model.\n');
      } else {
        this.out('The provider returned no models.\n');
      }
      return;
    }

    if (id === 'openrouter') {
      const freeTotal = models.filter((model) => model.free).length;
      const candidates = (showAll ? [...models] : models.filter((model) => model.free)).sort(
        (a, b) => Number(Boolean(b.free)) - Number(Boolean(a.free)) || a.id.localeCompare(b.id),
      );

      if (candidates.length === 0) {
        this.out('OpenRouter did not list any free chat models right now. Use /models all to see every model.\n');
        return;
      }

      const limit = showAll ? 60 : 40;
      const header = showAll
        ? `OpenRouter chat models (${models.length} total):`
        : `OpenRouter free chat models (${freeTotal} free of ${models.length} chat models):`;
      this.out(`${this.style.bold(header)}\n`);
      for (const model of candidates.slice(0, limit)) {
        const tag = model.free ? this.style.green('[free]') : this.style.dim('[paid]');
        const label = model.label ? `  ${this.style.dim(`— ${model.label}`)}` : '';
        this.out(`  ${tag} ${model.id}${label}\n`);
      }
      if (candidates.length > limit) {
        this.out(`${this.style.dim(`Showing ${limit} of ${candidates.length}. Use /model <id> to set any model.`)}\n`);
      } else {
        this.out(`${this.style.dim('Use /model <id> to set a model.')}\n`);
      }
      if (!showAll) {
        this.out(`${this.style.dim('Free variants have rate limits. Use /models all to include paid models.')}\n`);
      }
      return;
    }

    const sorted = [...models].sort((a, b) => a.id.localeCompare(b.id));
    const limit = id === 'ollama' ? 100 : 60;
    this.out(`${this.style.bold(`${meta.label} models (${sorted.length}):`)}\n`);
    for (const model of sorted.slice(0, limit)) {
      this.out(`  ${model.id}\n`);
    }
    if (sorted.length > limit) {
      this.out(`${this.style.dim(`Showing ${limit} of ${sorted.length}. Use /model <id> to set any model.`)}\n`);
    } else {
      this.out(`${this.style.dim('Use /model <id> to set a model.')}\n`);
    }
  }
}

export async function runChat(deps: ChatDeps): Promise<void> {
  const session = new ChatSession(deps);
  await session.run();
}
