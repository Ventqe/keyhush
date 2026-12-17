import type { Config } from './config/config.js';
import { KeyhushError } from './errors.js';
import { PROVIDER_IDS, PROVIDERS, parseProviderId } from './providers/catalog.js';
import type { ProviderId } from './providers/types.js';

export interface ModelTarget {
  provider: ProviderId;
  model: string;
}

export function formatModelTarget(target: ModelTarget): string {
  return `${target.provider}:${target.model}`;
}

function hasControlChars(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(text);
}

function stripQuotes(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/** Clean one model ID: strip surrounding quotes and reject spaces, control characters and overlong IDs. */
export function normalizeModelId(raw: string): string {
  const text = stripQuotes(raw);
  if (!text) throw new KeyhushError('Enter a model ID, for example gpt-6-luna.');
  if (hasControlChars(text) || /\s/.test(text)) {
    throw new KeyhushError('Model IDs cannot contain spaces, line breaks or control characters.', {
      hint: 'Use the model ID exactly as listed, for example /model gpt-6-luna.',
    });
  }
  if (text.length > 300) throw new KeyhushError('That model ID is too long (300 characters max).');
  return text;
}

export function parseModelTarget(raw: string, currentProvider: ProviderId): ModelTarget {
  const text = stripQuotes(raw);
  if (!text) throw new KeyhushError('Enter a model, for example provider:model or a model ID.');
  if (hasControlChars(text)) throw new KeyhushError('Model IDs cannot contain line breaks or control characters.');
  if (text.length > 300) throw new KeyhushError('That model ID is too long (300 characters max).');

  const colon = text.indexOf(':');
  if (colon > 0) {
    const prefix = text.slice(0, colon);
    const provider = parseProviderId(prefix);
    if (provider) {
      const modelRaw = text.slice(colon + 1).trim();
      if (!modelRaw) {
        throw new KeyhushError(`Model ID is missing after ${prefix}:. Use provider:model, for example groq:openai/gpt-oss-120b.`);
      }
      const model = normalizeModelId(modelRaw);
      return { provider, model };
    }
  }

  return { provider: currentProvider, model: normalizeModelId(text) };
}

export function parseModelList(raw: string, currentProvider: ProviderId): ModelTarget[] {
  const text = raw.trim();
  if (!text) throw new KeyhushError('Enter at least one model, separated by | or comma.');
  const parts = text.split(/\s*[|,]\s*/);
  if (parts.some((part) => !part.trim())) {
    throw new KeyhushError('Enter at least one model, separated by | or comma.');
  }
  return parts.map((part) => parseModelTarget(part, currentProvider));
}

function isProviderQualifiedTarget(text: string): boolean {
  const trimmed = text.trim();
  const colon = trimmed.indexOf(':');
  if (colon <= 0) return false;
  return parseProviderId(trimmed.slice(0, colon)) !== null && trimmed.slice(colon + 1).trim().length > 0;
}

const EMPTY_LIST_MESSAGE = 'Enter at least one model, separated by | or comma.';
const ARROW_SIDES_MESSAGE = 'Add the swarm models before -> and one merger model after it.';
const ONE_MERGER_MESSAGE = 'Choose one merger model after ->, for example /swarm a, b, c -> d :: task.';

function splitFirstWhitespace(text: string): { token: string; rest: string } {
  const trimmed = text.trim();
  const match = /\s+/.exec(trimmed);
  if (!match || match.index <= 0) return { token: trimmed, rest: '' };
  return {
    token: trimmed.slice(0, match.index),
    rest: trimmed.slice(match.index).trim(),
  };
}

/**
 * Split a loose pipe list (no `::`) into model tokens plus an optional trailing
 * task. Only the last part may contain a task after whitespace. Returns null
 * when an earlier part contains whitespace, so a normal question with a pipe
 * is not mistaken for a model list.
 */
function splitPipeListLoose(raw: string): { tokens: string[]; task?: string } | null {
  const parts = raw.split('|').map((part) => part.trim());
  if (parts.some((part) => !part)) {
    throw new KeyhushError(EMPTY_LIST_MESSAGE);
  }
  if (parts.length < 2) return null;
  for (let index = 0; index < parts.length - 1; index++) {
    if (/\s/.test(parts[index]!)) return null;
  }
  const last = splitFirstWhitespace(parts[parts.length - 1]!);
  if (!last.token) return null;
  return {
    tokens: [...parts.slice(0, -1), last.token],
    ...(last.rest ? { task: last.rest } : {}),
  };
}

const QUALIFIED_COMMA_RE =
  /^([^\s,|]+:[^\s,|]+(?:\s*,\s*[^\s,|]+:[^\s,|]+)+)(?:\s+([\s\S]+))?$/;

/**
 * Match a leading comma-separated list of provider-qualified targets plus an
 * optional trailing task. Returns null when the text is not such a list.
 */
function parseQualifiedCommaSpec(
  raw: string,
  currentProvider: ProviderId,
): { models: ModelTarget[]; task?: string } | null {
  const text = raw.trim();
  const match = QUALIFIED_COMMA_RE.exec(text);
  if (!match) return null;
  const listRaw = match[1] ?? '';
  const tokens = listRaw.split(',').map((token) => token.trim());
  if (tokens.length < 2 || tokens.some((token) => !isProviderQualifiedTarget(token))) return null;
  const models = tokens.map((token) => parseModelTarget(token, currentProvider));
  const task = (match[2] ?? '').trim();
  return task ? { models, task } : { models };
}

export type CompareInput =
  | { kind: 'show' }
  | { kind: 'set'; models: ModelTarget[] }
  | { kind: 'run'; models: ModelTarget[] | null; question: string };

const COMPARE_MODEL_COUNT_MESSAGE = 'Compare needs exactly 2 models. Separate them with | or comma.';

function assertDistinctCompareModels(models: readonly ModelTarget[]): void {
  const seen = new Set<string>();
  for (const model of models) {
    const key = formatModelTarget(model);
    if (seen.has(key)) {
      throw new KeyhushError('Compare needs two different models.', {
        hint: 'Choose a different provider or model for each side.',
      });
    }
    seen.add(key);
  }
}

export function parseCompareInput(arg: string, currentProvider: ProviderId): CompareInput {
  const text = arg.trim();
  if (!text) return { kind: 'show' };

  const sep = text.indexOf('::');
  if (sep !== -1) {
    const left = text.slice(0, sep).trim();
    const question = text.slice(sep + 2).trim();
    if (!left) throw new KeyhushError('Add two models before ::, for example /compare groq:model | openrouter:model :: question.');
    if (!question) throw new KeyhushError('Add a question after ::.');
    const models = parseModelList(left, currentProvider);
    if (models.length !== 2) throw new KeyhushError(COMPARE_MODEL_COUNT_MESSAGE);
    assertDistinctCompareModels(models);
    return { kind: 'run', models, question };
  }

  if (text.includes('|')) {
    const split = splitPipeListLoose(text);
    if (!split) return { kind: 'run', models: null, question: text };
    const models = split.tokens.map((token) => parseModelTarget(token, currentProvider));
    if (models.length !== 2) throw new KeyhushError(COMPARE_MODEL_COUNT_MESSAGE);
    assertDistinctCompareModels(models);
    return split.task ? { kind: 'run', models, question: split.task } : { kind: 'set', models };
  }

  if (text.includes(',')) {
    const parsed = parseQualifiedCommaSpec(text, currentProvider);
    if (parsed) {
      if (parsed.models.length !== 2) throw new KeyhushError(COMPARE_MODEL_COUNT_MESSAGE);
      assertDistinctCompareModels(parsed.models);
      return parsed.task
        ? { kind: 'run', models: parsed.models, question: parsed.task }
        : { kind: 'set', models: parsed.models };
    }
  }

  return { kind: 'run', models: null, question: text };
}

export type DuoInput =
  | { kind: 'show' }
  | { kind: 'set'; models: ModelTarget[] }
  | { kind: 'run'; models: ModelTarget[] | null; question: string };

const DUO_MODEL_COUNT_MESSAGE = 'Duo needs exactly 2 models: a writer and a checker, separated by | or comma.';

export function parseDuoInput(arg: string, currentProvider: ProviderId): DuoInput {
  const text = arg.trim();
  if (!text) return { kind: 'show' };

  const sep = text.indexOf('::');
  if (sep !== -1) {
    const left = text.slice(0, sep).trim();
    const question = text.slice(sep + 2).trim();
    if (!left) throw new KeyhushError('Add two models before ::, for example /duo writer | checker :: task.');
    if (!question) throw new KeyhushError('Add a task after ::.');
    const models = parseModelList(left, currentProvider);
    if (models.length !== 2) throw new KeyhushError(DUO_MODEL_COUNT_MESSAGE);
    return { kind: 'run', models, question };
  }

  if (text.includes('|')) {
    const split = splitPipeListLoose(text);
    if (!split) return { kind: 'run', models: null, question: text };
    const models = split.tokens.map((token) => parseModelTarget(token, currentProvider));
    if (models.length !== 2) throw new KeyhushError(DUO_MODEL_COUNT_MESSAGE);
    return split.task ? { kind: 'run', models, question: split.task } : { kind: 'set', models };
  }

  return { kind: 'run', models: null, question: text };
}

export type SwarmInput =
  | { kind: 'show' }
  | { kind: 'set'; models: ModelTarget[]; merger?: ModelTarget }
  | { kind: 'run'; models: ModelTarget[] | null; merger?: ModelTarget; question: string };

function validateSwarmModels(models: ModelTarget[]): ModelTarget[] {
  if (models.length < 3) {
    throw new KeyhushError('Swarm needs at least 3 models. Separate them with | or comma.');
  }
  const seen = new Set<string>();
  for (const model of models) {
    const key = formatModelTarget(model);
    if (seen.has(key)) throw new KeyhushError('Use different models for /swarm.');
    seen.add(key);
  }
  return models;
}

function splitSwarmArrow(spec: string): { main: string; mergerRaw?: string } {
  const first = spec.indexOf('->');
  if (first === -1) return { main: spec.trim() };
  const second = spec.indexOf('->', first + 2);
  if (second !== -1) throw new KeyhushError('Use only one -> to choose a merger model, for example /swarm a, b, c -> d :: task.');
  const main = spec.slice(0, first).trim();
  const mergerRaw = spec.slice(first + 2).trim();
  if (!main || !mergerRaw) throw new KeyhushError(ARROW_SIDES_MESSAGE);
  if (/[|,]/.test(mergerRaw)) throw new KeyhushError(ONE_MERGER_MESSAGE);
  return { main, mergerRaw };
}

function parseSwarmSpec(spec: string, currentProvider: ProviderId): { models: ModelTarget[]; merger?: ModelTarget } {
  const { main, mergerRaw } = splitSwarmArrow(spec);
  const models = validateSwarmModels(parseModelList(main, currentProvider));
  if (mergerRaw !== undefined) {
    return { models, merger: parseModelTarget(mergerRaw, currentProvider) };
  }
  return { models };
}

/** Parse a no-`::` swarm pipe list with an optional `-> merger` and trailing task. */
function parseSwarmPipeLoose(text: string, currentProvider: ProviderId): SwarmInput | null {
  const firstArrow = text.indexOf('->');
  if (firstArrow !== -1) {
    const mainRaw = text.slice(0, firstArrow).trim();
    const after = text.slice(firstArrow + 2).trim();
    const mainParts = mainRaw.split('|').map((part) => part.trim());
    const validPrefix =
      mainRaw.includes('|') &&
      mainParts.length >= 2 &&
      mainParts.every((part) => part.length > 0 && !/\s/.test(part));
    if (validPrefix) {
      if (!after) throw new KeyhushError(ARROW_SIDES_MESSAGE);
      const { token: mergerToken, rest: task } = splitFirstWhitespace(after);
      if (!mergerToken) throw new KeyhushError(ARROW_SIDES_MESSAGE);
      if (/[|,]/.test(mergerToken)) throw new KeyhushError(ONE_MERGER_MESSAGE);
      const models = validateSwarmModels(mainParts.map((token) => parseModelTarget(token, currentProvider)));
      const merger = parseModelTarget(mergerToken, currentProvider);
      return task ? { kind: 'run', models, merger, question: task } : { kind: 'set', models, merger };
    }
  }

  const split = splitPipeListLoose(text);
  if (!split) return null;
  const models = validateSwarmModels(split.tokens.map((token) => parseModelTarget(token, currentProvider)));
  return split.task ? { kind: 'run', models, question: split.task } : { kind: 'set', models };
}

/** Parse a no-`::` provider-qualified comma swarm list with optional `-> merger` and task. */
function parseSwarmCommaLoose(text: string, currentProvider: ProviderId): SwarmInput | null {
  const firstArrow = text.indexOf('->');
  if (firstArrow !== -1) {
    const mainRaw = text.slice(0, firstArrow).trim();
    const after = text.slice(firstArrow + 2).trim();
    const mainParsed = parseQualifiedCommaSpec(mainRaw, currentProvider);
    if (mainParsed && !mainParsed.task) {
      if (!after) throw new KeyhushError(ARROW_SIDES_MESSAGE);
      const { token: mergerToken, rest: task } = splitFirstWhitespace(after);
      if (!mergerToken) throw new KeyhushError(ARROW_SIDES_MESSAGE);
      if (/[|,]/.test(mergerToken)) throw new KeyhushError(ONE_MERGER_MESSAGE);
      const models = validateSwarmModels(mainParsed.models);
      const merger = parseModelTarget(mergerToken, currentProvider);
      return task ? { kind: 'run', models, merger, question: task } : { kind: 'set', models, merger };
    }
  }

  const parsed = parseQualifiedCommaSpec(text, currentProvider);
  if (!parsed) return null;
  const models = validateSwarmModels(parsed.models);
  return parsed.task ? { kind: 'run', models, question: parsed.task } : { kind: 'set', models };
}

export function parseSwarmInput(arg: string, currentProvider: ProviderId): SwarmInput {
  const text = arg.trim();
  if (!text) return { kind: 'show' };

  const sep = text.indexOf('::');
  if (sep !== -1) {
    const left = text.slice(0, sep).trim();
    const question = text.slice(sep + 2).trim();
    if (!left) throw new KeyhushError('Add the swarm models before ::, for example /swarm a, b, c :: task.');
    if (!question) throw new KeyhushError('Add a task after ::.');
    const parsed = parseSwarmSpec(left, currentProvider);
    return {
      kind: 'run',
      models: parsed.models,
      ...(parsed.merger ? { merger: parsed.merger } : {}),
      question,
    };
  }

  if (text.includes('|')) {
    return parseSwarmPipeLoose(text, currentProvider) ?? { kind: 'run', models: null, question: text };
  }

  if (text.includes(',')) {
    return parseSwarmCommaLoose(text, currentProvider) ?? { kind: 'run', models: null, question: text };
  }

  return { kind: 'run', models: null, question: text };
}

/** All provider/model targets present in config (no key checks). */
export function configuredTargets(config: Config): ModelTarget[] {
  const targets: ModelTarget[] = [];
  const seen = new Set<string>();
  for (const id of PROVIDER_IDS) {
    const model = (config.models[id] ?? PROVIDERS[id].defaultModel ?? '').trim();
    if (!model) continue;
    if (id === 'custom' && !config.customBaseUrl) continue;
    const target: ModelTarget = { provider: id, model };
    const key = formatModelTarget(target);
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(target);
  }
  return targets;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function collapseReply(text: string, maxChars = 280): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return '(empty reply)';
  const limit = Math.max(1, Math.floor(maxChars));
  if (normalized.length <= limit) return normalized;
  return `${normalized.slice(0, limit).trimEnd()}... (${normalized.length} chars total)`;
}

export function checkerPrompt(task: string, draft: string, writerLabel?: string): string {
  const lines = [
    'You are the checker. Review the draft answer below for the task.',
    'Find mistakes, missing facts, unsafe advice and code bugs.',
    'Give a clear verdict: PASS or NEEDS FIXES.',
    'Then list the concrete fixes in a short numbered list.',
    '',
    'Task:',
    task,
    '',
    writerLabel ? `Draft answer from ${writerLabel}:` : 'Draft answer:',
    draft,
    '',
    'If the draft is correct, say PASS and note anything worth keeping. If not, say NEEDS FIXES and show what to change.',
  ];
  return lines.join('\n');
}

export function mergerPrompt(task: string, replies: ReadonlyArray<{ target: ModelTarget; text: string }>): string {
  const lines = [
    'You are merging several model replies to one task into one clear final answer.',
    'Keep the best parts of each reply. Fix contradictions. If the replies really disagree, say so clearly.',
    'Return only the final answer, with no mention of these instructions.',
    '',
    'Task:',
    task,
    '',
  ];
  if (replies.length === 0) {
    lines.push('No model replies were provided. Answer the task directly using your best judgement.');
  } else {
    lines.push('Replies:');
    for (const reply of replies) {
      lines.push(`[${formatModelTarget(reply.target)}]`);
      lines.push(reply.text);
      lines.push('');
    }
    lines.push('Write the merged final answer now.');
  }
  return lines.join('\n');
}
