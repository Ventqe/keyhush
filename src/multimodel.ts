import { PROVIDER_IDS } from './providers/catalog.js';
import type { ProviderId } from './providers/types.js';
import { KeyhushError } from './errors.js';

export interface ModelTarget {
  provider: ProviderId;
  model: string;
}

export const COMPARE_MODEL_COUNT = 2;
export const DUO_MODEL_COUNT = 2;
export const SWARM_MIN_MODELS = 3;
export const SWARM_MAX_MODELS = 6;

export type MultiInputKind = 'show' | 'set' | 'run';

export interface MultiInput {
  kind: MultiInputKind;
  models: ModelTarget[] | null;
  merger?: ModelTarget;
  question: string;
}

export interface CompareInput {
  kind: MultiInputKind;
  models: ModelTarget[] | null;
  question: string;
}

export interface DuoInput {
  kind: MultiInputKind;
  models: ModelTarget[] | null;
  question: string;
}

export interface SwarmInput {
  kind: MultiInputKind;
  models: ModelTarget[] | null;
  merger?: ModelTarget;
  question: string;
}

export type LlmReplayOutcome =
  | { ok: true; text: string; durationMs: number }
  | { ok: false; error: unknown; durationMs: number };

export interface ReplayTracker {
  label: string;
  target: ModelTarget;
  outcome: LlmReplayOutcome | null;
  startedAt: number;
  finishedAt: number | null;
  live: boolean;
  seenText: boolean;
}

const TARGET_IDS: readonly ProviderId[] = PROVIDER_IDS;

function stripControl(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]/g, '');
}

export function formatModelTarget(target: ModelTarget): string {
  return `${target.provider}:${target.model}`;
}

function validateModelId(model: string, provider: ProviderId): string {
  const clean = stripControl(model).trim();
  if (!clean) {
    throw new KeyhushError(`The model name after ${provider}: is missing. Try ${provider}:<model-id>.`, {
      hint: 'Example: groq:openai/gpt-oss-120b',
    });
  }
  if (/\s/.test(clean)) {
    throw new KeyhushError(`The model name for ${provider} contains spaces: "${clean}". Use one model ID with no spaces.`, {
      hint: 'Example: ollama:qwen3:8b or openrouter:meta-llama/llama-3.3-70b-instruct',
    });
  }
  if (clean.length > 300) {
    throw new KeyhushError('That model name is too long. Use a shorter model ID.', {
      hint: 'Model IDs must be 300 characters or fewer.',
    });
  }
  return clean;
}

/**
 * Parse one target such as `groq:openai/gpt-oss-120b`, `qwen3:8b` for
 * Ollama, or a bare model ID that uses the active provider.
 */
export function parseModelTarget(raw: string, fallbackProvider: ProviderId): ModelTarget {
  const input = stripControl(raw).trim();
  if (!input) {
    throw new KeyhushError('A model name is missing. Use provider:model or a model ID.', {
      hint: 'Example: groq:openai/gpt-oss-120b',
    });
  }

  const colon = input.indexOf(':');
  if (colon > 0) {
    const maybeProvider = input.slice(0, colon).trim().toLowerCase();
    const rest = input.slice(colon + 1).trim();
    const lowerProvider = maybeProvider === 'claude' ? 'anthropic' : maybeProvider === 'google' ? 'gemini' : maybeProvider;
    if ((TARGET_IDS as readonly string[]).includes(lowerProvider)) {
      return { provider: lowerProvider as ProviderId, model: validateModelId(rest, lowerProvider as ProviderId) };
    }
    // If the text before the colon is not a provider, treat the whole thing as
    // a model ID for the fallback provider (Ollama IDs contain colons).
    if (lowerProvider === 'openai' || lowerProvider === 'groq' || lowerProvider === 'openrouter') {
      return {
        provider: lowerProvider as ProviderId,
        model: validateModelId(rest, lowerProvider as ProviderId),
      };
    }
    return { provider: fallbackProvider, model: validateModelId(input, fallbackProvider) };
  }

  return { provider: fallbackProvider, model: validateModelId(input, fallbackProvider) };
}

export function parseModelList(raw: string, fallbackProvider: ProviderId): ModelTarget[] {
  const parts = raw
    .split(/[|,]/)
    .map((part) => part.trim())
    .filter((part, index, all) => {
      if (part) return true;
      return all.length === 1 && index === 0 ? true : false;
    });
  if (parts.length === 1 && raw.includes('|')) {
    // Preserve explicit empty parts so `a | | b` gives a clear error.
    const rawParts = raw.split(/[|,]/);
    if (rawParts.some((part) => !part.trim())) {
      throw new KeyhushError('A model name is missing in the list. Use modelA | modelB or a comma list.', {
        hint: 'Example: groq:a, openrouter:b',
      });
    }
  }
  if (raw.split(/[|,]/).some((part) => !part.trim())) {
    throw new KeyhushError('A model name is missing in the list. Use modelA | modelB or a comma list.', {
      hint: 'Example: groq:a, openrouter:b',
    });
  }
  const rawParts = raw.split(/[|,]/);
  const targets = rawParts.map((part) => parseModelTarget(part.trim(), fallbackProvider));
  if (targets.length === 0) {
    throw new KeyhushError('No models were given. List at least one model.', {
      hint: 'Example: groq:a, openrouter:b',
    });
  }
  return targets;
}

function splitTaskAfterModels(raw: string, marker: '::' = '::'): { head: string; task: string; explicit: boolean } {
  const trimmed = stripControl(raw).trim();
  const index = trimmed.indexOf(marker);
  if (index >= 0) {
    return {
      head: trimmed.slice(0, index).trim(),
      task: trimmed.slice(index + marker.length).trim(),
      explicit: true,
    };
  }
  return { head: trimmed, task: '', explicit: false };
}

export function parseCompareInput(raw: string, fallbackProvider: ProviderId): CompareInput {
  const trimmed = stripControl(raw).trim();
  if (!trimmed) return { kind: 'show', models: null, question: '' };
  const { head, task, explicit } = splitTaskAfterModels(trimmed);
  if (explicit) {
    if (!task) throw new KeyhushError('Add a question after :: for /compare.', { hint: 'Example: /compare modelA | modelB :: why is the sky blue?' });
    if (!head) throw new KeyhushError('Add two models before :: for /compare.', { hint: 'Example: /compare modelA | modelB :: question' });
    const models = parseModelList(head, fallbackProvider);
    requireCount(models, COMPARE_MODEL_COUNT, '/compare', 'exactly 2 different models');
    return { kind: 'run', models, question: task };
  }
  const loose = splitLooseModelList(trimmed, fallbackProvider, 'compare');
  if (loose) {
    const { models, task: looseTask } = loose;
    requireCount(models, COMPARE_MODEL_COUNT, '/compare', 'exactly 2 different models');
    return { kind: 'run', models, question: looseTask };
  }
  if (looksLikeModelList(trimmed)) {
    const models = parseModelList(trimmed, fallbackProvider);
    requireCount(models, COMPARE_MODEL_COUNT, '/compare', 'exactly 2 different models');
    return { kind: 'set', models, question: '' };
  }
  return { kind: 'run', models: null, question: trimmed };
}

export function parseDuoInput(raw: string, fallbackProvider: ProviderId): DuoInput {
  const trimmed = stripControl(raw).trim();
  if (!trimmed) return { kind: 'show', models: null, question: '' };
  const { head, task, explicit } = splitTaskAfterModels(trimmed);
  if (explicit) {
    if (!task) throw new KeyhushError('Add a task after :: for /duo.', { hint: 'Example: /duo writer | checker :: review this function' });
    if (!head) throw new KeyhushError('Add writer and checker models before :: for /duo.', { hint: 'Example: /duo writer | checker :: task' });
    const models = parseModelList(head, fallbackProvider);
    requireCount(models, DUO_MODEL_COUNT, '/duo', 'exactly 2 different models');
    return { kind: 'run', models, question: task };
  }
  const loose = splitLooseModelList(trimmed, fallbackProvider, 'duo');
  if (loose) {
    const { models, task: looseTask } = loose;
    requireCount(models, DUO_MODEL_COUNT, '/duo', 'exactly 2 different models');
    return { kind: 'run', models, question: looseTask };
  }
  if (looksLikeModelList(trimmed)) {
    const models = parseModelList(trimmed, fallbackProvider);
    requireCount(models, DUO_MODEL_COUNT, '/duo', 'exactly 2 different models');
    return { kind: 'set', models, question: '' };
  }
  return { kind: 'run', models: null, question: trimmed };
}

export function parseSwarmInput(raw: string, fallbackProvider: ProviderId): SwarmInput {
  const trimmed = stripControl(raw).trim();
  if (!trimmed) return { kind: 'show', models: null, question: '' };
  const { head, task, explicit } = splitTaskAfterModels(trimmed);
  if (explicit) {
    if (!task) throw new KeyhushError('Add a task after :: for /swarm.', { hint: 'Example: /swarm a | b | c :: write a plan' });
    if (!head) throw new KeyhushError('Add at least 3 worker models before :: for /swarm.', { hint: 'Example: /swarm a | b | c -> merger :: task' });
    const parsed = parseSwarmHead(head, fallbackProvider);
    return { kind: 'run', models: parsed.models, merger: parsed.merger, question: task };
  }
  const loose = splitLooseModelList(trimmed, fallbackProvider, 'swarm');
  if (loose) {
    return { kind: 'run', models: loose.models, merger: loose.merger, question: loose.task };
  }
  if (looksLikeModelList(trimmed)) {
    const parsed = parseSwarmHead(trimmed, fallbackProvider);
    return { kind: 'set', models: parsed.models, merger: parsed.merger, question: '' };
  }
  return { kind: 'run', models: null, question: trimmed };
}

function parseSwarmHead(head: string, fallbackProvider: ProviderId): { models: ModelTarget[]; merger?: ModelTarget } {
  const arrows = head.split('->');
  if (arrows.length > 2) {
    throw new KeyhushError('Use only one -> in /swarm to choose the merger.', { hint: 'Example: /swarm a | b | c -> d' });
  }
  const modelPart = arrows[0]!.trim();
  const mergerPart = arrows[1]?.trim();
  if (arrows.length === 2 && !mergerPart) {
    throw new KeyhushError('Add a merger model after -> for /swarm.', { hint: 'Example: /swarm a | b | c -> merger' });
  }
  if (!modelPart) {
    throw new KeyhushError('Add at least 3 worker models before -> for /swarm.', { hint: 'Example: /swarm a | b | c -> d' });
  }
  const models = parseModelList(modelPart, fallbackProvider);
  if (models.length < SWARM_MIN_MODELS) {
    throw new KeyhushError(`/swarm needs at least 3 different worker models (got ${models.length}).`, {
      hint: 'Example: /swarm groq:a, openrouter:b, ollama:c -> openai:d :: task',
    });
  }
  if (models.length > SWARM_MAX_MODELS) {
    throw new KeyhushError(`/swarm accepts at most ${SWARM_MAX_MODELS} worker models (got ${models.length}).`, {
      hint: `Keep the fan-out small to control cost. Pick ${SWARM_MAX_MODELS} or fewer models.`,
    });
  }
  ensureDistinct(models, '/swarm');
  let merger: ModelTarget | undefined;
  if (mergerPart) {
    merger = parseModelTarget(mergerPart, fallbackProvider);
  }
  return merger ? { models, merger } : { models };
}

function requireCount(models: ModelTarget[], expected: number, command: string, description: string): void {
  if (models.length !== expected) {
    throw new KeyhushError(`${command} needs ${description} (got ${models.length}).`, {
      hint: command === '/compare'
        ? 'Example: /compare groq:openai/gpt-oss-120b, openrouter:meta-llama/llama-3.3-70b-instruct :: question'
        : 'Example: /duo groq:openai/gpt-oss-120b | openrouter:meta-llama/llama-3.3-70b-instruct :: task',
    });
  }
  ensureDistinct(models, command);
}

function ensureDistinct(models: ModelTarget[], command: string): void {
  const seen = new Set<string>();
  for (const model of models) {
    const key = formatModelTarget(model).toLowerCase();
    if (seen.has(key)) {
      throw new KeyhushError(`${command} needs different models; ${formatModelTarget(model)} is listed more than once.`, {
        hint: 'Pick a different model or provider for each slot.',
      });
    }
    seen.add(key);
  }
}

function looksLikeModelList(text: string): boolean {
  if (text.includes('|')) return true;
  const parts = text.split(',').map((part) => part.trim());
  if (parts.length < 2) return false;
  return parts.every((part) => /^[a-z][a-z0-9-]*:\S+$/i.test(part));
}

function splitPipeListLoose(raw: string): { head: string; task: string } | null {
  if (!raw.includes('|')) return null;
  const pipeParts = raw.split('|').map((part) => part.trim());
  if (pipeParts.some((part) => !part)) return null;
  const lastIndex = pipeParts.length - 1;
  const last = pipeParts[lastIndex]!;
  const tokens = last.split(/\s+/);
  for (let i = 1; i < tokens.length; i += 1) {
    const candidate = tokens.slice(0, i).join(' ');
    const rest = tokens.slice(i).join(' ').trim();
    const fullLast = tokens.slice(0, i).join(' ');
    if (!looksLikeModelToken(candidate, true) || !rest) continue;
    const modelParts = [...pipeParts.slice(0, lastIndex), fullLast];
    if (modelParts.every((part) => looksLikeModelToken(part, true))) {
      return { head: modelParts.join(' | '), task: rest };
    }
  }
  return null;
}

function splitCommaListLoose(raw: string): { head: string; task: string } | null {
  const commaParts = raw.split(',');
  if (commaParts.length < 2) return null;
  const first = commaParts[0]!.trim();
  if (!isQualifiedModel(first)) return null;
  // Build qualified comma parts until the first unqualified token starts the task.
  const modelParts: string[] = [first];
  let task = '';
  for (let index = 1; index < commaParts.length; index += 1) {
    const part = commaParts[index]!.trim();
    if (!part) return null;
    if (task) {
      task += ', ' + part;
      continue;
    }
    if (isQualifiedModel(part)) {
      modelParts.push(part);
      continue;
    }
    // Unqualified part: could be `openrouter:b task words, more words` or `task, more`.
    const tokens = part.split(/\s+/);
    const qualifiedEnd = tokens.findIndex((token, tokenIndex) => {
      if (tokenIndex === 0) return false;
      // A task starts where a word is not part of a model ID; model IDs contain
      // / : - . _ and letters/digits, so a plain word with a space before it is enough.
      return !looksLikeModelToken(tokens.slice(0, tokenIndex).join(' '), true) || true;
    });
    void qualifiedEnd;
    let splitAt = -1;
    for (let i = 1; i < tokens.length; i += 1) {
      const candidate = tokens.slice(0, i).join(' ');
      if (!looksLikeModelToken(candidate, true)) break;
      // Stop at the first split where the candidate still looks like a full ID
      // and the remaining words exist; model IDs rarely contain spaces, so the
      // first candidate is generally correct.
      splitAt = i;
      break;
    }
    if (splitAt < 0) return null;
    const modelPart = tokens.slice(0, splitAt).join(' ');
    const rest = tokens.slice(splitAt).join(' ').trim();
    if (!modelPart || !rest) return null;
    modelParts.push(modelPart);
    task = rest;
    // Re-attach later comma parts; only the last list item may hold the task.
    if (index !== commaParts.length - 1) {
      return null;
    }
  }
  if (!task || modelParts.length < 2) return null;
  return { head: modelParts.join(', '), task };
}

function splitArrowLoose(raw: string, fallbackProvider: ProviderId): { head: string; task: string } | null {
  const arrowIndex = raw.indexOf('->');
  if (arrowIndex < 0) return null;
  const beforeArrow = raw.slice(0, arrowIndex).trim();
  const afterArrow = raw.slice(arrowIndex + 2).trim();
  if (!beforeArrow || !afterArrow || afterArrow.includes('->')) return null;
  const mergerInfo = splitLastModelToken(afterArrow, fallbackProvider);
  if (!mergerInfo) return null;
  const merger = parseModelTarget(mergerInfo.model, fallbackProvider);
  const head = `${beforeArrow} -> ${mergerInfo.model}`;
  return { head, task: mergerInfo.task };
}

function splitLastModelToken(text: string, _fallbackProvider: ProviderId): { model: string; task: string } | null {
  const tokens = text.split(/\s+/);
  if (tokens.length < 1) return null;
  // Try the longest prefix that is a single model token (no spaces).
  const first = tokens[0]!;
  if (!looksLikeModelToken(first, true)) return null;
  const task = tokens.slice(1).join(' ').trim();
  return { model: first, task };
}

function isQualifiedModel(text: string): boolean {
  return /^[a-z][a-z0-9-]*:\S+$/i.test(text);
}

function looksLikeModelToken(text: string, requireQualifiedOrKnown: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (requireQualifiedOrKnown) {
    const colon = trimmed.indexOf(':');
    if (colon > 0) {
      const prefix = trimmed.slice(0, colon).toLowerCase();
      const provider = prefix === 'claude' ? 'anthropic' : prefix === 'google' ? 'gemini' : prefix;
      if ((TARGET_IDS as readonly string[]).includes(provider)) return true;
      // Unknown prefix (e.g. a word followed by punctuation) is not a model token
      // unless it looks like an Ollama model id for a fallback provider.
      return prefix.includes('-') || prefix.includes('/');
    }
    return /^[\w./-]+$/.test(trimmed);
  }
  return /^[^\s]+$/.test(trimmed);
}

function splitLooseModelList(
  raw: string,
  fallbackProvider: ProviderId,
  kind: 'compare' | 'duo' | 'swarm',
): { models: ModelTarget[]; merger?: ModelTarget; task: string } | null {
  if (kind === 'swarm') {
    const arrow = splitArrowLoose(raw, fallbackProvider);
    if (arrow) {
      const inner = splitLooseModelList(arrow.head, fallbackProvider, 'compare');
      // Re-parse the head with the swarm rules below by removing the arrow first.
      void inner;
      const pieces = arrow.head.split('->');
      const listPart = pieces[0]!.trim();
      const mergerPart = pieces[1]!.trim();
      const split = splitLooseModelList(listPart, fallbackProvider, 'compare');
      const models = split?.models ?? (looksLikeModelList(listPart) ? parseModelList(listPart, fallbackProvider) : null);
      if (models && models.length >= SWARM_MIN_MODELS) {
        ensureDistinct(models, '/swarm');
        if (models.length > SWARM_MAX_MODELS) {
          throw new KeyhushError(`/swarm accepts at most ${SWARM_MAX_MODELS} worker models (got ${models.length}).`, {
            hint: `Keep the fan-out small to control cost. Pick ${SWARM_MAX_MODELS} or fewer models.`,
          });
        }
        return {
          models,
          merger: parseModelTarget(mergerPart, fallbackProvider),
          task: splitArrowLoose(raw, fallbackProvider)?.task ?? arrow.task,
        };
      }
      // The list may contain more than 2 models (compare splitter does not cover that).
      const looseLoose = splitLooseListOnly(listPart, fallbackProvider);
      if (looseLoose && looseLoose.models.length >= SWARM_MIN_MODELS) {
        ensureDistinct(looseLoose.models, '/swarm');
        return {
          models: looseLoose.models,
          merger: parseModelTarget(mergerPart, fallbackProvider),
          task: arrow.task,
        };
      }
    }
  }
  const pipe = splitPipeListLoose(raw);
  if (pipe) {
    const models = parseModelList(pipe.head, fallbackProvider);
    if (kind === 'compare') requireCount(models, COMPARE_MODEL_COUNT, '/compare', 'exactly 2 different models');
    if (kind === 'duo') requireCount(models, DUO_MODEL_COUNT, '/duo', 'exactly 2 different models');
    if (kind === 'swarm' && models.length >= SWARM_MIN_MODELS) {
      if (models.length > SWARM_MAX_MODELS) {
        throw new KeyhushError(`/swarm accepts at most ${SWARM_MAX_MODELS} worker models (got ${models.length}).`, {
          hint: `Keep the fan-out small to control cost. Pick ${SWARM_MAX_MODELS} or fewer models.`,
        });
      }
      ensureDistinct(models, '/swarm');
    }
    if (kind !== 'swarm' || models.length > SWARM_MIN_MODELS) {
      return { models, task: pipe.task };
    }
    if (models.length === SWARM_MIN_MODELS - 1) {
      throw new KeyhushError('/swarm needs at least 3 different worker models.', {
        hint: 'Example: /swarm a | b | c :: task',
      });
    }
    return null;
  }
  if (kind === 'swarm') {
    const looseLoose = splitLooseListOnly(raw, fallbackProvider);
    if (looseLoose && looseLoose.task) {
      if (looseLoose.models.length >= SWARM_MIN_MODELS) {
        if (looseLoose.models.length > SWARM_MAX_MODELS) {
          throw new KeyhushError(`/swarm accepts at most ${SWARM_MAX_MODELS} worker models (got ${looseLoose.models.length}).`, {
            hint: `Keep the fan-out small to control cost. Pick ${SWARM_MAX_MODELS} or fewer models.`,
          });
        }
        ensureDistinct(looseLoose.models, '/swarm');
        return looseLoose;
      }
      if (looseLoose.models.length >= 2) {
        throw new KeyhushError('/swarm needs at least 3 different worker models.', {
          hint: 'Example: /swarm a | b | c :: task',
        });
      }
    }
    return null;
  }
  const comma = splitCommaListLoose(raw);
  if (comma) {
    const models = parseModelList(comma.head, fallbackProvider);
    if (kind === 'compare') requireCount(models, COMPARE_MODEL_COUNT, '/compare', 'exactly 2 different models');
    if (kind === 'duo') requireCount(models, DUO_MODEL_COUNT, '/duo', 'exactly 2 different models');
    if (kind === 'swarm' && models.length >= SWARM_MIN_MODELS) {
      if (models.length > SWARM_MAX_MODELS) {
        throw new KeyhushError(`/swarm accepts at most ${SWARM_MAX_MODELS} worker models (got ${models.length}).`, {
          hint: `Keep the fan-out small to control cost. Pick ${SWARM_MAX_MODELS} or fewer models.`,
        });
      }
      ensureDistinct(models, '/swarm');
    }
    if (kind !== 'swarm' || models.length > SWARM_MIN_MODELS) {
      return { models, task: comma.task };
    }
    if (models.length === SWARM_MIN_MODELS - 1) {
      throw new KeyhushError('/swarm needs at least 3 different worker models.', {
        hint: 'Example: /swarm a | b | c :: task',
      });
    }
    return null;
  }
  return null;
}

function splitLooseListOnly(raw: string, fallbackProvider: ProviderId): { models: ModelTarget[]; task: string } | null {
  if (raw.includes('|')) {
    const pipe = splitPipeListLoose(raw);
    if (pipe) {
      return { models: parseModelList(pipe.head, fallbackProvider), task: pipe.task };
    }
    return null;
  }
  if (raw.includes(',')) {
    const parts = raw.split(',');
    const first = parts[0]!.trim();
    if (!isQualifiedModel(first)) return null;
    const modelParts: string[] = [first];
    let task = '';
    const lastIndex = parts.length - 1;
    for (let index = 1; index < parts.length; index += 1) {
      const part = parts[index]!.trim();
      if (!part) return null;
      if (task) {
        task += ', ' + part;
        continue;
      }
      if (part === parts[lastIndex]?.trim()) {
        const tokens = part.split(/\s+/);
        let splitAt = -1;
        for (let i = 1; i < tokens.length; i += 1) {
          const candidate = tokens.slice(0, i).join(' ');
          if (!looksLikeModelToken(candidate, true)) break;
          splitAt = i;
          break;
        }
        if (splitAt < 0) {
          modelParts.push(part);
          continue;
        }
        const modelPart = tokens.slice(0, splitAt).join(' ');
        const rest = tokens.slice(splitAt).join(' ').trim();
        if (!looksLikeModelToken(modelPart, true) || !rest) return null;
        modelParts.push(modelPart);
        task = rest;
        continue;
      }
      if (!isQualifiedModel(part)) return null;
      modelParts.push(part);
    }
    if (!task) return null;
    return { models: parseModelList(modelParts.join(', '), fallbackProvider), task };
  }
  return null;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms';
  if (ms < 1) return '1ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function collapseReply(text: string, maxLength = 100): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '(empty reply)';
  if (cleaned.length <= maxLength) return cleaned;
  const total = text.trim().length;
  return `${cleaned.slice(0, maxLength).trimEnd()}... (${total} chars total)`;
}

export function parseDurationMs(value: number | string): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m)?\s*$/i.exec(value);
  if (!match) return 0;
  const amount = Number(match[1]);
  const unit = (match[2] ?? 'ms').toLowerCase();
  if (unit === 'm') return amount * 60_000;
  if (unit === 's') return amount * 1_000;
  return amount;
}

export function checkerPrompt(task: string, draft: string, writerLabel: string): string {
  return [
    'You are the checker in a two-model duo.',
    'Review the draft answer below for mistakes, missing facts, bad reasoning, unsafe advice, or wrong code.',
    'Give a clear verdict (PASS or NEEDS FIXES) and list concrete fixes. If the draft is correct, say so briefly and list no fixes.',
    '',
    `Task: ${task}`,
    '',
    `Draft from ${writerLabel}:`,
    draft,
    '',
    'Checker response format:',
    '1. Verdict: PASS or NEEDS FIXES',
    '2. Mistakes or risks found',
    '3. Fixes (short, concrete bullets)',
  ].join('\n');
}

export function mergerPrompt(task: string, replies: Array<{ target: ModelTarget; text: string }>): string {
  const parts = [
    'You are merging several model replies into one final answer.',
    'Keep the facts that are correct, remove mistakes and contradictions, and combine the best parts.',
    'Do not mention the other models unless it helps the answer. Reply with only the final answer.',
    '',
    `Task: ${task}`,
    '',
  ];
  if (replies.length === 0) {
    parts.push('No worker replies are available. Give a concise, careful answer to the task on your own.');
  } else {
    for (const reply of replies) {
      parts.push(`[${formatModelTarget(reply.target)}]`, reply.text.trim(), '');
    }
    parts.push('Write the merged final answer now.');
  }
  return parts.join('\n');
}

export function configuredTargets(config: {
  models: Record<ProviderId, string>;
  customBaseUrl?: string;
}): ModelTarget[] {
  const targets: ModelTarget[] = [];
  for (const provider of TARGET_IDS) {
    const model = config.models[provider];
    if (!model || !model.trim()) continue;
    if (provider === 'custom' && !config.customBaseUrl) continue;
    targets.push({ provider, model: model.trim() });
  }
  return targets;
}
