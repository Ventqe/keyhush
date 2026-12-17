export interface Style {
  readonly enabled: boolean;
  bold(text: string): string;
  dim(text: string): string;
  cyan(text: string): string;
  green(text: string): string;
  yellow(text: string): string;
  red(text: string): string;
  magenta(text: string): string;
}

const plain = (text: string): string => text;

/** Tiny ANSI helper. Respects NO_COLOR, TERM=dumb and non-TTY output. */
export function createStyle(output: { isTTY?: boolean } = process.stdout, env: NodeJS.ProcessEnv = process.env): Style {
  const enabled = Boolean(output.isTTY) && env.NO_COLOR === undefined && env.TERM !== 'dumb';
  const make = (code: number) => (enabled ? (text: string) => `\x1b[${code}m${text}\x1b[0m` : plain);
  return {
    enabled,
    bold: make(1),
    dim: make(2),
    cyan: make(36),
    green: make(32),
    yellow: make(33),
    red: make(31),
    magenta: make(35),
  };
}

export const plainStyle: Style = {
  enabled: false,
  bold: plain,
  dim: plain,
  cyan: plain,
  green: plain,
  yellow: plain,
  red: plain,
  magenta: plain,
};
