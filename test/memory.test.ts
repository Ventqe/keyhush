import assert from 'node:assert/strict';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_MEMORY_BYTES,
  MEMORY_FILE_NAME,
  MEMORY_STARTER,
  createMemoryStarter,
  findMemoryFile,
  injectMemory,
  loadProjectMemory,
  memoryContextText,
} from '../src/memory.js';
import { makeTempDir } from './helpers.js';

test('findMemoryFile returns null when no KEYHUSH.md exists in the folder or above', async (t) => {
  const root = await makeTempDir(t);
  const nested = path.join(root, 'a', 'b');
  await mkdir(nested, { recursive: true });

  assert.equal(await findMemoryFile(nested), null);
  assert.equal(await loadProjectMemory(nested), null);
});

test('finds KEYHUSH.md in the current folder, parent and grandparent, and the nearest one wins', async (t) => {
  const root = await makeTempDir(t);
  const top = path.join(root, 'project');
  const middle = path.join(top, 'packages');
  const leaf = path.join(middle, 'app');
  await mkdir(leaf, { recursive: true });

  const topFile = path.join(top, MEMORY_FILE_NAME);
  await writeFile(topFile, '# Top memory\n', 'utf8');
  assert.equal(await findMemoryFile(leaf), topFile);

  const middleFile = path.join(middle, MEMORY_FILE_NAME);
  await writeFile(middleFile, '# Middle memory\n', 'utf8');
  assert.equal(await findMemoryFile(leaf), middleFile);

  const leafFile = path.join(leaf, MEMORY_FILE_NAME);
  await writeFile(leafFile, '# Leaf memory\n', 'utf8');
  assert.equal(await findMemoryFile(leaf), leafFile);

  const memory = await loadProjectMemory(leaf);
  assert.ok(memory);
  assert.equal(memory.path, leafFile);
  assert.equal(memory.displayPath, 'KEYHUSH.md');
  assert.equal(memory.content, '# Leaf memory\n');
  assert.equal(memory.truncated, false);
  assert.equal(memory.bytes, Buffer.byteLength('# Leaf memory\n'));
});

test('displayPath is relative for a parent file and a folder named KEYHUSH.md is ignored', async (t) => {
  const root = await makeTempDir(t);
  const project = path.join(root, 'project');
  const child = path.join(project, 'src', 'deep');
  await mkdir(child, { recursive: true });
  // A folder with the memory file name must not be treated as memory.
  await mkdir(path.join(child, MEMORY_FILE_NAME));
  await writeFile(path.join(project, MEMORY_FILE_NAME), '# Parent notes\n', 'utf8');

  const memory = await loadProjectMemory(child);
  assert.ok(memory);
  assert.equal(memory.path, path.join(project, MEMORY_FILE_NAME));
  assert.equal(memory.displayPath, '../../KEYHUSH.md');
  assert.equal(memory.content, '# Parent notes\n');
});

test('a symlink to a regular file is refused, and a broken symlink is skipped', async (t) => {
  const root = await makeTempDir(t);
  const folder = path.join(root, 'work');
  await mkdir(folder, { recursive: true });
  const real = path.join(root, 'real-notes.md');
  await writeFile(real, '# Linked memory\n', 'utf8');

  const link = path.join(folder, MEMORY_FILE_NAME);
  try {
    await symlink(real, link);
  } catch {
    t.skip('symlinks are not available on this system');
    return;
  }
  assert.equal(await findMemoryFile(folder), null);
  assert.equal(await loadProjectMemory(folder), null);

  // A symlink to a directory is also refused.
  const dirFolder = path.join(root, 'dir-link');
  await mkdir(dirFolder, { recursive: true });
  await symlink(root, path.join(dirFolder, MEMORY_FILE_NAME));
  assert.equal(await findMemoryFile(dirFolder), null);

  // A broken symlink is skipped.
  const brokenFolder = path.join(root, 'broken');
  await mkdir(brokenFolder, { recursive: true });
  await symlink(path.join(root, 'missing.md'), path.join(brokenFolder, MEMORY_FILE_NAME));
  assert.equal(await findMemoryFile(brokenFolder), null);
  assert.equal(await loadProjectMemory(brokenFolder), null);
});

test('a symlinked KEYHUSH.md does not leak its target contents', async (t) => {
  const root = await makeTempDir(t);
  const folder = path.join(root, 'repo');
  await mkdir(folder, { recursive: true });
  const secretLike = path.join(root, 'id_rsa');
  await writeFile(secretLike, 'FAKE-PRIVATE-KEY-DO-NOT-SEND\n', 'utf8');
  try {
    await symlink(secretLike, path.join(folder, MEMORY_FILE_NAME));
  } catch {
    t.skip('symlinks are not available on this system');
    return;
  }

  const memory = await loadProjectMemory(folder);
  assert.equal(memory, null);
  assert.equal(await findMemoryFile(folder), null);
});

test('large files are capped at MAX_MEMORY_BYTES with a truncation marker and the full size', async (t) => {
  const root = await makeTempDir(t);
  const content = `${'A'.repeat(MAX_MEMORY_BYTES)}\nTAIL MARKER THAT MUST NOT APPEAR\n`;
  await writeFile(path.join(root, MEMORY_FILE_NAME), content, 'utf8');

  const memory = await loadProjectMemory(root);
  assert.ok(memory);
  assert.equal(memory.truncated, true);
  assert.equal(memory.bytes, Buffer.byteLength(content));
  assert.ok(memory.content.startsWith('A'.repeat(MAX_MEMORY_BYTES)));
  assert.match(memory.content, /Only the first 16 KB is used/);
  assert.ok(memory.content.length <= MAX_MEMORY_BYTES + 200);
  assert.ok(!memory.content.includes('TAIL MARKER'));
});

test('very large files only read up to the cap and never include tail contents', async (t) => {
  const root = await makeTempDir(t);
  const filler = 'B'.repeat(2 * 1024 * 1024);
  await writeFile(path.join(root, MEMORY_FILE_NAME), `${filler}\nTAIL-MARKER-2MB\n`, 'utf8');

  const memory = await loadProjectMemory(root);
  assert.ok(memory);
  assert.equal(memory.truncated, true);
  assert.equal(memory.bytes, Buffer.byteLength(filler) + Buffer.byteLength('\nTAIL-MARKER-2MB\n'));
  assert.ok(memory.content.startsWith('B'.repeat(1024)));
  assert.ok(!memory.content.includes('TAIL-MARKER'));
  assert.ok(memory.content.length <= MAX_MEMORY_BYTES + 200);
});

test('truncation does not split a multi-byte UTF-8 character at the 16 KB boundary', async (t) => {
  const root = await makeTempDir(t);
  // The 3-byte euro sign starts one byte before the cap, so the cut lands inside it.
  const content = `${'A'.repeat(MAX_MEMORY_BYTES - 1)}€${'B'.repeat(64)}`;
  await writeFile(path.join(root, MEMORY_FILE_NAME), content, 'utf8');

  const memory = await loadProjectMemory(root);
  assert.ok(memory);
  assert.equal(memory.truncated, true);
  assert.ok(!memory.content.includes('\uFFFD'));
  assert.ok(memory.content.startsWith('A'.repeat(MAX_MEMORY_BYTES - 1)));
  assert.match(memory.content, /Only the first 16 KB is used/);
  // The prefix before the marker must be valid UTF-8 on its own.
  const prefix = memory.content.split('\n\n[KEYHUSH.md')[0] ?? '';
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(new TextEncoder().encode(prefix)), prefix);

  // A 4-byte emoji straddling the boundary is trimmed whole too.
  const root2 = await makeTempDir(t);
  await writeFile(
    path.join(root2, MEMORY_FILE_NAME),
    `${'C'.repeat(MAX_MEMORY_BYTES - 2)}😀${'D'.repeat(64)}`,
    'utf8',
  );
  const memory2 = await loadProjectMemory(root2);
  assert.ok(memory2);
  assert.equal(memory2.truncated, true);
  assert.ok(!memory2.content.includes('\uFFFD'));
  assert.ok(memory2.content.startsWith('C'.repeat(MAX_MEMORY_BYTES - 2)));
});

test('memoryContextText and injectMemory prepend context without changing the input', () => {
  const memory = {
    path: '/tmp/project/KEYHUSH.md',
    displayPath: 'KEYHUSH.md',
    content: '# Project\nUse tabs.\n\n',
    bytes: 24,
    truncated: false,
  };
  const context = memoryContextText(memory);
  assert.match(context, /KEYHUSH\.md/);
  assert.match(context, /# Project/);
  assert.match(context, /Use tabs\./);
  assert.match(context, /background context/i);
  assert.match(context, /conflict/i);
  assert.ok(!context.includes('\n\n\n--- end'));

  const messages = [{ role: 'user' as const, content: 'Hello' }];
  const injected = injectMemory(messages, memory);
  assert.equal(injected.length, 2);
  assert.equal(injected[0]?.role, 'user');
  assert.match(String(injected[0]?.content), /# Project/);
  assert.deepEqual(injected[1], messages[0]);
  assert.equal(messages.length, 1);
  assert.equal(injected[1], messages[0]);

  const copy = injectMemory(messages, null);
  assert.deepEqual(copy, messages);
  assert.notEqual(copy, messages);
  const empty = injectMemory(messages, { ...memory, content: '   \n' });
  assert.deepEqual(empty, messages);
});

test('createMemoryStarter creates KEYHUSH.md once and never overwrites it', async (t) => {
  const root = await makeTempDir(t);
  const folder = path.join(root, 'fresh', 'project');

  const first = await createMemoryStarter(folder);
  assert.equal(first.created, true);
  assert.equal(first.path, path.join(folder, MEMORY_FILE_NAME));
  assert.equal(first.displayPath, 'KEYHUSH.md');
  const written = await readFile(first.path, 'utf8');
  assert.equal(written, MEMORY_STARTER);
  assert.match(written, /# Project notes/);
  assert.match(written, /API keys, tokens, passwords or other secrets/i);
  assert.match(written, /## About this project/);

  await writeFile(first.path, '# My own notes\n', 'utf8');
  const second = await createMemoryStarter(folder);
  assert.equal(second.created, false);
  assert.equal(second.path, first.path);
  assert.equal(await readFile(first.path, 'utf8'), '# My own notes\n');
});
