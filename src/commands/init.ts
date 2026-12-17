import { createDefaultConfig, saveConfig, withKeyScanShown, withProvider, type Config } from '../config/config.js';
import { formatKeyScan, scanSavedKeys, shouldSkipKeyScan } from '../config/key-scan.js';
import { normalizeApiKey, type KeyStore, type ResolvedKey, type SaveKeyResult } from '../config/key-store.js';
import type { ConfigPaths } from '../config/paths.js';
import { ProviderError, describeError, formatErrorText } from '../errors.js';
import { normalizeModelId } from '../multimodel.js';
import {
  LOCAL_PROVIDER_IDS,
  MORE_CLOUD_PROVIDER_IDS,
  OLLAMA_BASE_URL,
  POPULAR_PROVIDER_IDS,
  PROVIDERS,
  validateCustomBaseUrl,
} from '../providers/catalog.js';
import type { OllamaStatus } from '../providers/ollama.js';
import type { ModelInfo, ProviderId, Providers } from '../providers/types.js';
import { CancelledError, type AskOptions, type Choice, type Prompter } from '../ui/prompt.js';
import type { Style } from '../ui/style.js';

export interface InitDeps {
  existing: Config | null;
  paths: ConfigPaths;
  keys: KeyStore;
  providers: Providers;
  style: Style;
  env?: NodeJS.ProcessEnv;
  checkOllama?: () => Promise<OllamaStatus>;
  /** Skip the saved-key scan for this run (--skip-scan or KEYHUSH_SKIP_KEY_SCAN). */
  skipKeyScan?: boolean;
}

const NON_CHAT_GROQ = /(?:whisper|orpheus|tts|prompt-guard)/i;

/** Cloud providers that list models during setup (OpenRouter and Groq have their own flow). */
const LISTING_CLOUD_PROVIDERS: ReadonlySet<ProviderId> = new Set<ProviderId>([
  'deepseek',
  'mistral',
  'xai',
  'together',
  'cerebras',
  'qwen',
  'perplexity',
  'cohere',
  'fireworks',
  'deepinfra',
  'novita',
  'hyperbolic',
  'sambanova',
  'nvidia',
  'zai',
  'moonshot',
  'minimax',
  'siliconflow',
]);

function sourceLabel(info: ResolvedKey): string {
  if (info.source === 'env') return `environment variable ${info.envVar ?? 'variable'}`;
  if (info.source === 'keychain') return 'OS keychain';
  return 'owner-only file fallback';
}

function isAuthFailure(error: unknown): boolean {
  if (error instanceof ProviderError) {
    return error.kind === 'auth' || error.status === 401 || error.status === 403;
  }
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
}

function prioritize(models: readonly ModelInfo[], preferred: string): ModelInfo[] {
  return [...models].sort((a, b) => {
    const aPreferred = a.id === preferred ? 1 : 0;
    const bPreferred = b.id === preferred ? 1 : 0;
    return bPreferred - aPreferred || a.id.localeCompare(b.id);
  });
}

/** Guided setup. Returns true when a provider/model was saved. */
export async function runInit(deps: InitDeps, prompter: Prompter): Promise<boolean> {
  try {
    return await initFlow(deps, prompter);
  } catch (error) {
    if (error instanceof CancelledError) {
      prompter.say(`\n${deps.style.yellow('Setup cancelled.')}`);
      return false;
    }
    const info = describeError(error);
    prompter.say(`${deps.style.red('error:')} ${formatErrorText(info)}`);
    return false;
  }
}

async function initFlow(deps: InitDeps, prompter: Prompter): Promise<boolean> {
  const style = deps.style;
  const fresh = deps.existing === null;
  const existing = deps.existing ?? createDefaultConfig();
  const say = (text = ''): void => prompter.say(text);

  const ask = async (question: string, options?: AskOptions): Promise<string> => {
    const answer = await prompter.ask(question, options);
    if (answer === null) throw new CancelledError();
    return answer;
  };
  const askSecret = async (question: string): Promise<string> => {
    const answer = await prompter.askSecret(question);
    if (answer === null) throw new CancelledError();
    return answer;
  };
  const choose = async <T>(question: string, choices: readonly Choice<T>[], defaultIndex = 0): Promise<T> => {
    const picked = await prompter.choose(question, choices, defaultIndex);
    if (picked === null) throw new CancelledError();
    return picked;
  };

  const askModelText = async (fallback: string): Promise<string> => {
    for (;;) {
      const raw = await ask(
        fallback ? `Model ID [${fallback}]: ` : 'Model ID: ',
        fallback ? { defaultValue: fallback } : {},
      );
      try {
        return normalizeModelId(raw);
      } catch (error) {
        say(style.red(describeError(error).message));
      }
    }
  };

  const askModelChoice = async (models: readonly ModelInfo[], preferred: string, question: string): Promise<string> => {
    const ordered = prioritize(models, preferred).slice(0, 12);
    if (ordered.length === 0) return askModelText(preferred);
    const choices: Choice<string>[] = ordered.map((model) => ({
      label: model.id,
      value: model.id,
      ...(model.id === preferred ? { hint: 'recommended' } : model.free ? { hint: 'free' } : {}),
    }));
    choices.push({ label: 'Type another model ID', value: '__other__' });
    const defaultIndex = Math.max(0, ordered.findIndex((model) => model.id === preferred));
    const picked = await choose(question, choices, defaultIndex);
    return picked === '__other__' ? askModelText(preferred) : picked;
  };

  say(style.bold('keyhush setup'));
  say(style.dim('A key is saved in your OS keychain when available. It is never written into this project.'));
  say();

  // ---------- First-run masked key scan ----------
  if (!shouldSkipKeyScan(deps.env ?? process.env, deps.skipKeyScan)) {
    say(style.dim('Checking for saved API keys ...'));
    const scan = await scanSavedKeys(deps.keys);
    for (const line of formatKeyScan(scan, style)) say(line);
    say(style.dim('Skip this check with `keyhush init --skip-scan`.'));
    say();
  }

  // ---------- Provider menu (short first level so the list stays easy to scan) ----------
  type ProviderMenuValue = ProviderId | 'more-providers' | 'local-providers';
  const morePreview = MORE_CLOUD_PROVIDER_IDS.slice(0, 4)
    .map((id) => PROVIDERS[id].label)
    .join(', ');
  const providerChoices: Choice<ProviderMenuValue>[] = [
    ...POPULAR_PROVIDER_IDS.map((id): Choice<ProviderMenuValue> => ({
      label: PROVIDERS[id].label,
      value: id,
      hint: PROVIDERS[id].access,
    })),
    {
      label: 'More cloud providers',
      value: 'more-providers',
      hint: `${MORE_CLOUD_PROVIDER_IDS.length} providers: ${morePreview}, …`,
    },
    { label: 'Local models (no key)', value: 'local-providers', hint: 'Ollama, LM Studio, llama.cpp' },
    { label: 'Custom endpoint', value: 'custom', hint: PROVIDERS.custom.access },
  ];
  let defaultProvider: ProviderId = existing.provider;
  if (fresh) {
    let ollamaRunning = false;
    try {
      ollamaRunning = deps.checkOllama ? (await deps.checkOllama()).running : false;
    } catch {
      ollamaRunning = false;
    }
    // Fresh setup starts on a free option: local Ollama when it is running, otherwise Groq's free plan.
    defaultProvider = ollamaRunning ? 'ollama' : 'groq';
  }
  let currentIndex = providerChoices.findIndex((choice) => choice.value === defaultProvider);
  if (currentIndex === -1) {
    if (MORE_CLOUD_PROVIDER_IDS.includes(defaultProvider)) {
      currentIndex = providerChoices.findIndex((choice) => choice.value === 'more-providers');
    } else if (LOCAL_PROVIDER_IDS.includes(defaultProvider)) {
      currentIndex = providerChoices.findIndex((choice) => choice.value === 'local-providers');
    }
  }
  if (currentIndex === -1) currentIndex = 0;
  const pickedMenu = await choose('Choose a provider:', providerChoices, currentIndex);
  let provider: ProviderId;
  if (pickedMenu === 'more-providers') {
    const moreChoices: Choice<ProviderId>[] = MORE_CLOUD_PROVIDER_IDS.map((id) => ({
      label: PROVIDERS[id].label,
      value: id,
      hint: PROVIDERS[id].access,
    }));
    const moreDefault = Math.max(0, MORE_CLOUD_PROVIDER_IDS.indexOf(defaultProvider));
    provider = await choose('Choose a cloud provider:', moreChoices, moreDefault);
  } else if (pickedMenu === 'local-providers') {
    const localChoices: Choice<ProviderId>[] = LOCAL_PROVIDER_IDS.map((id) => ({
      label: PROVIDERS[id].label,
      value: id,
      hint: PROVIDERS[id].access,
    }));
    const localDefault = Math.max(0, LOCAL_PROVIDER_IDS.indexOf(defaultProvider));
    provider = await choose('Choose a local provider:', localChoices, localDefault);
  } else {
    // A typed value from a prompter can still be a direct provider id (used by tests and shortcuts).
    provider = pickedMenu;
  }
  say();

  // ---------- Local providers: no key ----------
  if (provider === 'ollama' || provider === 'lmstudio' || provider === 'llamacpp') {
    const meta = PROVIDERS[provider];
    const baseUrl = meta.baseUrl ?? '';
    const isOllama = provider === 'ollama';

    if (isOllama) {
      say(style.dim(`Checking Ollama at ${OLLAMA_BASE_URL} ...`));
      let status: OllamaStatus;
      try {
        status = deps.checkOllama ? await deps.checkOllama() : { running: false };
      } catch {
        status = { running: false };
      }
      if (!status.running) {
        say(style.red(`Ollama is not running at ${OLLAMA_BASE_URL}.`));
        say('Install it from https://ollama.com/download if needed, then start it with `ollama serve`.');
        say('Run `keyhush init` again after Ollama is running.');
        return false;
      }
      say(style.green(`Ollama is running${status.version ? ` (version ${status.version})` : ''}.`));
    } else {
      say(style.dim(`Checking ${meta.label} at ${baseUrl} ...`));
    }

    let models: ModelInfo[];
    try {
      models = await deps.providers[provider].listModels();
    } catch (error) {
      const info = describeError(error);
      say(`${style.red('error:')} ${formatErrorText(info)}`);
      return false;
    }
    if (models.length === 0) {
      if (isOllama) {
        say('Ollama is running, but it has no models installed.');
        say('Add one first, for example: ollama pull gemma4');
        say('Then run `keyhush init` again.');
      } else if (provider === 'lmstudio') {
        say('LM Studio is running, but it has no models loaded.');
        say('Load a model in LM Studio (Developer tab), then run `keyhush init` again.');
      } else {
        say('llama.cpp is running, but it did not list a model.');
        say('Start llama-server with a model, then run `keyhush init` again.');
      }
      return false;
    }

    const choices: Choice<string>[] = models.map((model) => ({ label: model.id, value: model.id }));
    const previousIndex = Math.max(0, models.findIndex((model) => model.id === existing.models[provider]));
    const question = isOllama ? 'Choose a local model:' : `Choose a model from ${meta.label}:`;
    const chosen = await choose(question, choices, previousIndex);
    const next = withProvider(existing, provider, chosen);
    await saveConfig(deps.paths, withKeyScanShown(next, true));

    say();
    say(style.green('Setup complete.'));
    say(`  provider  ${meta.label}`);
    say(`  model     ${chosen}`);
    say('  key       no key needed');
    say();
    say('Run `keyhush` to start chatting.');
    return true;
  }

  // ---------- Custom OpenAI-compatible endpoint ----------
  if (provider === 'custom') {
    let baseUrl = '';
    for (;;) {
      const raw = await ask('Base URL (OpenAI-compatible, usually ends in /v1): ');
      const checked = validateCustomBaseUrl(raw);
      if (checked.ok) {
        baseUrl = checked.url;
        break;
      }
      say(style.red(checked.error));
    }

    let existingInfo: ResolvedKey | null = null;
    try {
      existingInfo = await deps.keys.get('custom');
    } catch {
      existingInfo = null;
    }

    let rawKey = '';
    for (;;) {
      const promptText = existingInfo
        ? `Paste a new API key (hidden, press Enter to keep ${existingInfo.secret.toString()}): `
        : 'Paste an API key (hidden, press Enter to skip if the endpoint needs none): ';
      const entered = (await askSecret(promptText)).trim();
      if (!entered) {
        rawKey = '';
        break;
      }
      try {
        rawKey = normalizeApiKey(entered);
        break;
      } catch (error) {
        say(style.red(describeError(error).message));
      }
    }

    let saveResult: SaveKeyResult | null = null;
    if (rawKey) saveResult = await deps.keys.set('custom', rawKey);
    const effective = await deps.keys.get('custom');

    let listed: ModelInfo[] | null = null;
    let keyChecked = false;
    try {
      listed = await deps.providers.custom.listModels({ apiKey: effective?.secret, baseUrl });
      if (effective) keyChecked = true;
    } catch (error) {
      if (isAuthFailure(error)) {
        if (saveResult && effective?.source !== 'env') {
          await deps.keys.delete('custom').catch(() => undefined);
        }
        const info = describeError(error);
        say(`${style.red('error:')} ${formatErrorText(info)}`);
        say(
          saveResult && effective?.source !== 'env'
            ? 'The rejected key was removed and setup was not saved.'
            : 'Setup was not saved.',
        );
        return false;
      }
      const info = describeError(error);
      say(style.yellow('Could not list models from this endpoint:') + ` ${style.dim(info.message)}`);
    }

    let model: string;
    if (listed && listed.length > 0) {
      say(style.dim(`Found ${listed.length} model${listed.length === 1 ? '' : 's'} at ${new URL(baseUrl).host}.`));
      model = await askModelChoice(listed, existing.models.custom ?? '', 'Choose a model:');
    } else {
      model = await askModelText(existing.models.custom ?? '');
    }

    const next: Config = withKeyScanShown({ ...withProvider(existing, 'custom', model), customBaseUrl: baseUrl }, true);
    await saveConfig(deps.paths, next);

    say();
    say(style.green('Setup complete.'));
    say(`  provider  ${PROVIDERS.custom.label}`);
    say(`  endpoint  ${baseUrl}`);
    say(`  model     ${model}`);
    if (effective) {
      say(`  key       ${effective.secret.toString()} (${sourceLabel(effective)}${keyChecked ? '' : ', not checked'})`);
    } else {
      say('  key       no key (optional)');
    }
    if (saveResult?.source === 'file') {
      say(style.yellow(`  note      OS keychain unavailable. Key saved to ${deps.paths.credentialsFile} with owner-only permissions (0600).`));
    } else if (saveResult?.source === 'keychain' && effective?.source !== 'env') {
      say(style.dim('  note      Stored in your OS keychain.'));
    }
    if (effective?.source === 'env') {
      say(style.yellow(`  note      ${effective.envVar} is set and takes priority over saved keys.`));
    }
    say();
    say('Run `keyhush` to start chatting.');
    return true;
  }

  // ---------- Key-based cloud providers ----------
  const meta = PROVIDERS[provider];
  let existingInfo: ResolvedKey | null = null;
  try {
    existingInfo = await deps.keys.get(provider);
  } catch {
    existingInfo = null;
  }

  if (meta.keysUrl) say(`Get a key here: ${meta.keysUrl}`);
  let rawKey = '';
  for (;;) {
    const kept = existingInfo ? `press Enter to keep ${existingInfo.secret.toString()}` : 'required';
    const entered = (await askSecret(`Paste your ${meta.label} API key (hidden, ${kept}): `)).trim();
    if (!entered) {
      if (existingInfo) {
        rawKey = '';
        break;
      }
      say(style.red(`An API key is required for ${meta.label}.`));
      continue;
    }
    try {
      rawKey = normalizeApiKey(entered);
      break;
    } catch (error) {
      say(style.red(describeError(error).message));
    }
  }

  let saveResult: SaveKeyResult | null = null;
  if (rawKey) saveResult = await deps.keys.set(provider, rawKey);
  const effective = await deps.keys.get(provider);
  if (!effective) {
    say(style.red(`No ${meta.label} API key is available. Setup stopped.`));
    return false;
  }

  let keyChecked = false;
  const discardRejectedKey = async (error: unknown): Promise<false> => {
    const removeSaved = Boolean(saveResult) && effective.source !== 'env';
    if (removeSaved) {
      await deps.keys.delete(provider).catch(() => undefined);
    }
    const info = describeError(error);
    say(`${style.red('error:')} ${formatErrorText(info)}`);
    say(removeSaved ? 'The rejected key was removed and setup was not saved.' : 'Setup was not saved.');
    return false;
  };

  const preferred = existing.models[provider] ?? meta.defaultModel ?? '';
  let model: string;

  if (provider === 'openrouter') {
    try {
      const listed = await deps.providers.openrouter.listModels();
      const free = listed.filter((entry) => entry.free);
      if (free.length > 0) {
        say(style.dim(`OpenRouter lists ${free.length} free chat models. Showing up to 12; use /models in chat for the full list.`));
        model = await askModelChoice(free, preferred, 'Choose a free OpenRouter model:');
      } else {
        say(style.yellow('OpenRouter did not list any free chat models right now.'));
        model = await askModelText(preferred);
      }
    } catch (error) {
      if (isAuthFailure(error)) return await discardRejectedKey(error);
      const info = describeError(error);
      say(style.yellow('Saved the key, but could not list OpenRouter models:') + ` ${style.dim(info.message)}`);
      model = await askModelText(preferred);
    }
  } else if (provider === 'groq') {
    try {
      const listed = await deps.providers.groq.listModels({ apiKey: effective.secret });
      keyChecked = true;
      const chatModels = listed.filter((entry) => !NON_CHAT_GROQ.test(entry.id));
      const pool = chatModels.length > 0 ? chatModels : listed;
      if (pool.length > 0) {
        model = await askModelChoice(pool, preferred, 'Choose a Groq model:');
      } else {
        model = await askModelText(preferred);
      }
    } catch (error) {
      if (isAuthFailure(error)) return await discardRejectedKey(error);
      const info = describeError(error);
      say(style.yellow('Saved the key, but Groq did not return a model list:') + ` ${style.dim(info.message)}`);
      if (info.hint) say(style.dim(`  ${info.hint}`));
      model = await askModelText(preferred);
    }
  } else if (LISTING_CLOUD_PROVIDERS.has(provider)) {
    try {
      const listed = await deps.providers[provider].listModels({ apiKey: effective.secret });
      keyChecked = true;
      if (listed.length > 0) {
        say(style.dim(`Found ${listed.length} model${listed.length === 1 ? '' : 's'} at ${meta.label}.`));
        model = await askModelChoice(listed, preferred, `Choose a ${meta.label} model:`);
      } else {
        model = await askModelText(preferred);
      }
    } catch (error) {
      if (isAuthFailure(error)) return await discardRejectedKey(error);
      const info = describeError(error);
      say(style.yellow(`Saved the key, but ${meta.label} did not return a model list:`) + ` ${style.dim(info.message)}`);
      if (info.hint) say(style.dim(`  ${info.hint}`));
      model = await askModelText(preferred);
    }
  } else {
    // Providers without a model list cannot check the key here.
    model = await askModelText(preferred);
  }

  const next = withProvider(existing, provider, model);
  await saveConfig(deps.paths, withKeyScanShown(next, true));

  say();
  say(style.green('Setup complete.'));
  say(`  provider  ${meta.label}`);
  say(`  model     ${model}`);
  say(`  key       ${effective.secret.toString()} (${sourceLabel(effective)}${keyChecked ? '' : ', not checked'})`);
  if (saveResult?.source === 'file') {
    say(style.yellow(`  note      OS keychain unavailable. Key saved to ${deps.paths.credentialsFile} with owner-only permissions (0600).`));
  } else if (saveResult?.source === 'keychain' && effective.source !== 'env') {
    say(style.dim('  note      Stored in your OS keychain.'));
  }
  if (effective.source === 'env') {
    say(style.yellow(`  note      ${effective.envVar} is set and takes priority over saved keys.`));
  }
  say();
  say('Run `keyhush` to start chatting.');
  return true;
}
