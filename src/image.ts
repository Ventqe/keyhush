import { readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { KeyhushError } from './errors.js';
import { PROVIDERS } from './providers/catalog.js';
import type { ImagePart, ProviderId } from './providers/types.js';

/** Images larger than this are refused with a clear message. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export const SUPPORTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;

/** Providers whose chat API accepts image parts. Groq is excluded on purpose. */
export const VISION_PROVIDERS: readonly ProviderId[] = ['openai', 'anthropic', 'gemini', 'openrouter', 'ollama', 'custom'];

export interface LoadedImage {
  /** Absolute path on this PC. */
  path: string;
  /** File name only. */
  name: string;
  /** Type detected from the file bytes, never from the file extension. */
  mimeType: string;
  bytes: number;
  dataBase64: string;
  /** Ready to attach to a ChatMessage. */
  image: ImagePart;
}

export function providerSupportsImages(provider: ProviderId): boolean {
  return VISION_PROVIDERS.includes(provider);
}

/** Friendly text for providers that cannot take images. Empty string when supported. */
export function imageNotSupportedError(provider: ProviderId): string {
  if (providerSupportsImages(provider)) return '';
  const label = PROVIDERS[provider]?.label ?? provider;
  return `${label} does not support images in keyhush. Switch provider with /provider, or remove the image with /image off.`;
}

/** Human-readable size, for example "512 bytes", "245 KB", "1.2 MB". */
export function formatImageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 bytes';
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? '' : 's'}`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    const text = kb >= 100 ? kb.toFixed(0) : kb.toFixed(1);
    return `${text.replace(/\.0$/, '')} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1).replace(/\.0$/, '')} MB`;
}

function detectImageType(buffer: Buffer): (typeof SUPPORTED_IMAGE_TYPES)[number] | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.length >= 6) {
    const header = buffer.subarray(0, 6).toString('ascii');
    if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function cleanInputPath(raw: string): string {
  let value = raw.trim();
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      value = value.slice(1, -1).trim();
    }
  }
  return value;
}

function resolvePath(input: string, cwd: string): string {
  if (input === '~') return os.homedir();
  if (input.startsWith('~/') || input.startsWith('~\\')) return path.join(os.homedir(), input.slice(2));
  return path.isAbsolute(input) ? path.normalize(input) : path.resolve(cwd, input);
}

/**
 * Load a local image for the next chat message.
 * Checks the path, file type by magic bytes, and size cap. Never logs file data.
 */
export async function loadImageAttachment(inputPath: string, cwd: string = process.cwd()): Promise<LoadedImage> {
  const cleaned = cleanInputPath(inputPath);
  if (!cleaned) {
    throw new KeyhushError('Enter an image path.', { hint: 'Example: /image ./photo.png' });
  }

  const absolute = resolvePath(cleaned, cwd);
  let info;
  try {
    info = await stat(absolute);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new KeyhushError(`Image not found: ${absolute}. Check the path and try again.`, {
        hint: 'Use a path on this PC, for example /image ./photo.png',
      });
    }
    throw new KeyhushError(`Could not open image file: ${absolute}. Check the permissions and try again.`);
  }

  if (info.isDirectory()) {
    throw new KeyhushError(`That path is a folder, not an image file: ${absolute}.`, {
      hint: 'Give the full file name, for example /image ./pictures/cat.png',
    });
  }
  if (!info.isFile()) {
    throw new KeyhushError(`That path is not a regular file: ${absolute}.`);
  }
  if (info.size === 0) {
    throw new KeyhushError(`That image file is empty: ${absolute}.`);
  }
  if (info.size > MAX_IMAGE_BYTES) {
    throw new KeyhushError(
      `That image is too large (${formatImageSize(info.size)}). The limit is ${formatImageSize(MAX_IMAGE_BYTES)}.`,
      { hint: 'Resize or crop the image, then try again.' },
    );
  }

  let buffer: Buffer;
  try {
    buffer = await readFile(absolute);
  } catch {
    throw new KeyhushError(`Could not read image file: ${absolute}. Check the permissions and try again.`);
  }
  if (buffer.byteLength === 0) {
    throw new KeyhushError(`That image file is empty: ${absolute}.`);
  }
  if (buffer.byteLength > MAX_IMAGE_BYTES) {
    throw new KeyhushError(
      `That image is too large (${formatImageSize(buffer.byteLength)}). The limit is ${formatImageSize(MAX_IMAGE_BYTES)}.`,
      { hint: 'Resize or crop the image, then try again.' },
    );
  }

  const mimeType = detectImageType(buffer);
  if (!mimeType) {
    throw new KeyhushError('That file is not a supported image. Use PNG, JPEG, GIF or WebP.', {
      hint: `File: ${path.basename(absolute)}`,
    });
  }

  const name = path.basename(absolute);
  const dataBase64 = buffer.toString('base64');
  return {
    path: absolute,
    name,
    mimeType,
    bytes: buffer.byteLength,
    dataBase64,
    image: { name, mimeType, dataBase64 },
  };
}
