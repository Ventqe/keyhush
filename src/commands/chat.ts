import {
  canSelectProvider,
  getActiveModel,
  getCostCap,
  getTheme,
  withAccessible,
  withCompareModels,
  withCostCap,
  withDuoModels,
  withModel,
  withProvider,
  withSwarmModels,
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
  type CostEstimate,
  type TokenUsage,
} from '../cost/cost.js';
import { lookupPrice, type Currency } from '../cost/pricing.js';
import { formatDoctorReport, runDoctor } from '../doctor.js';
import { ProviderError, describeError, formatErrorText, isAbortError, type ErrorInfo } from '../errors.js';
import {
  formatImageSize,
  imageNotSupportedError,
  loadImageAttachment,
  providerSupportsImages,
  type LoadedImage,
} from '../image.js';
import { createMemoryStarter, injectMemory, loadProjectMemory, type ProjectMemory } from '../memory.js';
import {
  checkerPrompt,
  collapseReply,
  configuredTargets,
  formatDuration,
  formatModelTarget,
  mergerPrompt,
  parseCompareInput,
  normalizeModelId,
  parseDuoInput,
  parseModelTarget,
  parseSwarmInput,
  type ModelTarget,
} from '../multimodel.js';
import { OLLAMA_BASE_URL, PROVIDER_IDS, PROVIDERS, baseUrlForProvider, isLocalProvider, parseProviderId } from '../providers/catalog.js';
import { checkOllama, type OllamaStatus } from '../providers/ollama.js';
import type { ChatMessage, ModelInfo, Providers, ProviderId } from '../providers/types.js';
import { redactText } from '../security/secrets.js';
import { renderBanner } from '../ui/banner.js';
import type { CompletionContext } from '../ui/completion.js';
import type { LineInput } from '../ui/line-input.js';
import { MarkdownStream } from '../ui/markdown.js';
import { Spinner } from '../ui/spinner.js';
import { THEME_NAMES, THEMES, parseThemeName, type Style } from '../ui/style.js';
import { resolveColumns, wrapOutput } from '../ui/wrap.js';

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
  /** True when --accessible or KEYHUSH_ACCESSIBLE forces screen reader mode on for this run. */
  accessibleForced?: boolean;
  /** Optional factory so /a11y can switch the live input between box and plain modes. */
  recreateInput?: (options: {
    accessible: boolean;
    config: Config;
    style: Style;
    completion: CompletionContext;
  }) => LineInput;
}

interface ReadyTarget {
  target: ModelTarget;
  keyInfo: ResolvedKey | null;
  baseUrl?: string;
}

interface ModelCallSuccess {
  ok: true;
  target: ModelTarget;
  label: string;
  text: string;
  elapsedMs: number;
  promptTokens: number;
  completionTokens: number;
  usageEstimated: boolean;
  cost: CostEstimate;
}

interface ModelCallFailure {
  ok: false;
  target: ModelTarget;
  label: string;
  elapsedMs: number;
  message: string;
  hint?: string;
  aborted: boolean;
}

type ModelCallResult = ModelCallSuccess | ModelCallFailure;

function sourceLabel(info: ResolvedKey): string {
  if (info.source === 'env') return `environment variable ${info.envVar ?? 'variable'}`;
  if (info.source === 'keychain') return 'OS keychain';
  return 'owner-only file fallback';
}

function turnsLabel(turns: number): string {
  return `${turns} ${turns === 1 ? 'turn' : 'turns'}`;
}

function messagesForProvider(messages: readonly ChatMessage[], provider: ProviderId): ChatMessage[] {
  if (providerSupportsImages(provider)) return [...messages];
  const label = PROVIDERS[provider].label;
  return messages.map((message) => {
    if (!message.images || message.images.length === 0) return message;
    const names = message.images.map((image) => image.name).join(', ');
    const marker = `[Image omitted: ${names}. ${label} does not accept images.]`;
    return { role: message.role, content: message.content ? `${message.content}\n\n${marker}` : marker };
  });
}

const HELP_TEXT = [
  'Commands',
  '  /help              Show this help',
  '  /model [id]        Show or set the model for this provider',
  '  /models [all] [filter]  List available models, optionally matching a filter (OpenRouter: free by default)',
  '  /provider [name]   Show or switch provider',
  '  /doctor            Check keyhush, Node.js, config and your providers, with next steps',
  '  /status            Show provider, model, masked key, endpoint, memory and history size',
  '  /theme [name]      Show or change the colour theme (hush, dark, light, plain, contrast)',
  '  /a11y [on|off]     Turn screen reader mode on or off, and save it',
  '  /memory [init]     Show project memory (KEYHUSH.md) or create a starter file',
  '  /image <path>      Attach an image to your next message (vision models); /image off removes it',
  '  /cost [cap <amt>]  Show session token usage and estimated cost, or set a spend cap',
  '  /compare [question] Compare 2 models, or set a pair with /compare a | b',
  '  /duo [task]        Writer + checker review, or set a pair with /duo writer | checker',
  '  /swarm [task]      3+ models answer, one merges. Shows cost estimate and asks first',
  '  /undo               Remove your last message and reply from history',
  '  /clear             Clear the conversation and any attached image',
  '  /exit              Quit (alias: /quit)',
  '',
  'Tips',
  '  Ctrl+C stops a streaming reply. At an empty prompt, Ctrl+C or Ctrl+D exits.',
  '  Multi-line input: Shift+Enter, Ctrl+J, Alt+Enter, or a trailing \\ then Enter.',
  '  Tab completes slash commands and arguments.',
  '  Keys are never printed in full. /status shows a masked key only.',
  '  /cost cap 0.50 sets a cap in the provider currency; /cost cap off removes it.',
].join('\n');

const HELP_TEXT_PLAIN = [
  'keyhush commands',
  '/help - Show this help',
  '/model [id] - Show or set the model for this provider',
  '/models [all] [filter] - List available models, optionally matching a filter (OpenRouter: free by default)',
  '/provider [name] - Show or switch provider',
  '/doctor - Check keyhush, Node.js, config and your providers, with next steps',
  '/status - Show provider, model, masked key, endpoint, memory and history size',
  '/theme [name] - Show or change the colour theme (hush, dark, light, plain, contrast)',
  '/a11y [on|off] - Turn screen reader mode on or off, and save it',
  '/memory [init] - Show project memory (KEYHUSH.md) or create a starter file',
  '/image <path> - Attach an image to your next message (vision models); /image off removes it',
  '/cost [cap <amount>] - Show session token usage and estimated cost, or set a spend cap',
  '/compare [question] - Compare 2 models, or set a pair with /compare a | b',
  '/duo [task] - Writer and checker review, or set a pair with /duo writer | checker',
  '/swarm [task] - 3 or more models answer, one merges. Shows cost estimate and asks first',
  '/undo - Remove your last message and reply from history',
  '/clear - Clear the conversation and any attached image',
  '/exit - Quit (alias: /quit)',
  '',
  'Tips',
  'Ctrl+C stops a streaming reply. At an empty prompt, Ctrl+C or Ctrl+D exits.',
  'Multi-line input: Shift+Enter, Ctrl+J, Alt+Enter, or a trailing backslash, then Enter.',
  'Tab completes slash commands and arguments.',
  'Keys are never printed in full. /status shows a masked key only.',
  '/cost cap 0.50 sets a cap in the provider currency; /cost cap off removes it.',
].join('\n');

class ChatSession {
  private config: Config;
  private readonly keys: Pick<KeyStore, 'get'>;
  private readonly providers: Providers;
  private readonly saveConfig: (config: Config) => Promise<void>;
  private input: LineInput;
  private readonly rawOut: (text: string) => void;
  private readonly rawErr: (text: string) => void;
  private readonly out: (text: string) => void;
  private readonly err: (text: string) => void;
  private style: Style;
  private readonly interactive: boolean;
  private readonly cwd: string;
  private readonly columns: number;
  private readonly accessibleForced: boolean;
  private readonly history: ChatMessage[] = [];
  private readonly exchanges: string[] = [];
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
    this.rawOut = deps.out;
    this.rawErr = deps.err;
    this.out = (text) => this.writeOutText(text, false);
    this.err = (text) => this.writeOutText(text, true);
    this.style = deps.style;
    this.interactive = deps.input.interactive;
    this.cwd = deps.cwd ?? process.cwd();
    this.columns = resolveColumns(deps.columns, 80);
    this.accessibleForced = deps.accessibleForced === true;
  }

  private writeOutText(text: string, isErr: boolean): void {
    const write = isErr ? this.rawErr : this.rawOut;
    if (!this.style.accessible) {
      write(text);
      return;
    }
    // Screen reader mode: plain text only, wrapped to the terminal width.
    // eslint-disable-next-line no-control-regex
    const plain = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
    write(wrapOutput(plain, this.columns));
  }

  private bindInterrupt(input: LineInput): void {
    input.onInterrupt(() => {
      if (this.activeAbort) this.activeAbort.abort();
      else this.input.close();
    });
  }

  private completionContext(): CompletionContext {
    const targets: string[] = [];
    const add = (target: ModelTarget | null): void => {
      if (!target) return;
      const label = formatModelTarget(target);
      if (!targets.includes(label)) targets.push(label);
    };
    add(this.getActiveTarget());
    for (const target of configuredTargets(this.config)) add(target);
    return { targets };
  }

  async run(): Promise<void> {
    this.bindInterrupt(this.input);

    if (this.interactive) {
      if (!this.style.accessible) await this.printBanner();
      if (this.config.provider === 'ollama') await this.warnIfOllamaStopped();
    }

    for (;;) {
      const line = await this.input.next(this.interactive ? this.promptLabel() : undefined);
      if (line === null) break;
      const text = line.trim();
      if (!text) continue;
      if (!this.interactive) {
        this.out(`${this.style.accessible ? 'you> ' : this.style.cyan('you › ')}${text}\n`);
      }

      if (text.startsWith('/')) {
        const shouldExit = await this.handleCommand(text);
        if (shouldExit) break;
        continue;
      }
      await this.sendMessage(text);
    }

    this.input.close();
    if (this.interactive) {
      this.out(this.style.accessible ? 'Bye.\n' : `\n${this.style.dim('Bye.')}\n`);
    }
  }

  private promptLabel(): string {
    if (this.style.accessible) return 'you> ';
    return this.style.teal(this.style.bold('you › '));
  }

  private aiLabel(): string {
    if (this.style.accessible) return 'AI:\n';
    return this.style.teal(this.style.bold('ai › '));
  }

  private async printBanner(): Promise<void> {
    if (this.style.accessible) return;
    const model = getActiveModel(this.config) ?? null;
    this.out(
      renderBanner(this.style, {
        provider: this.config.provider,
        model,
        width: this.columns,
        accessible: this.style.accessible,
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
    if (this.style.accessible) {
      this.out(
        `Ollama is not running at ${OLLAMA_BASE_URL}. Start it with \`ollama serve\`, then try again. Install: https://ollama.com/download\n\n`,
      );
      return;
    }
    this.out(`${this.style.yellow('!')} Ollama is not running at ${OLLAMA_BASE_URL}.\n`);
    this.out(`  Start it with \`ollama serve\`, then try again. Install: https://ollama.com/download\n\n`);
  }

  private errorLine(message: string, hint?: string): void {
    const info: ErrorInfo = hint ? { message, hint } : { message };
    this.err(`${this.style.red('error: ')}${redactText(formatErrorText(info))}\n`);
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

  private spinnerEnabled(): boolean {
    if (!this.interactive || this.style.accessible) return false;
    if (process.env.NO_COLOR !== undefined || process.env.TERM === 'dumb') return false;
    return this.style.enabled || this.style.theme === 'plain';
  }

  private makeSpinner(): Spinner {
    return new Spinner({
      out: this.out,
      enabled: this.spinnerEnabled(),
      style: this.style,
      accessible: this.style.accessible,
    });
  }

  private renderReply(text: string): string {
    const stream = new MarkdownStream(this.style);
    return `${stream.write(text)}${stream.flush()}`;
  }

  private writeRenderedReply(text: string): void {
    const rendered = this.renderReply(text);
    this.out(rendered);
    if (!rendered.endsWith('\n')) this.out('\n');
  }

  private formatCostEstimate(cost: CostEstimate): string {
    if (!cost.known || cost.amount === undefined) return 'cost unknown';
    if (cost.free) return `${formatAmount(0, cost.currency)} (free)`;
    return `${formatAmount(cost.amount, cost.currency)} (estimate)`;
  }

  private formatRunStats(result: ModelCallSuccess): string {
    const tokens = `${result.promptTokens} in, ${result.completionTokens} out tokens${result.usageEstimated ? ' (tokens estimated)' : ''}`;
    return `${formatDuration(result.elapsedMs)}, ${tokens}, ${this.formatCostEstimate(result.cost)}`;
  }

  private getActiveTarget(): ModelTarget | null {
    const model = getActiveModel(this.config);
    return model ? { provider: this.config.provider, model } : null;
  }

  private async loadMemoryForRequest(): Promise<{ ok: true; memory: ProjectMemory | null } | { ok: false }> {
    try {
      return { ok: true, memory: await loadProjectMemory(this.cwd) };
    } catch (error) {
      this.printError(error);
      return { ok: false };
    }
  }

  private computeCallUsage(
    provider: ProviderId,
    model: string,
    fallbackInputTokens: number,
    providerUsage: { promptTokens?: number; completionTokens?: number },
    partialText: string,
  ): { usage: TokenUsage; cost: CostEstimate } | null {
    const hasUsage = providerUsage.promptTokens !== undefined || providerUsage.completionTokens !== undefined;
    if (!hasUsage && !partialText.trim()) return null;
    const promptTokens = providerUsage.promptTokens ?? Math.max(0, fallbackInputTokens);
    const completionTokens = providerUsage.completionTokens ?? estimateTokens(partialText);
    const estimated = providerUsage.promptTokens === undefined || providerUsage.completionTokens === undefined;
    const usage: TokenUsage = { promptTokens, completionTokens, estimated };
    const cost = estimateCost(provider, model, promptTokens, completionTokens);
    return { usage, cost };
  }

  private refusePendingImage(command: string): boolean {
    if (!this.pendingImage) return false;
    this.errorLine(
      `An image is attached: ${this.pendingImage.name}.`,
      `Remove it with /image off before using /${command}.`,
    );
    return true;
  }

  private async prepareTarget(
    target: ModelTarget,
  ): Promise<{ ok: true; ready: ReadyTarget } | { ok: false; message: string; hint?: string }> {
    const meta = PROVIDERS[target.provider];
    if (!target.model.trim()) {
      return { ok: false, message: `No model is selected for ${meta.label}.`, hint: 'Run `keyhush init` to pick one.' };
    }
    if (target.provider === 'custom' && !this.config.customBaseUrl) {
      return { ok: false, message: 'No custom endpoint is configured.', hint: 'Run `keyhush init` and choose Custom endpoint.' };
    }
    let keyInfo: ResolvedKey | null;
    try {
      keyInfo = await this.keys.get(target.provider);
    } catch (error) {
      const info = describeError(error);
      return { ok: false, message: info.message, ...(info.hint ? { hint: info.hint } : {}) };
    }
    if (meta.requiresKey && !keyInfo) {
      return {
        ok: false,
        message: `No API key found for ${meta.label}.`,
        hint: `Run \`keyhush init\` to save one, or set ${meta.apiKeyEnvVars.join(' or ')}.`,
      };
    }
    const baseUrl = target.provider === 'custom' ? this.config.customBaseUrl : undefined;
    return { ok: true, ready: { target, keyInfo, ...(baseUrl ? { baseUrl } : {}) } };
  }

  private async prepareTargets(targets: readonly ModelTarget[]): Promise<ReadyTarget[] | null> {
    const ready: ReadyTarget[] = [];
    for (const target of targets) {
      const result = await this.prepareTarget(target);
      if (!result.ok) {
        this.errorLine(`Cannot use ${formatModelTarget(target)}: ${result.message}`, result.hint);
        return null;
      }
      ready.push(result.ready);
    }
    return ready;
  }

  private async availableReadyTargets(): Promise<ModelTarget[]> {
    const ordered: ModelTarget[] = [];
    const seen = new Set<string>();
    const add = (target: ModelTarget): void => {
      const key = formatModelTarget(target);
      if (seen.has(key)) return;
      seen.add(key);
      ordered.push(target);
    };
    const active = this.getActiveTarget();
    if (active) add(active);
    for (const target of configuredTargets(this.config)) add(target);
    const ready: ModelTarget[] = [];
    for (const target of ordered) {
      const check = await this.prepareTarget(target);
      if (check.ok) ready.push(target);
    }
    return ready;
  }

  private capBreaches(readyTargets: readonly ReadyTarget[], estimates: readonly CostEstimate[]): string[] {
    interface Group {
      known: CostEstimate[];
      unknownModels: string[];
      label: string;
    }
    const groups = new Map<ProviderId, Group>();
    for (let index = 0; index < readyTargets.length; index++) {
      const ready = readyTargets[index];
      const estimate = estimates[index];
      if (!ready || !estimate) continue;
      const provider = ready.target.provider;
      let group = groups.get(provider);
      if (!group) {
        group = { known: [], unknownModels: [], label: PROVIDERS[provider].label };
        groups.set(provider, group);
      }
      if (estimate.known && estimate.amount !== undefined) group.known.push(estimate);
      else group.unknownModels.push(ready.target.model);
    }
    const breaches: string[] = [];
    for (const [provider, group] of groups) {
      const cap = getCostCap(this.config, provider);
      if (cap === undefined) continue;
      for (const model of group.unknownModels) {
        const warningKey = `${provider}:${model}`;
        if (!this.capUnknownWarned.has(warningKey)) {
          this.capUnknownWarned.add(warningKey);
          this.err(`${this.style.dim(`note: pricing for ${model} is unknown, so the spend cap cannot be checked.`)}\n`);
        }
      }
      if (group.known.length === 0) continue;
      const currency: Currency = group.known[0]?.currency ?? 'USD';
      const same = group.known.filter((estimate) => estimate.currency === currency);
      const amount = same.reduce((sum, estimate) => sum + (estimate.amount ?? 0), 0);
      const combined: CostEstimate = {
        known: true,
        amount,
        currency,
        inputTokens: same.reduce((sum, estimate) => sum + estimate.inputTokens, 0),
        outputTokens: same.reduce((sum, estimate) => sum + estimate.outputTokens, 0),
        free: same.every((estimate) => estimate.free),
        local: same.every((estimate) => estimate.local),
      };
      const check = checkRequestAgainstCap({ cap, spent: this.costTracker.spentFor(provider, currency), estimate: combined });
      if (check.checked && !check.ok) {
        const estimateText = formatAmount(amount, currency);
        const capText = `${this.formatCapValue(cap)} ${currency}`;
        const spentText = formatAmount(check.spent ?? 0, currency);
        const projectedText = check.projected !== undefined ? formatAmount(check.projected, currency) : '';
        breaches.push(
          `Estimated cost ${estimateText} for ${group.label} would pass your spend cap of ${capText} (spent ${spentText} this session${projectedText ? `, projected ${projectedText}` : ''}).`,
        );
      }
    }
    return breaches;
  }

  private async confirmMultiCaps(
    readyTargets: readonly ReadyTarget[],
    estimates: readonly CostEstimate[],
    options: { afterWriter?: boolean } = {},
  ): Promise<boolean> {
    const breaches = this.capBreaches(readyTargets, estimates);
    if (breaches.length === 0) return true;
    const message = breaches[0] ?? 'The estimated cost would pass your spend cap.';
    const writerSent = options.afterWriter === true;
    if (!this.interactive) {
      const hint = `Use /cost cap <amount> or /cost cap off to change it.${writerSent ? ' The writer reply was already sent and counted.' : ''}`;
      this.errorLine(`${message} The request was stopped to stay under the cap.`, hint);
      return false;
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
      this.out(
        writerSent
          ? 'Request stopped. The writer reply was already sent and counted.\n'
          : 'Request stopped. Nothing was sent.\n',
      );
      return false;
    }
    return true;
  }

  private async callModel(
    ready: ReadyTarget,
    messages: readonly ChatMessage[],
    estimate: CostEstimate,
    signal: AbortSignal,
    onDelta?: (delta: string) => void,
  ): Promise<ModelCallResult> {
    const label = formatModelTarget(ready.target);
    const started = Date.now();
    let text = '';
    let recorded = false;
    const providerUsage: { promptTokens?: number; completionTokens?: number } = {};
    try {
      await this.providers[ready.target.provider].chat(
        {
          model: ready.target.model,
          apiKey: ready.keyInfo?.secret,
          ...(ready.baseUrl ? { baseUrl: ready.baseUrl } : {}),
          messages,
          signal,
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
          text += delta;
          onDelta?.(delta);
        },
      );
      if (!text.trim()) {
        throw new ProviderError('The provider returned an empty reply.', {
          kind: 'empty',
          hint: 'Try again, or pick another model with /models.',
        });
      }
      const elapsedMs = Math.max(0, Date.now() - started);
      const details = this.computeCallUsage(
        ready.target.provider,
        ready.target.model,
        estimate.inputTokens,
        providerUsage,
        text,
      );
      const usage: TokenUsage = details?.usage ?? {
        promptTokens: estimate.inputTokens,
        completionTokens: estimateTokens(text),
        estimated: true,
      };
      const cost = details?.cost ?? estimateCost(ready.target.provider, ready.target.model, usage.promptTokens, usage.completionTokens);
      this.costTracker.record(usage, cost, ready.target.provider);
      recorded = true;
      return {
        ok: true,
        target: ready.target,
        label,
        text,
        elapsedMs,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        usageEstimated: usage.estimated,
        cost,
      };
    } catch (error) {
      if (!recorded) {
        const details = this.computeCallUsage(
          ready.target.provider,
          ready.target.model,
          estimate.inputTokens,
          providerUsage,
          text,
        );
        if (details) this.costTracker.record(details.usage, details.cost, ready.target.provider);
      }
      const info = describeError(error);
      const aborted = isAbortError(error) || (error instanceof ProviderError && error.kind === 'aborted');
      return {
        ok: false,
        target: ready.target,
        label,
        elapsedMs: Math.max(0, Date.now() - started),
        message: info.message,
        ...(info.hint ? { hint: info.hint } : {}),
        aborted,
      };
    }
  }

  private async callModelWithSpinner(
    ready: ReadyTarget,
    messages: readonly ChatMessage[],
    estimate: CostEstimate,
    signal: AbortSignal,
  ): Promise<ModelCallResult> {
    const spinner = this.makeSpinner();
    const enabled = this.spinnerEnabled();
    if (enabled) spinner.start();
    try {
      return await this.callModel(ready, messages, estimate, signal);
    } finally {
      spinner.stop();
    }
  }

  private async callModelsInParallel(
    runs: ReadonlyArray<{ ready: ReadyTarget; messages: readonly ChatMessage[]; estimate: CostEstimate }>,
    signal: AbortSignal,
  ): Promise<ModelCallResult[]> {
    const spinner = this.makeSpinner();
    const enabled = this.spinnerEnabled();
    if (enabled) spinner.start();
    try {
      return await Promise.all(runs.map((run) => this.callModel(run.ready, run.messages, run.estimate, signal)));
    } finally {
      spinner.stop();
    }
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
        'Switch provider with /provider, or remove the image with /image off.',
      );
      return;
    }

    const loadedMemory = await this.loadMemoryForRequest();
    if (!loadedMemory.ok) return;
    const memory = loadedMemory.memory;

    const userMessage: ChatMessage = {
      role: 'user',
      content: text,
      ...(this.pendingImage ? { images: [this.pendingImage.image] } : {}),
    };
    const pending: ChatMessage[] = [...this.history, userMessage];
    const requestMessages = injectMemory(messagesForProvider(pending, providerId), memory);

    const estimate = estimateRequest(providerId, model, requestMessages);
    const cap = getCostCap(this.config, providerId);
    const check = checkRequestAgainstCap({
      cap,
      spent: this.costTracker.spentFor(providerId, estimate.currency),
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
    const spinnerEnabled = this.spinnerEnabled();
    const spinner = new Spinner({
      out: this.out,
      enabled: spinnerEnabled,
      style: this.style,
      accessible: this.style.accessible,
    });
    const stream = new MarkdownStream(this.style);
    let labelWritten = false;
    let leading = '';
    const writeLabel = (): void => {
      if (labelWritten) return;
      labelWritten = true;
      spinner.stop();
      this.out(this.aiLabel());
    };
    const writeReady = (ready: string): void => {
      if (!ready) return;
      if (!labelWritten && !ready.trim()) {
        leading += ready;
        return;
      }
      writeLabel();
      if (leading) {
        this.out(leading);
        leading = '';
      }
      this.out(ready);
    };
    if (spinnerEnabled) spinner.start();

    let reply = '';
    let recorded = false;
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
          reply += delta;
          writeReady(stream.write(delta));
        },
      );
      if (!reply.trim()) {
        throw new ProviderError('The provider returned an empty reply.', {
          kind: 'empty',
          hint: 'Try again, or pick another model with /models.',
        });
      }
      spinner.stop();
      const tail = stream.flush();
      if (tail) writeReady(tail);
      this.out('\n\n');
      // Add the turn only after it completes. A failed or stopped turn is not kept.
      const details = this.computeCallUsage(providerId, model, estimate.inputTokens, providerUsage, reply);
      if (details) {
        this.costTracker.record(details.usage, details.cost, providerId);
        recorded = true;
      }
      this.history.push(userMessage, { role: 'assistant', content: reply });
      this.exchanges.push('message');
      this.pendingImage = null;
    } catch (error) {
      spinner.stop();
      const tail = stream.flush();
      if (tail && (labelWritten || tail.trim())) writeReady(tail);
      if (labelWritten) this.out('\n');
      if (!recorded) {
        const details = this.computeCallUsage(providerId, model, estimate.inputTokens, providerUsage, reply);
        if (details) {
          this.costTracker.record(details.usage, details.cost, providerId);
          recorded = true;
        }
      }
      if (isAbortError(error) || (error instanceof ProviderError && error.kind === 'aborted')) {
        this.out(`${this.style.yellow('Stopped.')} ${this.style.dim('Your message was not added to the conversation.')}\n`);
      } else {
        this.printError(error);
        if (reply.trim()) this.out(`${this.style.dim('  (The partial reply was discarded.)')}\n`);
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
        this.out(`${this.style.accessible ? HELP_TEXT_PLAIN : `${this.style.bold('keyhush commands')}\n${HELP_TEXT}`}\n`);
        return false;
      case 'exit':
      case 'quit':
        return true;
      case 'clear': {
        const hadImage = this.pendingImage !== null;
        this.history.length = 0;
        this.exchanges.length = 0;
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
      case 'doctor':
        await this.commandDoctor();
        return false;
      case 'status':
        await this.commandStatus();
        return false;
      case 'theme':
        await this.commandTheme(arg);
        return false;
      case 'a11y':
        await this.commandA11y(arg);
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
      case 'compare':
        await this.commandCompare(arg);
        return false;
      case 'duo':
        await this.commandDuo(arg);
        return false;
      case 'swarm':
        await this.commandSwarm(arg);
        return false;
      case 'undo':
        this.commandUndo();
        return false;
      default:
        this.errorLine(`Unknown command: /${command}`, 'Type /help to see available commands.');
        return false;
    }
  }

  private swapInput(): void {
    if (!this.deps.recreateInput) return;
    this.input.close();
    this.input = this.deps.recreateInput({
      accessible: this.style.accessible,
      config: this.config,
      style: this.style,
      completion: this.completionContext(),
    });
    this.bindInterrupt(this.input);
  }

  private async commandA11y(arg: string): Promise<void> {
    const option = arg.trim().toLowerCase();
    if (!option) {
      this.out(`Screen reader mode is ${this.style.accessible ? 'on' : 'off'}.\n`);
      this.out('Use /a11y on or /a11y off. The choice is saved in your config.\n');
      if (this.accessibleForced) {
        this.out('It is on for this run because --accessible or KEYHUSH_ACCESSIBLE is set.\n');
      }
      return;
    }
    let wantOn: boolean | null = null;
    if (option === 'on' || option === 'true' || option === 'yes' || option === '1') wantOn = true;
    else if (option === 'off' || option === 'false' || option === 'no' || option === '0') wantOn = false;
    if (wantOn === null) {
      this.errorLine(`Unknown /a11y option: ${arg}.`, 'Use /a11y on or /a11y off.');
      return;
    }
    const next = withAccessible(this.config, wantOn);
    if (!(await this.persist(next))) return;
    if (!wantOn && this.accessibleForced) {
      this.out('Screen reader mode stays on for this run because --accessible or KEYHUSH_ACCESSIBLE is set.\n');
      this.out('Saved setting updated to off.\n');
      return;
    }
    if (wantOn === this.style.accessible) {
      this.out(`Screen reader mode is already ${wantOn ? 'on' : 'off'}.\n`);
      return;
    }
    this.style = this.style.withAccessible(wantOn);
    this.swapInput();
    this.out(`Screen reader mode is ${wantOn ? 'on' : 'off'}.\n`);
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

    let modelId: string;
    try {
      modelId = normalizeModelId(arg);
    } catch (error) {
      this.printError(error);
      return;
    }
    let next: Config;
    try {
      next = withModel(this.config, modelId);
    } catch (error) {
      this.printError(error);
      return;
    }
    if (!(await this.persist(next))) return;
    this.out(`${this.style.green('Model set to')} ${next.models[next.provider] ?? modelId} ${this.style.dim(`(${meta.label})`)}. ${this.style.dim('History kept.')}\n`);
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

    let pickedModel: string | undefined;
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
        pickedModel = ids.includes('gemma4') ? 'gemma4' : ids[0];
        this.out(`${this.style.dim(`Using local model ${pickedModel}.`)} \n`);
      }
    } else if (target === 'lmstudio' || target === 'llamacpp') {
      // Check the local server is running, like Ollama. Pick a loaded model on first use.
      let listed: ModelInfo[];
      try {
        listed = await this.providers[target].listModels();
      } catch (error) {
        this.printError(error);
        return;
      }
      if (!this.config.models[target]) {
        if (listed.length === 0) {
          if (target === 'lmstudio') {
            this.errorLine('LM Studio is running, but it has no models loaded.', 'Load a model in LM Studio, then try /provider lmstudio again.');
          } else {
            this.errorLine('llama.cpp is running, but it did not list a model.', 'Start llama-server with a model, then try /provider llamacpp again.');
          }
          return;
        }
        const ids = listed.map((model) => model.id).sort((a, b) => a.localeCompare(b));
        pickedModel = ids[0];
        this.out(`${this.style.dim(`Using local model ${pickedModel}.`)} \n`);
      }
    }

    const candidate = pickedModel
      ? { ...this.config, models: { ...this.config.models, [target]: pickedModel } }
      : this.config;
    const allowed = canSelectProvider(candidate, target);
    if (!allowed.ok) {
      this.errorLine(allowed.reason ?? `Cannot select ${PROVIDERS[target].label}.`);
      return;
    }

    const next = withProvider(this.config, target, pickedModel);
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
    // Resolve every key in parallel so /provider stays fast with many providers.
    const entries = await Promise.all(
      PROVIDER_IDS.map(async (id) => {
        const meta = PROVIDERS[id];
        const active = id === this.config.provider;
        const model = this.config.models[id] ?? meta.defaultModel ?? '(no model)';
        let keyText: string;
        if (!meta.requiresKey && !meta.keyOptional) {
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
        return { id, meta, active, model, keyText };
      }),
    );

    this.out(`${this.style.bold('Providers')}\n`);
    const labelWidth = Math.max(20, ...entries.map((entry) => entry.meta.label.length));
    const modelWidth = Math.min(34, Math.max(26, ...entries.map((entry) => entry.model.length)));
    for (const entry of entries) {
      const { meta, active, model, keyText } = entry;
      if (this.style.accessible) {
        this.out(`* ${meta.label}${active ? ' (current)' : ''}\n`);
        this.out(`  Model: ${model}\n`);
        this.out(`  Key: ${redactText(keyText)}\n`);
        continue;
      }
      const marker = active ? this.style.green('*') : ' ';
      const label = meta.label.padEnd(labelWidth);
      const shownModel = model.length > modelWidth ? `${model.slice(0, modelWidth - 1)}…` : model;
      this.out(
        `${marker} ${label} ${this.style.dim('model:')} ${shownModel.padEnd(modelWidth)} ${this.style.dim('key:')} ${redactText(keyText)}\n`,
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

    if (!meta.requiresKey && !meta.keyOptional) {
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
    if (this.style.accessible) {
      this.out(`Provider: ${meta.label}\n`);
      this.out(`Model: ${model}\n`);
      this.out(`Theme: ${getTheme(this.config)}\n`);
      this.out(`Screen reader mode: ${this.style.accessible ? 'on' : 'off'}\n`);
      this.out(`Key: ${redactText(keyText)}\n`);
      this.out(`Endpoint: ${endpoint}\n`);
      this.out(`Memory: ${memoryText}\n`);
      if (this.pendingImage) {
        this.out(`Image: ${this.pendingImage.name} (${formatImageSize(this.pendingImage.bytes)})\n`);
      }
      this.out(`History: ${this.history.length} messages (${turnsLabel(turns)})\n`);
    } else {
      this.out(`  provider  ${meta.label}\n`);
      this.out(`  model     ${model}\n`);
      this.out(`  theme     ${getTheme(this.config)}\n`);
      this.out(`  a11y      ${this.style.accessible ? 'on' : 'off'}\n`);
      this.out(`  key       ${redactText(keyText)}\n`);
      this.out(`  endpoint  ${endpoint}\n`);
      this.out(`  memory    ${memoryText}\n`);
      if (this.pendingImage) {
        this.out(`  image     ${this.pendingImage.name} (${formatImageSize(this.pendingImage.bytes)})\n`);
      }
      this.out(`  history   ${this.history.length} messages (${turnsLabel(turns)})\n`);
    }

    if (id === 'ollama') {
      const status = await this.getOllamaStatus();
      if (status.running) {
        this.out(
          this.style.accessible
            ? `Ollama: running${status.version ? ` (version ${status.version})` : ''}\n`
            : `  ollama    ${this.style.green('running')}${status.version ? ` (version ${status.version})` : ''}\n`,
        );
      } else if (this.style.accessible) {
        this.out(`Ollama: not running at ${OLLAMA_BASE_URL}. Start it with \`ollama serve\`.\n`);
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
        if (this.style.accessible) {
          this.out(`${name === current ? '*' : '-'} ${name} - ${info.description}${name === current ? ' (current)' : ''}\n`);
          continue;
        }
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
    this.input.setStyle(this.style);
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
          `Attached: ${this.pendingImage.name} (${formatImageSize(this.pendingImage.bytes)}, ${this.pendingImage.mimeType}). It will be sent with your next message. Use /image off to remove it.\n`,
        );
      } else {
        this.out('No image attached. Use /image <path> to attach a PNG, JPEG, GIF or WebP image.\n');
      }
      return;
    }
    const option = arg.trim().toLowerCase();
    if (option === 'off' || option === 'clear' || option === 'remove' || option === 'none') {
      if (this.pendingImage) {
        this.pendingImage = null;
        this.out('Attached image removed.\n');
      } else {
        this.out('No image attached.\n');
      }
      return;
    }
    if (!providerSupportsImages(this.config.provider)) {
      this.errorLine(
        imageNotSupportedError(this.config.provider),
        'Switch provider with /provider, or remove an attached image with /image off.',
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
        `${this.style.green('Attached image:')} ${loaded.name} (${formatImageSize(loaded.bytes)}, ${loaded.mimeType}). ${this.style.dim('It will be sent with your next message. Use /image off or /clear to remove it.')}\n`,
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
    this.out(`${this.style.dim('  Stopped and failed calls are included.')}\n`);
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
      const spent = this.costTracker.spentFor(providerId, currency);
      const remaining = cap - spent;
      this.out(`  spend cap ${this.formatCapValue(cap)} ${currency} (${meta.label})\n`);
      if (remaining >= 0) {
        this.out(`  remaining ${formatAmount(remaining, currency)} ${this.style.dim('(session estimate)')}\n`);
      } else {
        this.out(`  ${this.style.yellow('over cap')} by ${formatAmount(-remaining, currency)}\n`);
      }
    }
  }

  private commandUndo(): void {
    if (this.exchanges.length === 0 || this.history.length < 2) {
      this.out('Nothing to undo.\n');
      return;
    }
    const kind = this.exchanges.pop() ?? 'message';
    this.history.pop();
    this.history.pop();
    this.out(
      `${this.style.green('Undo:')} removed 2 messages from history (your message and the assistant reply${kind === 'message' ? '' : ` for ${kind}`}).\n`,
    );
    this.out(`${this.style.dim(`History is now ${this.history.length} messages (${turnsLabel(this.history.length / 2)}).`)}\n`);
  }

  private async commandCompare(arg: string): Promise<void> {
    let input: ReturnType<typeof parseCompareInput> | null = null;
    try {
      input = parseCompareInput(arg, this.config.provider);
    } catch (error) {
      this.printError(error);
      return;
    }
    if (!input) return;

    if (input.kind === 'show') {
      const saved = this.config.multi?.compare;
      if (saved && saved.length === 2) this.out(`Compare pair: ${saved[0]} and ${saved[1]}.\n`);
      else this.out('No compare pair set.\n');
      this.out(
        `${this.style.dim('Use /compare <question> to compare your current model with one other ready model, or /compare provider:model | provider:model to set a pair.')}\n`,
      );
      return;
    }

    if (input.kind === 'set') {
      const labels = input.models.map(formatModelTarget);
      if (!(await this.persist(withCompareModels(this.config, labels)))) return;
      this.out(`${this.style.green('Compare pair set:')} ${labels.join(' and ')}. Use /compare <question>.\n`);
      return;
    }

    const question = input.question.trim();
    if (!question) {
      this.errorLine('Add a question for /compare.', 'For example: /compare explain this error');
      return;
    }
    if (this.refusePendingImage('compare')) return;

    let targets: ModelTarget[];
    if (input.models) {
      targets = input.models;
    } else if (this.config.multi?.compare?.length) {
      try {
        targets = this.config.multi.compare.map((raw) => parseModelTarget(raw, this.config.provider));
      } catch (error) {
        this.printError(error);
        return;
      }
    } else {
      const available = await this.availableReadyTargets();
      if (available.length < 2) {
        this.errorLine(
          'Compare needs 2 ready models.',
          'Set a pair with /compare provider:model | provider:model, or add another provider key with keyhush init.',
        );
        return;
      }
      targets = [available[0]!, available[1]!];
    }
    if (targets.length !== 2) {
      this.errorLine('Compare needs exactly 2 models.', 'Use /compare modelA | modelB to set a pair.');
      return;
    }
    if (new Set(targets.map(formatModelTarget)).size !== targets.length) {
      this.errorLine('Compare needs two different models.', 'Choose a different provider or model for each side.');
      return;
    }

    const prepared = await this.prepareTargets(targets);
    if (!prepared) return;
    const loadedMemory = await this.loadMemoryForRequest();
    if (!loadedMemory.ok) return;
    const memory = loadedMemory.memory;
    const baseWorkerMessages: ChatMessage[] = [...this.history, { role: 'user', content: question }];
    const workerMessages = prepared.map((ready) =>
      injectMemory(messagesForProvider(baseWorkerMessages, ready.target.provider), memory),
    );
    const estimates = prepared.map((ready, index) =>
      estimateRequest(ready.target.provider, ready.target.model, workerMessages[index]!, 800),
    );
    if (!(await this.confirmMultiCaps(prepared, estimates))) return;
    if (input.models) {
      if (!(await this.persist(withCompareModels(this.config, targets.map(formatModelTarget))))) return;
    }

    const firstReady = prepared[0]!;
    const secondReady = prepared[1]!;
    const firstLabel = formatModelTarget(firstReady.target);
    const secondLabel = formatModelTarget(secondReady.target);
    this.out(`\n${this.style.bold(`Compare: ${firstLabel} vs ${secondLabel}`)}\n`);

    const abort = new AbortController();
    this.activeAbort = abort;
    const spinner = this.makeSpinner();
    const spinnerEnabled = this.spinnerEnabled();
    if (spinnerEnabled) spinner.start();

    // Reply 1 streams live as tokens arrive. Reply 2 is buffered, then replayed
    // once reply 1 finishes, so the labelled sections never mix on screen.
    // Labels and headers appear only when visible rendered text is ready.
    const compareHeading = (label: string): string =>
      this.style.accessible
        ? `\n${this.style.bold(`Answer from ${label}:`)}\n`
        : `\n${this.style.bold(`── ${label} ──`)}\n`;
    const firstDisplay: {
      headerShown: boolean;
      stream: MarkdownStream | null;
      lastNewline: boolean;
      leading: string;
    } = { headerShown: false, stream: null, lastNewline: true, leading: '' };
    const revealFirst = (): void => {
      if (spinnerEnabled) spinner.stop();
      if (firstDisplay.headerShown) return;
      firstDisplay.headerShown = true;
      this.out(compareHeading(firstLabel));
    };
    const ensureFirstStream = (): MarkdownStream => {
      if (!firstDisplay.stream) {
        firstDisplay.stream = new MarkdownStream(this.style);
        firstDisplay.lastNewline = true;
      }
      return firstDisplay.stream;
    };
    const writeFirstReady = (ready: string): void => {
      if (!ready) return;
      if (!firstDisplay.headerShown && !ready.trim()) {
        firstDisplay.leading += ready;
        return;
      }
      revealFirst();
      if (firstDisplay.leading) {
        this.out(firstDisplay.leading);
        firstDisplay.leading = '';
      }
      this.out(ready);
      firstDisplay.lastNewline = ready.endsWith('\n');
    };
    const flushFirstStream = (): void => {
      const stream = firstDisplay.stream;
      if (!stream) return;
      firstDisplay.stream = null;
      const tail = stream.flush();
      if (tail) writeFirstReady(tail);
    };
    const onFirstDelta = (delta: string): void => {
      if (!delta) return;
      const stream = ensureFirstStream();
      writeFirstReady(stream.write(delta));
    };
    const secondBuffer: string[] = [];
    const secondDisplay: {
      started: boolean;
      headerShown: boolean;
      stream: MarkdownStream | null;
      lastNewline: boolean;
      leading: string;
    } = { started: false, headerShown: false, stream: null, lastNewline: true, leading: '' };
    const revealSecond = (): void => {
      if (spinnerEnabled) spinner.stop();
      if (secondDisplay.headerShown) return;
      secondDisplay.headerShown = true;
      this.out(compareHeading(secondLabel));
    };
    const ensureSecondStream = (): MarkdownStream => {
      if (!secondDisplay.stream) {
        secondDisplay.stream = new MarkdownStream(this.style);
        secondDisplay.lastNewline = true;
      }
      return secondDisplay.stream;
    };
    const writeSecondReady = (ready: string): void => {
      if (!ready) return;
      if (!secondDisplay.headerShown && !ready.trim()) {
        secondDisplay.leading += ready;
        return;
      }
      revealSecond();
      if (secondDisplay.leading) {
        this.out(secondDisplay.leading);
        secondDisplay.leading = '';
      }
      this.out(ready);
      secondDisplay.lastNewline = ready.endsWith('\n');
    };
    const startSecondDisplay = (): void => {
      if (secondDisplay.started) return;
      secondDisplay.started = true;
      const stream = ensureSecondStream();
      while (secondBuffer.length > 0) {
        const chunk = secondBuffer.shift()!;
        writeSecondReady(stream.write(chunk));
      }
    };
    const onSecondDelta = (delta: string): void => {
      if (!delta) return;
      if (!secondDisplay.started) {
        secondBuffer.push(delta);
        return;
      }
      const stream = secondDisplay.stream;
      if (!stream) return;
      writeSecondReady(stream.write(delta));
    };
    const flushSecondStream = (): void => {
      const stream = secondDisplay.stream;
      if (!stream) return;
      secondDisplay.stream = null;
      const tail = stream.flush();
      if (tail) writeSecondReady(tail);
    };

    const firstPromise = this.callModel(firstReady, workerMessages[0]!, estimates[0]!, abort.signal, onFirstDelta);
    const secondPromise = this.callModel(secondReady, workerMessages[1]!, estimates[1]!, abort.signal, onSecondDelta);
    let results: ModelCallResult[] = [];
    try {
      const firstResult = await firstPromise;
      if (firstResult.ok) {
        if (!firstDisplay.stream && !firstDisplay.headerShown) {
          const stream = ensureFirstStream();
          writeFirstReady(stream.write(firstResult.text));
        }
        flushFirstStream();
        if (!firstDisplay.headerShown) {
          const rendered = this.renderReply(firstResult.text);
          if (rendered) writeFirstReady(rendered);
        }
        if (firstDisplay.headerShown && !firstDisplay.lastNewline) this.out('\n');
      } else if (firstResult.aborted) {
        if (spinnerEnabled) spinner.stop();
        flushFirstStream();
        if (firstDisplay.headerShown && !firstDisplay.lastNewline) this.out('\n');
        await secondPromise;
        this.out(`\n${this.style.yellow('Stopped.')} ${this.style.dim('Nothing was added to the conversation.')}\n`);
        return;
      } else {
        if (spinnerEnabled) spinner.stop();
        flushFirstStream();
        if (firstDisplay.headerShown) {
          if (!firstDisplay.lastNewline) this.out('\n');
          this.out('\n');
          this.errorLine(firstResult.message, firstResult.hint);
        } else {
          this.out(compareHeading(firstLabel));
          this.errorLine(firstResult.message, firstResult.hint);
        }
      }

      startSecondDisplay();
      if (spinnerEnabled && !secondDisplay.headerShown) spinner.start();
      const secondResult = await secondPromise;
      if (spinnerEnabled) spinner.stop();
      if (!secondResult.ok && secondResult.aborted) {
        flushSecondStream();
        if (secondDisplay.headerShown && !secondDisplay.lastNewline) this.out('\n');
        this.out(`\n${this.style.yellow('Stopped.')} ${this.style.dim('Nothing was added to the conversation.')}\n`);
        return;
      }
      if (secondResult.ok) {
        if (!secondDisplay.stream && !secondDisplay.headerShown) {
          const stream = ensureSecondStream();
          writeSecondReady(stream.write(secondResult.text));
        }
        flushSecondStream();
        if (!secondDisplay.headerShown) {
          const rendered = this.renderReply(secondResult.text);
          if (rendered) writeSecondReady(rendered);
        }
        if (secondDisplay.headerShown && !secondDisplay.lastNewline) this.out('\n');
      } else {
        flushSecondStream();
        if (secondDisplay.headerShown) {
          if (!secondDisplay.lastNewline) this.out('\n');
          this.out('\n');
        } else {
          this.out(compareHeading(secondLabel));
        }
        this.errorLine(secondResult.message, secondResult.hint);
      }
      this.out('\n');
      results = [firstResult, secondResult];
    } finally {
      if (spinnerEnabled) spinner.stop();
      this.activeAbort = null;
    }

    const successes = results.filter((result): result is ModelCallSuccess => result.ok);
    if (successes.length === 0) return;

    this.out(`${this.style.bold('Compare summary')}\n`);
    for (const result of results) {
      if (result.ok) this.out(`  ${result.label}: ${this.formatRunStats(result)}\n`);
      else this.out(`  ${result.label}: failed — ${redactText(result.message)}\n`);
    }
    const first = results[0];
    const second = results[1];
    if (first && second) {
      if (first.ok && second.ok) {
        if (first.elapsedMs === second.elapsedMs) {
          this.out(`Faster: tie (${formatDuration(first.elapsedMs)} each)\n`);
        } else {
          const fast = first.elapsedMs < second.elapsedMs ? first : second;
          const slow = fast === first ? second : first;
          this.out(`Faster: ${fast.label} (${formatDuration(fast.elapsedMs)} vs ${formatDuration(slow.elapsedMs)})\n`);
        }
      } else if (first.ok) {
        this.out(`Faster: ${first.label} (${formatDuration(first.elapsedMs)}; ${second.label} failed)\n`);
      } else if (second.ok) {
        this.out(`Faster: ${second.label} (${formatDuration(second.elapsedMs)}; ${first.label} failed)\n`);
      }
    }

    const assistantContent = results
      .map((result) =>
        result.ok ? `[${result.label}]\n${result.text}` : `[${result.label}]\n(error: ${result.message})`,
      )
      .join('\n\n');
    this.history.push({ role: 'user', content: question }, { role: 'assistant', content: assistantContent });
    this.exchanges.push('/compare');
  }

  private async commandDuo(arg: string): Promise<void> {
    let input: ReturnType<typeof parseDuoInput> | null = null;
    try {
      input = parseDuoInput(arg, this.config.provider);
    } catch (error) {
      this.printError(error);
      return;
    }
    if (!input) return;

    if (input.kind === 'show') {
      const saved = this.config.multi?.duo;
      if (saved && saved.length === 2) this.out(`Duo pair: writer = ${saved[0]}, checker = ${saved[1]}.\n`);
      else this.out('No duo pair set.\n');
      this.out(
        `${this.style.dim('Use /duo writer | checker to set a pair, or /duo <task> to use your current model as writer and one other ready model as checker.')}\n`,
      );
      return;
    }

    if (input.kind === 'set') {
      const labels = input.models.map(formatModelTarget);
      if (!(await this.persist(withDuoModels(this.config, labels)))) return;
      this.out(`${this.style.green('Duo pair set:')} writer = ${labels[0]}, checker = ${labels[1]}. Use /duo <task>.\n`);
      return;
    }

    const task = input.question.trim();
    if (!task) {
      this.errorLine('Add a task for /duo.', 'For example: /duo review this function');
      return;
    }
    if (this.refusePendingImage('duo')) return;

    let targets: ModelTarget[];
    if (input.models) {
      targets = input.models;
    } else if (this.config.multi?.duo?.length) {
      try {
        targets = this.config.multi.duo.map((raw) => parseModelTarget(raw, this.config.provider));
      } catch (error) {
        this.printError(error);
        return;
      }
    } else {
      const available = await this.availableReadyTargets();
      if (available.length < 2) {
        this.errorLine(
          'Duo needs 2 ready models.',
          'Set a pair with /duo writer | checker, or add another provider key with keyhush init.',
        );
        return;
      }
      targets = [available[0]!, available[1]!];
    }
    if (targets.length !== 2) {
      this.errorLine('Duo needs exactly 2 models.', 'Use /duo writer | checker to set the pair.');
      return;
    }

    const prepared = await this.prepareTargets(targets);
    if (!prepared) return;
    const writerReady = prepared[0]!;
    const checkerReady = prepared[1]!;
    const writerLabel = formatModelTarget(writerReady.target);
    const checkerLabel = formatModelTarget(checkerReady.target);
    const loadedMemory = await this.loadMemoryForRequest();
    if (!loadedMemory.ok) return;
    const memory = loadedMemory.memory;

    const writerMessages = injectMemory(
      messagesForProvider([...this.history, { role: 'user', content: task }], writerReady.target.provider),
      memory,
    );
    const writerEstimate = estimateRequest(writerReady.target.provider, writerReady.target.model, writerMessages, 800);
    if (!(await this.confirmMultiCaps([writerReady], [writerEstimate]))) return;
    const writerAbort = new AbortController();
    this.activeAbort = writerAbort;
    let writerResult: ModelCallResult;
    try {
      writerResult = await this.callModelWithSpinner(writerReady, writerMessages, writerEstimate, writerAbort.signal);
    } finally {
      this.activeAbort = null;
    }
    if (!writerResult.ok) {
      if (writerResult.aborted) {
        this.out(`${this.style.yellow('Stopped.')} ${this.style.dim('Nothing was added to the conversation.')}\n`);
      } else {
        this.errorLine(writerResult.message, writerResult.hint);
      }
      return;
    }
    this.out(
      `\n${this.style.bold(`${this.style.accessible ? 'Stage 1: writer' : 'Stage 1 — writer'} (${writerLabel})`)}\n`,
    );
    this.writeRenderedReply(writerResult.text);
    this.out('\n');

    const checkerMessages = injectMemory(
      messagesForProvider([{ role: 'user', content: checkerPrompt(task, writerResult.text, writerLabel) }], checkerReady.target.provider),
      memory,
    );
    const checkerEstimate = estimateRequest(checkerReady.target.provider, checkerReady.target.model, checkerMessages, 800);
    if (!(await this.confirmMultiCaps([checkerReady], [checkerEstimate], { afterWriter: true }))) return;
    if (input.models) {
      if (!(await this.persist(withDuoModels(this.config, targets.map(formatModelTarget))))) return;
    }
    const checkerAbort = new AbortController();
    this.activeAbort = checkerAbort;
    let checkerResult: ModelCallResult;
    try {
      checkerResult = await this.callModelWithSpinner(checkerReady, checkerMessages, checkerEstimate, checkerAbort.signal);
    } finally {
      this.activeAbort = null;
    }
    if (!checkerResult.ok) {
      if (checkerResult.aborted) {
        this.out(`${this.style.yellow('Stopped.')} ${this.style.dim('Nothing was added to the conversation. The writer reply was already sent and counted.')}\n`);
      } else {
        this.errorLine(checkerResult.message, checkerResult.hint);
        this.out(`${this.style.dim('The writer reply was already sent and counted.')}\n`);
      }
      return;
    }
    this.out(
      `\n${this.style.bold(`${this.style.accessible ? 'Stage 2: checker' : 'Stage 2 — checker'} (${checkerLabel})`)}\n`,
    );
    this.writeRenderedReply(checkerResult.text);
    this.out('\n');

    this.out(`${this.style.bold('Duo summary')}\n`);
    this.out(`  writer (${writerLabel}): ${this.formatRunStats(writerResult)}\n`);
    this.out(`  checker (${checkerLabel}): ${this.formatRunStats(checkerResult)}\n`);

    const assistantContent = `[Writer ${writerLabel}]\n${writerResult.text}\n\n[Checker ${checkerLabel}]\n${checkerResult.text}`;
    this.history.push({ role: 'user', content: task }, { role: 'assistant', content: assistantContent });
    this.exchanges.push('/duo');
  }

  private async commandSwarm(arg: string): Promise<void> {
    let input: ReturnType<typeof parseSwarmInput> | null = null;
    try {
      input = parseSwarmInput(arg, this.config.provider);
    } catch (error) {
      this.printError(error);
      return;
    }
    if (!input) return;

    if (input.kind === 'show') {
      const saved = this.config.multi?.swarm;
      if (saved && saved.length >= 3) this.out(`Swarm models: ${saved.join(', ')}.\n`);
      else this.out('No swarm models remembered.\n');
      this.out(`Swarm merger: ${this.config.multi?.swarmMerger ?? 'your current model (default)'}.\n`);
      this.out(
        `${this.style.dim('Use /swarm modelA | modelB | modelC to set workers, or /swarm modelA, modelB, modelC [-> merger] :: <task> to run. /swarm <task> uses remembered or 3 ready models.')}\n`,
      );
      return;
    }

    if (input.kind === 'set') {
      const labels = input.models.map(formatModelTarget);
      const mergerLabel = input.merger ? formatModelTarget(input.merger) : undefined;
      if (!(await this.persist(withSwarmModels(this.config, labels, mergerLabel)))) return;
      this.out(`${this.style.green('Swarm models set to:')} ${labels.join(', ')}.\n`);
      this.out(`${this.style.dim(`Merger: ${mergerLabel ?? 'your current model (default)'}.`)}\n`);
      return;
    }

    const task = input.question.trim();
    if (!task) {
      this.errorLine('Add a task for /swarm.', 'For example: /swarm <task>');
      return;
    }
    if (this.refusePendingImage('swarm')) return;

    let targets: ModelTarget[];
    const explicitModels = input.models !== null;
    if (input.models) {
      targets = input.models;
    } else if (this.config.multi?.swarm?.length) {
      try {
        targets = this.config.multi.swarm.map((raw) => parseModelTarget(raw, this.config.provider));
      } catch (error) {
        this.printError(error);
        return;
      }
    } else {
      const available = await this.availableReadyTargets();
      if (available.length < 3) {
        this.errorLine(
          'Swarm needs at least 3 ready models.',
          'Set models with /swarm provider:model | provider:model | provider:model, or add provider keys with keyhush init.',
        );
        return;
      }
      targets = available.slice(0, 3);
    }
    if (targets.length < 3) {
      this.errorLine('Swarm needs at least 3 models.', 'Use /swarm modelA, modelB, modelC :: <task> or set them with /swarm modelA | modelB | modelC.');
      return;
    }
    if (new Set(targets.map(formatModelTarget)).size !== targets.length) {
      this.errorLine('Use different models for /swarm.', 'Each worker must be a different model.');
      return;
    }

    const workersReady = await this.prepareTargets(targets);
    if (!workersReady) return;

    let mergerTarget = workersReady[0]!.target;
    let mergerReady = workersReady[0]!;
    if (input.merger) {
      const prepared = await this.prepareTarget(input.merger);
      if (!prepared.ok) {
        this.errorLine(`Cannot use ${formatModelTarget(input.merger)}: ${prepared.message}`, prepared.hint);
        return;
      }
      mergerTarget = input.merger;
      mergerReady = prepared.ready;
    } else if (!explicitModels && this.config.multi?.swarmMerger) {
      let rememberedMerger: ModelTarget;
      try {
        rememberedMerger = parseModelTarget(this.config.multi.swarmMerger, this.config.provider);
      } catch (error) {
        this.printError(error);
        return;
      }
      const prepared = await this.prepareTarget(rememberedMerger);
      if (!prepared.ok) {
        this.errorLine(
          `Cannot use remembered swarm merger ${formatModelTarget(rememberedMerger)}: ${prepared.message}`,
          prepared.hint,
        );
        return;
      }
      mergerTarget = rememberedMerger;
      mergerReady = prepared.ready;
    } else {
      const active = this.getActiveTarget();
      const candidates: ModelTarget[] = [];
      if (active) candidates.push(active);
      candidates.push(targets[0]!);
      for (const candidate of candidates) {
        const prepared = await this.prepareTarget(candidate);
        if (prepared.ok) {
          mergerTarget = candidate;
          mergerReady = prepared.ready;
          break;
        }
      }
    }
    const loadedMemory = await this.loadMemoryForRequest();
    if (!loadedMemory.ok) return;
    const memory = loadedMemory.memory;
    const baseWorkerMessages: ChatMessage[] = [...this.history, { role: 'user', content: task }];
    const workerMessages = workersReady.map((ready) =>
      injectMemory(messagesForProvider(baseWorkerMessages, ready.target.provider), memory),
    );
    const workerEstimates = workersReady.map((ready, index) =>
      estimateRequest(ready.target.provider, ready.target.model, workerMessages[index]!, 800),
    );
    const placeholderReplies = workersReady.map((ready) => ({ target: ready.target, text: 'x'.repeat(3200) }));
    const mergerEstimateMessages = injectMemory(
      [{ role: 'user', content: mergerPrompt(task, placeholderReplies) }],
      memory,
    );
    const mergerEstimate = estimateRequest(mergerTarget.provider, mergerTarget.model, mergerEstimateMessages, 800);

    this.out(`\n${this.style.bold('Swarm estimate (before any request)')}\n`);
    for (let index = 0; index < workersReady.length; index++) {
      const ready = workersReady[index]!;
      const estimate = workerEstimates[index]!;
      if (this.style.accessible) {
        this.out(
          `Worker ${formatModelTarget(ready.target)}: ${estimate.inputTokens} in, ${estimate.outputTokens} out, ${this.formatCostEstimate(estimate)}\n`,
        );
        continue;
      }
      const label = formatModelTarget(ready.target).padEnd(38);
      this.out(
        `  ${label} worker  ${String(estimate.inputTokens).padStart(6)} in, ${String(estimate.outputTokens).padStart(4)} out  ${this.formatCostEstimate(estimate)}\n`,
      );
    }
    if (this.style.accessible) {
      this.out(
        `Merger ${formatModelTarget(mergerReady.target)}: ${mergerEstimate.inputTokens} in, ${mergerEstimate.outputTokens} out, ${this.formatCostEstimate(mergerEstimate)}\n`,
      );
    } else {
      this.out(
        `  ${formatModelTarget(mergerReady.target).padEnd(38)} merger  ${String(mergerEstimate.inputTokens).padStart(6)} in, ${String(mergerEstimate.outputTokens).padStart(4)} out  ${this.formatCostEstimate(mergerEstimate)}\n`,
      );
    }
    const allEstimates = [...workerEstimates, mergerEstimate];
    const totals = new Map<Currency, number>();
    let unknownCount = 0;
    for (const estimate of allEstimates) {
      if (estimate.known && estimate.amount !== undefined) {
        totals.set(estimate.currency, (totals.get(estimate.currency) ?? 0) + estimate.amount);
      } else {
        unknownCount += 1;
      }
    }
    if (totals.size > 0) {
      const totalText = [...totals.entries()]
        .map(([currency, amount]) => formatAmount(amount, currency))
        .join(', ');
      this.out(`  Total estimate: ${totalText} ${this.style.dim('(pricing table estimate, not a bill)')}\n`);
    }
    if (unknownCount > 0) {
      this.out(`  Cost unknown for ${unknownCount} model${unknownCount === 1 ? '' : 's'} (not in the pricing table).\n`);
    }
    const breaches = this.capBreaches([...workersReady, mergerReady], [...workerEstimates, mergerEstimate]);
    for (const breach of breaches) {
      this.out(`${this.style.yellow(`! ${breach}`)}\n`);
    }
    if (breaches.length > 0) {
      this.out(
        `${this.style.dim('  Run anyway only if you are happy to go over the cap. Use /cost cap <amount> or /cost cap off to change it.')}\n`,
      );
    }

    this.out(`${this.style.yellow('Run? [y/N] ')}\n`);
    let answer: string | null = null;
    try {
      answer = await this.input.next();
    } catch {
      answer = null;
    }
    const yes = (answer ?? '').trim().toLowerCase();
    if (yes !== 'y' && yes !== 'yes') {
      this.out('Swarm cancelled. Nothing was sent.\n');
      return;
    }
    if (input.models) {
      const mergerLabel = input.merger ? formatModelTarget(input.merger) : undefined;
      if (!(await this.persist(withSwarmModels(this.config, targets.map(formatModelTarget), mergerLabel)))) return;
    }

    const abort = new AbortController();
    this.activeAbort = abort;
    let results: ModelCallResult[];
    try {
      results = await this.callModelsInParallel(
        workersReady.map((ready, index) => ({ ready, messages: workerMessages[index]!, estimate: workerEstimates[index]! })),
        abort.signal,
      );
    } finally {
      this.activeAbort = null;
    }
    if (results.some((result) => !result.ok && result.aborted)) {
      this.out(`${this.style.yellow('Stopped.')} ${this.style.dim('Nothing was added to the conversation.')}\n`);
      return;
    }

    const successes = results.filter((result): result is ModelCallSuccess => result.ok);
    const failures = results.filter((result): result is ModelCallFailure => !result.ok);
    this.out(`\n${this.style.bold('Swarm replies')}\n`);
    for (const result of results) {
      if (result.ok) {
        this.out(`  ${result.label} (worker, ${formatDuration(result.elapsedMs)}): ${collapseReply(result.text)}\n`);
      } else {
        this.out(`  ${result.label} (worker): ${this.style.red('FAILED')} — ${redactText(result.message)}\n`);
      }
    }
    if (successes.length === 0) {
      this.errorLine('All swarm models failed. Nothing to merge.');
      return;
    }

    const mergerMessages = injectMemory(
      [
        {
          role: 'user',
          content: mergerPrompt(
            task,
            successes.map((result) => ({ target: result.target, text: result.text })),
          ),
        },
      ],
      memory,
    );
    // Recompute the merger estimate from the real worker replies, not the placeholder.
    const actualMergerEstimate = estimateRequest(mergerReady.target.provider, mergerReady.target.model, mergerMessages, 800);
    const mergerAbort = new AbortController();
    this.activeAbort = mergerAbort;
    let mergerResult: ModelCallResult;
    try {
      mergerResult = await this.callModelWithSpinner(mergerReady, mergerMessages, actualMergerEstimate, mergerAbort.signal);
    } finally {
      this.activeAbort = null;
    }
    if (!mergerResult.ok) {
      if (mergerResult.aborted) {
        this.out(`${this.style.yellow('Stopped.')} ${this.style.dim('Nothing was added to the conversation.')}\n`);
      } else {
        this.errorLine(mergerResult.message, mergerResult.hint);
      }
      return;
    }

    this.out(`\n${this.style.bold(`Merged answer (${mergerResult.label}):`)}\n`);
    this.writeRenderedReply(mergerResult.text);
    this.out('\n');

    this.out(`${this.style.bold('Swarm summary')}\n`);
    for (const result of results) {
      if (result.ok) this.out(`  ${result.label} (worker): ${this.formatRunStats(result)}\n`);
      else this.out(`  ${result.label} (worker): failed — ${redactText(result.message)}\n`);
    }
    this.out(`  ${mergerResult.label} (merger): ${this.formatRunStats(mergerResult)}\n`);
    if (failures.length > 0) {
      this.out(`  Failed: ${failures.map((failure) => failure.label).join(', ')}\n`);
    }

    this.history.push({ role: 'user', content: task }, { role: 'assistant', content: mergerResult.text });
    this.exchanges.push('/swarm');
  }

  private async commandDoctor(): Promise<void> {
    let report;
    try {
      report = await runDoctor({
        config: this.config,
        keys: this.keys,
        providers: this.providers,
        env: process.env,
      });
    } catch (error) {
      this.printError(error);
      return;
    }
    this.out(formatDoctorReport(report, this.style));
  }

  private async commandModels(arg: string): Promise<void> {
    const rawArg = arg.trim();
    let showAll = false;
    let filter = '';
    if (rawArg) {
      if (rawArg.toLowerCase() === 'all') {
        showAll = true;
      } else if (/^all\s+/i.test(rawArg)) {
        showAll = true;
        filter = rawArg.slice(4).trim().toLowerCase();
      } else {
        filter = rawArg.toLowerCase();
      }
    }
    const matchesFilter = (model: ModelInfo): boolean =>
      !filter || model.id.toLowerCase().includes(filter) || (model.label?.toLowerCase().includes(filter) ?? false);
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
      const endpoint = baseUrlForProvider(id, this.config.customBaseUrl);
      const checkText =
        id === 'ollama'
          ? `Checking Ollama at ${OLLAMA_BASE_URL} ...`
          : isLocalProvider(id)
            ? `Checking ${meta.label} at ${endpoint ?? ''} ...`
            : `Fetching models from ${meta.label} ...`;
      this.out(this.style.dim(checkText) + '\n');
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
      } else if (id === 'lmstudio') {
        this.out('LM Studio is running, but it has no models loaded.\n');
        this.out('Load a model in LM Studio, then try /models again.\n');
      } else if (id === 'llamacpp') {
        this.out('llama.cpp is running, but it did not list a model.\n');
        this.out('Start llama-server with a model, then try /models again.\n');
      } else if (id === 'openrouter' && !showAll) {
        this.out('OpenRouter did not list any free chat models right now. Use /models all to see every model.\n');
      } else {
        this.out('The provider returned no models.\n');
      }
      return;
    }

    if (id === 'openrouter') {
      const freeTotal = models.filter((model) => model.free).length;
      const candidates = (showAll ? [...models] : models.filter((model) => model.free))
        .filter(matchesFilter)
        .sort((a, b) => Number(Boolean(b.free)) - Number(Boolean(a.free)) || a.id.localeCompare(b.id));

      if (candidates.length === 0) {
        if (filter) {
          this.out(`No OpenRouter models match "${filter}".\n`);
          if (!showAll) this.out(`${this.style.dim(`Try /models all ${filter} to include paid models.`)}\n`);
          return;
        }
        this.out('OpenRouter did not list any free chat models right now. Use /models all to see every model.\n');
        return;
      }

      const limit = showAll ? 60 : 40;
      const header = filter
        ? showAll
          ? `OpenRouter chat models matching "${filter}" (${candidates.length}):`
          : `OpenRouter free chat models matching "${filter}" (${candidates.length}):`
        : showAll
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

    const sorted = [...models].filter(matchesFilter).sort((a, b) => a.id.localeCompare(b.id));
    if (sorted.length === 0) {
      this.out(`No ${meta.label} models match "${filter}".\n`);
      this.out(`${this.style.dim('Try /models to list all models.')}\n`);
      return;
    }
    const limit = isLocalProvider(id) ? 100 : 60;
    const header = filter
      ? `${meta.label} models matching "${filter}" (${sorted.length}):`
      : `${meta.label} models (${sorted.length}):`;
    this.out(`${this.style.bold(header)}\n`);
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
