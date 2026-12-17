#!/usr/bin/env node
/**
 * Copy the phone page assets into dist so the built CLI can serve them.
 * Keeps src/serve/assets as the single source of truth.
 */
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'src', 'serve', 'assets');
const destination = path.join(root, 'dist', 'serve', 'assets');

if (!existsSync(source) || !statSync(source).isDirectory()) {
  console.error(`Missing phone page assets: ${source}`);
  process.exit(1);
}

rmSync(destination, { recursive: true, force: true });
mkdirSync(path.dirname(destination), { recursive: true });
cpSync(source, destination, { recursive: true });
