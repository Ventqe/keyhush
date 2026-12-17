/** Tab completion for chat slash commands and their arguments. */

export interface CompletionContext {
  /** Configured model targets in `provider:model` form. */
  targets?: readonly string[];
}

export interface CompletionResult {
  line: string;
  cursor: number;
  matched: boolean;
  suggestions: string[];
}

export const SLASH_COMMANDS: readonly string[] = [
  '/a11y',
  '/clear',
  '/compare',
  '/cost',
  '/doctor',
  '/duo',
  '/exit',
  '/help',
  '/image',
  '/memory',
  '/model',
  '/models',
  '/provider',
  '/quit',
  '/status',
  '/swarm',
  '/theme',
  '/undo',
];

const PROVIDER_OPTIONS: readonly string[] = [
  'anthropic',
  'cerebras',
  'custom',
  'deepseek',
  'gemini',
  'groq',
  'llamacpp',
  'lmstudio',
  'mistral',
  'ollama',
  'openai',
  'openrouter',
  'together',
  'xai',
];

const THEME_OPTIONS: readonly string[] = ['hush', 'dark', 'light', 'plain', 'contrast'];

const TARGET_COMMANDS = new Set(['compare', 'duo', 'swarm', 'model']);

interface ArgumentSpec {
  candidates: readonly string[];
  singleToken: boolean;
}

const ARGUMENT_SPECS: Record<string, ArgumentSpec> = {
  a11y: { candidates: ['on', 'off'], singleToken: true },
  cost: { candidates: ['cap', 'off'], singleToken: true },
  memory: { candidates: ['init'], singleToken: true },
  models: { candidates: ['all'], singleToken: true },
  provider: { candidates: PROVIDER_OPTIONS, singleToken: true },
  theme: { candidates: THEME_OPTIONS, singleToken: true },
};

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function tokenStartIn(before: string): number {
  const length = before.length;
  if (length === 0) return 0;
  const last = before[length - 1] ?? '';
  if (/\s|,|\|/.test(last)) return length;
  if (last === '>' && before[length - 2] === '-') return length;
  let index = length;
  while (index > 0) {
    const ch = before[index - 1] ?? '';
    if (/\s|,|\|/.test(ch)) break;
    if (ch === '>' && before[index - 2] === '-') break;
    index--;
  }
  return index;
}

function tokenEndIn(line: string, start: number): number {
  let index = start;
  while (index < line.length) {
    const ch = line[index] ?? '';
    if (/\s|,|\|/.test(ch)) break;
    if (ch === '-' && line[index + 1] === '>') break;
    index++;
  }
  return index;
}

function replaceToken(
  line: string,
  cursor: number,
  tokenStart: number,
  tokenEnd: number,
  candidates: readonly string[],
): CompletionResult {
  const prefix = line.slice(tokenStart, cursor);
  const matches = sortedUnique(candidates.filter((candidate) => candidate.startsWith(prefix)));
  if (matches.length === 0) {
    return { line, cursor, matched: false, suggestions: [] };
  }
  if (matches.length > 1) {
    return { line, cursor, matched: true, suggestions: matches };
  }
  const match = matches[0] ?? '';
  const before = line.slice(0, tokenStart);
  const after = line.slice(tokenEnd);
  if (after.startsWith(' ')) {
    return {
      line: `${before}${match}${after}`,
      cursor: tokenStart + match.length + 1,
      matched: true,
      suggestions: matches,
    };
  }
  return {
    line: `${before}${match} ${after}`,
    cursor: tokenStart + match.length + 1,
    matched: true,
    suggestions: matches,
  };
}

/**
 * Compute a Tab completion at the cursor.
 *
 * - A unique match rewrites the token and adds a trailing space.
 * - Several matches leave the line unchanged and return sorted suggestions.
 * - No match leaves the line unchanged and returns matched: false.
 */
export function getCompletion(
  line: string,
  cursor: number,
  context: CompletionContext = {},
): CompletionResult {
  const safeCursor = Math.max(0, Math.min(cursor, line.length));
  const beforeCursor = line.slice(0, safeCursor);
  const leading = /^\s*/.exec(line)?.[0].length ?? 0;
  if (!line.startsWith('/', leading)) {
    return { line, cursor: safeCursor, matched: false, suggestions: [] };
  }

  const commandEnd = (() => {
    let index = leading;
    while (index < line.length && !/\s/.test(line[index] ?? '')) index++;
    return index;
  })();
  const commandToken = line.slice(leading, commandEnd);

  // Completing the command name itself.
  if (safeCursor <= commandEnd) {
    return replaceToken(line, safeCursor, leading, commandEnd, SLASH_COMMANDS);
  }

  const command = commandToken.slice(1).toLowerCase();
  const whitespaceEnd = (() => {
    let index = commandEnd;
    while (index < line.length && /\s/.test(line[index] ?? '')) index++;
    return index;
  })();

  const argBefore = line.slice(whitespaceEnd, safeCursor);

  if (TARGET_COMMANDS.has(command)) {
    const targets = context.targets ?? [];
    if (targets.length === 0) {
      return { line, cursor: safeCursor, matched: false, suggestions: [] };
    }
    const relativeStart = tokenStartIn(argBefore);
    const tokenStart = whitespaceEnd + relativeStart;
    const tokenEnd = tokenEndIn(line, tokenStart);
    return replaceToken(line, safeCursor, tokenStart, tokenEnd, targets);
  }

  if (command === 'cost') {
    const trimmed = argBefore.trimStart();
    const firstTokenMatch = /^([^\s,|]+)(\s+)(.*)$/.exec(argBefore);
    if (firstTokenMatch && firstTokenMatch[1]?.toLowerCase() === 'cap') {
      const capEnd = whitespaceEnd + (firstTokenMatch[1]?.length ?? 0) + (firstTokenMatch[2]?.length ?? 0);
      const secondBefore = line.slice(capEnd, safeCursor);
      if (/\s/.test(secondBefore.trimStart())) {
        return { line, cursor: safeCursor, matched: false, suggestions: [] };
      }
      const relativeStart = tokenStartIn(secondBefore);
      const tokenStart = capEnd + relativeStart;
      const tokenEnd = tokenEndIn(line, tokenStart);
      return replaceToken(line, safeCursor, tokenStart, tokenEnd, ['off']);
    }
    if (trimmed.length === 0 || !/\s/.test(trimmed)) {
      const relativeStart = tokenStartIn(argBefore);
      const tokenStart = whitespaceEnd + relativeStart;
      const tokenEnd = tokenEndIn(line, tokenStart);
      return replaceToken(line, safeCursor, tokenStart, tokenEnd, ['cap', 'off']);
    }
    return { line, cursor: safeCursor, matched: false, suggestions: [] };
  }

  const spec = ARGUMENT_SPECS[command];
  if (!spec) {
    return { line, cursor: safeCursor, matched: false, suggestions: [] };
  }

  const leadingTrimmed = argBefore.trimStart();
  if (leadingTrimmed.length === 0) {
    const tokenStart = safeCursor;
    const tokenEnd = tokenEndIn(line, tokenStart);
    return replaceToken(line, safeCursor, tokenStart, tokenEnd, spec.candidates);
  }
  if (/\s/.test(leadingTrimmed)) {
    return { line, cursor: safeCursor, matched: false, suggestions: [] };
  }
  const relativeStart = tokenStartIn(argBefore);
  const tokenStart = whitespaceEnd + relativeStart;
  const tokenEnd = tokenEndIn(line, tokenStart);
  return replaceToken(line, safeCursor, tokenStart, tokenEnd, spec.candidates);
}
