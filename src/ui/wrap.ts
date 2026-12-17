const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

/** Width of visible characters, ignoring ANSI escape sequences. */
export function visibleWidth(text: string): number {
  return [...text.replace(ANSI_RE, '')].length;
}

/** Pick a safe terminal width. */
export function resolveColumns(columns?: number, fallback = 80): number {
  if (typeof columns === 'number' && Number.isFinite(columns) && columns >= 20) return Math.floor(columns);
  return fallback;
}

function wrapLine(line: string, width: number): string[] {
  if (line.length === 0) return [''];
  if (line.length <= width) return [line];
  const out: string[] = [];
  let rest = line;
  while (rest.length > width) {
    let cut = rest.lastIndexOf(' ', width);
    if (cut <= 0) cut = width;
    const head = rest.slice(0, cut);
    out.push(head);
    rest = rest.slice(cut);
    if (rest.startsWith(' ')) rest = rest.slice(1);
  }
  if (rest.length > 0 || out.length === 0) out.push(rest);
  return out;
}

/**
 * Wrap text to a width. Keeps explicit newlines, wraps at spaces and breaks
 * overlong words so no output line goes past the width.
 */
export function wrapText(text: string, width: number): string[] {
  const limit = Number.isFinite(width) && width > 0 ? Math.floor(width) : 80;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) out.push(...wrapLine(line, limit));
  return out;
}

/** Wrap text and join the lines with newlines. */
export function wrapOutput(text: string, width: number): string {
  return wrapText(text, width).join('\n');
}
