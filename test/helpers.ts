import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { resolveConfigPaths, type ConfigPaths } from '../src/config/paths.js';
import type { LineInput } from '../src/ui/line-input.js';
import type { Style } from '../src/ui/style.js';

export async function makeTempDir(t: TestContext, prefix = 'keyhush-test-'): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

/** Config paths inside a temp folder, outside every repo. Never touches the real home folder. */
export async function makeSafePaths(t: TestContext): Promise<{ baseDir: string; paths: ConfigPaths }> {
  const base = await makeTempDir(t);
  const cwd = path.join(base, 'work');
  await mkdir(cwd, { recursive: true });
  const configDir = path.join(base, 'config');
  const paths = await resolveConfigPaths({
    cwd,
    env: { KEYHUSH_CONFIG_DIR: configDir },
    homeDir: base,
    platform: process.platform === 'win32' ? 'win32' : 'linux',
    packageRoot: path.join(base, 'pkg'),
  });
  return { baseDir: base, paths };
}

/** Keys are built at runtime so no complete fake key string sits in a source file. */
export function fakeOpenAIKey(suffix = '4f2a'): string {
  return ['sk', 'proj', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6', suffix].join('-');
}

export function fakeAnthropicKey(suffix = '9z8y'): string {
  return ['sk', 'ant', 'api03', 'B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q', suffix].join('-');
}

export function fakeOpenRouterKey(suffix = '2b3c'): string {
  return ['sk', 'or', 'v1', 'C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8', suffix].join('-');
}

export function fakeGroqKey(suffix = '7x6w'): string {
  return `gsk_${'AbCdEfGhIjKlMnOpQrStUvWxYz012345'}${suffix}`;
}

export function fakeGeminiKey(suffix = '3c4d'): string {
  return `AIza${'SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5pQ'}${suffix}`;
}

export function fakeCustomKey(suffix = 'beef'): string {
  return `tok_${'0123456789abcdefghijklmnop'}${suffix}`;
}

export function fakeDeepSeekKey(suffix = 'd5e6'): string {
  return ['sk', 'D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9', suffix].join('-');
}

export function fakeMistralKey(suffix = 'm1s2'): string {
  return `MistralFakeKey${'0123456789abcdefghijkl'}${suffix}`;
}

export function fakeXaiKey(suffix = 'x9y8'): string {
  return ['xai', 'G5h6I7j8K9l0M1n2O3p4Q5r6S7t8U9v0', suffix].join('-');
}

export function fakeTogetherKey(suffix = 't7g8'): string {
  return `together_${'0123456789abcdef0123456789abcdef'}${suffix}`;
}

export function fakeCerebrasKey(suffix = 'c3b4'): string {
  return ['csk', 'H6i7J8k9L0m1N2o3P4q5R6s7T8u9V0w1', suffix].join('-');
}

/** Simple scripted LineInput for chat tests. */
export class ScriptedInput implements LineInput {
  readonly interactive = false;
  private readonly lines: string[];
  private handler: (() => void) | null = null;
  closed = false;

  constructor(lines: readonly string[]) {
    this.lines = [...lines];
  }

  readonly styles: Style[] = [];

  next(): Promise<string | null> {
    if (this.closed) return Promise.resolve(null);
    return Promise.resolve(this.lines.length > 0 ? (this.lines.shift() ?? null) : null);
  }

  setStyle(style: Style): void {
    this.styles.push(style);
  }

  onInterrupt(handler: () => void): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
  }

  /** Simulate Ctrl+C. */
  interrupt(): void {
    this.handler?.();
  }
}
