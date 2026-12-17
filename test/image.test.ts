import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { KeyhushError } from '../src/errors.js';
import {
  MAX_IMAGE_BYTES,
  VISION_PROVIDERS,
  formatImageSize,
  imageNotSupportedError,
  loadImageAttachment,
  providerSupportsImages,
} from '../src/image.js';
import { makeTempDir } from './helpers.js';

function pngBytes(extra = 'png'): Buffer {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(extra)]);
}

function jpegBytes(extra = 'jpeg'): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(extra)]);
}

function gifBytes(extra = 'gif'): Buffer {
  return Buffer.concat([Buffer.from('GIF89a'), Buffer.from(extra)]);
}

function webpBytes(extra = 'webp'): Buffer {
  return Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from(extra)]);
}

async function writeTemp(t: Parameters<typeof makeTempDir>[0], name: string, bytes: Buffer | string): Promise<string> {
  const dir = await makeTempDir(t);
  const file = path.join(dir, name);
  await writeFile(file, bytes);
  return file;
}

test('loadImageAttachment loads PNG, JPEG, GIF and WebP by magic bytes', async (t) => {
  const cases: Array<{ name: string; bytes: Buffer; mime: string }> = [
    { name: 'photo.png', bytes: pngBytes(), mime: 'image/png' },
    { name: 'photo.jpg', bytes: jpegBytes(), mime: 'image/jpeg' },
    { name: 'photo.gif', bytes: gifBytes(), mime: 'image/gif' },
    { name: 'photo.webp', bytes: webpBytes(), mime: 'image/webp' },
  ];
  for (const entry of cases) {
    const file = await writeTemp(t, entry.name, entry.bytes);
    const loaded = await loadImageAttachment(file);
    assert.equal(loaded.path, file);
    assert.equal(loaded.name, entry.name);
    assert.equal(loaded.mimeType, entry.mime);
    assert.equal(loaded.bytes, entry.bytes.byteLength);
    assert.equal(loaded.dataBase64, entry.bytes.toString('base64'));
    assert.deepEqual(loaded.image, {
      name: entry.name,
      mimeType: entry.mime,
      dataBase64: entry.bytes.toString('base64'),
    });
  }
});

test('loadImageAttachment resolves relative paths, quotes and a custom cwd', async (t) => {
  const dir = await makeTempDir(t);
  const nested = path.join(dir, 'pics');
  await mkdir(nested);
  const bytes = pngBytes('nested');
  await writeFile(path.join(nested, 'cat.png'), bytes);

  const relative = await loadImageAttachment('./pics/cat.png', dir);
  assert.equal(relative.path, path.join(nested, 'cat.png'));
  assert.equal(relative.dataBase64, bytes.toString('base64'));

  const quoted = await loadImageAttachment(`"${path.join(nested, 'cat.png')}"`, dir);
  assert.equal(quoted.name, 'cat.png');
});

test('loadImageAttachment gives clear errors for missing files, folders, empty files and non-images', async (t) => {
  const dir = await makeTempDir(t);

  await assert.rejects(
    () => loadImageAttachment(path.join(dir, 'nope.png'), dir),
    (error: unknown) => error instanceof KeyhushError && /Image not found/.test(error.message),
  );

  await assert.rejects(
    () => loadImageAttachment(dir, dir),
    (error: unknown) => error instanceof KeyhushError && /folder, not an image file/.test(error.message),
  );

  const empty = await writeTemp(t, 'empty.png', Buffer.alloc(0));
  await assert.rejects(
    () => loadImageAttachment(empty),
    (error: unknown) => error instanceof KeyhushError && /empty/.test(error.message),
  );

  const text = await writeTemp(t, 'notes.txt', 'just text, not an image');
  await assert.rejects(
    () => loadImageAttachment(text),
    (error: unknown) => error instanceof KeyhushError && /not a supported image/.test(error.message),
  );

  const svg = await writeTemp(t, 'logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  await assert.rejects(
    () => loadImageAttachment(svg),
    (error: unknown) => error instanceof KeyhushError && /not a supported image/.test(error.message),
  );

  const disguised = await writeTemp(t, 'fake.jpg', 'this is not a jpeg');
  await assert.rejects(
    () => loadImageAttachment(disguised),
    (error: unknown) => error instanceof KeyhushError && /not a supported image/.test(error.message),
  );

  await assert.rejects(
    () => loadImageAttachment('   '),
    (error: unknown) => error instanceof KeyhushError && /Enter an image path/.test(error.message),
  );
});

test('loadImageAttachment refuses images over the size cap with a clear message', async (t) => {
  const file = await writeTemp(t, 'huge.png', Buffer.alloc(MAX_IMAGE_BYTES + 1, 0x41));
  await assert.rejects(
    () => loadImageAttachment(file),
    (error: unknown) => {
      assert.ok(error instanceof KeyhushError);
      assert.match(error.message, /too large/);
      assert.match(error.message, /limit is 5 MB/);
      return true;
    },
  );
});

test('image support helpers list vision providers and explain unsupported ones', () => {
  for (const id of ['openai', 'anthropic', 'gemini', 'openrouter', 'ollama', 'custom'] as const) {
    assert.equal(providerSupportsImages(id), true, id);
    assert.ok(VISION_PROVIDERS.includes(id));
    assert.equal(imageNotSupportedError(id), '');
  }
  assert.equal(providerSupportsImages('groq'), false);
  assert.equal(VISION_PROVIDERS.includes('groq'), false);
  const message = imageNotSupportedError('groq');
  assert.match(message, /Groq does not support images/);
  assert.match(message, /\/provider/);
  assert.match(message, /\/image off/);
});

test('formatImageSize prints readable sizes', () => {
  assert.equal(formatImageSize(0), '0 bytes');
  assert.equal(formatImageSize(1), '1 byte');
  assert.equal(formatImageSize(512), '512 bytes');
  assert.equal(formatImageSize(245 * 1024), '245 KB');
  assert.equal(formatImageSize(Math.round(1.2 * 1024 * 1024)), '1.2 MB');
  assert.equal(formatImageSize(MAX_IMAGE_BYTES), '5 MB');
});
