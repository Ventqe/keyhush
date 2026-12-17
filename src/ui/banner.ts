import { PROVIDERS } from '../providers/catalog.js';
import type { ProviderId } from '../providers/types.js';
import { APP_NAME, VERSION } from '../version.js';
import type { Style } from './style.js';

/** Small hush mascot: a round blob with a keyhole face and a little key on top. */
export const MASCOT_ART = [
  '     ╭─╮',
  '  ╭──┴─┴──╮',
  '  │   ◉   │',
  '  ╰┬─────┬╯',
  '   ╰──┬──╯',
] as const;

export interface BannerOptions {
  provider: ProviderId;
  model: string | null;
  width?: number;
  /** Screen reader mode: skip the decorative welcome banner. */
  accessible?: boolean;
}

/** Welcome banner for chat start. Compact enough for small terminals. */
export function renderBanner(style: Style, options: BannerOptions): string {
  if (options.accessible || style.accessible) return '';
  const width = options.width && options.width > 0 ? options.width : 80;
  const providerLabel = PROVIDERS[options.provider].label;
  const model = options.model ?? '(no model selected)';
  const lines: string[] = [''];

  MASCOT_ART.forEach((art, index) => {
    const label = index === 2 ? `  ${style.teal('hush')}` : '';
    lines.push(`  ${style.teal(art)}${label}`);
  });

  lines.push('');
  lines.push(`  ${style.teal('*')} ${style.heading('Welcome to keyhush!')}`);
  lines.push(`  ${style.dim('Private AI chat for any model. Ask me anything.')}`);
  lines.push('');
  lines.push(
    `  ${style.dim(`${APP_NAME} v${VERSION}`)}  ${style.teal('·')}  ${providerLabel}  ${style.teal('·')}  ${model}`,
  );
  const hint =
    width >= 72
      ? `  ${style.teal('/help')} for commands  ${style.dim('·')}  ${style.teal('/theme')} for colours  ${style.dim('·')}  ${style.teal('/exit')} to quit`
      : `  ${style.teal('/help')} commands  ${style.dim('·')}  ${style.teal('/theme')} colours`;
  lines.push(hint);
  lines.push('');

  return `${lines.join('\n')}\n`;
}
