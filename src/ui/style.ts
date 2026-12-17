export type ThemeName = 'hush' | 'dark' | 'light' | 'plain';

export interface ThemeInfo {
  name: ThemeName;
  label: string;
  description: string;
  colors: boolean;
}

export const THEME_NAMES: readonly ThemeName[] = ['hush', 'dark', 'light', 'plain'];

export const THEMES: Record<ThemeName, ThemeInfo> = {
  hush: { name: 'hush', label: 'Hush teal', description: 'Teal accent colours (default)', colors: true },
  dark: { name: 'dark', label: 'Dark', description: 'Bright cyan and blue for dark terminals', colors: true },
  light: { name: 'light', label: 'Light', description: 'Darker colours for light terminals', colors: true },
  plain: { name: 'plain', label: 'Plain', description: 'No colour or styling', colors: false },
};

export function isThemeName(value: string): value is ThemeName {
  return (THEME_NAMES as readonly string[]).includes(value);
}

/** Accept a theme name (case-insensitive) plus a few friendly aliases. */
export function parseThemeName(input: string): ThemeName | null {
  const value = input.trim().toLowerCase();
  if (isThemeName(value)) return value;
  if (value === 'default' || value === 'teal' || value === 'hush-teal') return 'hush';
  if (value === 'none' || value === 'no-color' || value === 'no-colour' || value === 'mono') return 'plain';
  return null;
}

export interface Style {
  readonly enabled: boolean;
  readonly theme: ThemeName;
  withTheme(theme: ThemeName): Style;
  bold(text: string): string;
  dim(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
  strike(text: string): string;
  cyan(text: string): string;
  green(text: string): string;
  yellow(text: string): string;
  red(text: string): string;
  magenta(text: string): string;
  teal(text: string): string;
  secondary(text: string): string;
  heading(text: string): string;
  subheading(text: string): string;
  code(text: string): string;
  codeBlock(text: string): string;
  fence(text: string): string;
  bullet(text: string): string;
  quote(text: string): string;
  link(text: string): string;
}

interface Palette {
  accent: string;
  accent2: string;
  success: string;
  warning: string;
  error: string;
  heading: string;
  subheading: string;
  code: string;
  codeBlock: string;
  fence: string;
  bullet: string;
  quote: string;
  link: string;
}

const PALETTES: Record<ThemeName, Palette> = {
  hush: {
    accent: '38;5;37',
    accent2: '38;5;44',
    success: '38;5;78',
    warning: '38;5;179',
    error: '38;5;203',
    heading: '1;38;5;37',
    subheading: '1;38;5;44',
    code: '38;5;80',
    codeBlock: '38;5;79',
    fence: '38;5;30',
    bullet: '38;5;37',
    quote: '38;5;66',
    link: '4;38;5;37',
  },
  dark: {
    accent: '38;5;39',
    accent2: '38;5;81',
    success: '38;5;42',
    warning: '38;5;214',
    error: '38;5;203',
    heading: '1;38;5;39',
    subheading: '1;38;5;81',
    code: '38;5;117',
    codeBlock: '38;5;109',
    fence: '38;5;240',
    bullet: '38;5;39',
    quote: '38;5;245',
    link: '4;38;5;39',
  },
  light: {
    accent: '38;5;24',
    accent2: '38;5;29',
    success: '38;5;28',
    warning: '38;5;130',
    error: '38;5;160',
    heading: '1;38;5;24',
    subheading: '1;38;5;29',
    code: '38;5;25',
    codeBlock: '38;5;23',
    fence: '38;5;244',
    bullet: '38;5;24',
    quote: '38;5;240',
    link: '4;38;5;24',
  },
  plain: {
    accent: '',
    accent2: '',
    success: '',
    warning: '',
    error: '',
    heading: '',
    subheading: '',
    code: '',
    codeBlock: '',
    fence: '',
    bullet: '',
    quote: '',
    link: '',
  },
};

const plain = (text: string): string => text;

/** Tiny ANSI helper. Respects NO_COLOR, TERM=dumb, the theme and non-TTY output. */
export function createStyle(
  output: { isTTY?: boolean } = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
  theme: ThemeName = 'hush',
): Style {
  const baseEnabled = Boolean(output.isTTY) && env.NO_COLOR === undefined && env.TERM !== 'dumb';
  const colorsOn = baseEnabled && THEMES[theme].colors;
  const make = (params: string) => (colorsOn ? (text: string) => `\x1b[${params}m${text}\x1b[0m` : plain);
  const palette = PALETTES[theme];
  return {
    enabled: colorsOn,
    theme,
    withTheme: (next) => createStyle(output, env, next),
    bold: make('1'),
    dim: make('2'),
    italic: make('3'),
    underline: make('4'),
    strike: make('9'),
    cyan: make(palette.accent),
    green: make(palette.success),
    yellow: make(palette.warning),
    red: make(palette.error),
    magenta: make(palette.accent2),
    teal: make(palette.accent),
    secondary: make(palette.accent2),
    heading: make(palette.heading),
    subheading: make(palette.subheading),
    code: make(palette.code),
    codeBlock: make(palette.codeBlock),
    fence: make(palette.fence),
    bullet: make(palette.bullet),
    quote: make(palette.quote),
    link: make(palette.link),
  };
}

export const plainStyle: Style = createStyle({ isTTY: false }, {}, 'plain');
