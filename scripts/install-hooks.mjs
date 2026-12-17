#!/usr/bin/env node
// Install the repository's pre-push secret scan for this clone only.
// It sets core.hooksPath to .githooks in the local Git config.
import { execFileSync } from 'node:child_process';
import { chmodSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hookPath = path.join(repoRoot, '.githooks', 'pre-push');

try {
  execFileSync('git', ['-C', repoRoot, 'rev-parse', '--is-inside-work-tree'], { stdio: ['ignore', 'pipe', 'ignore'] });
  execFileSync('git', ['-C', repoRoot, 'config', '--local', 'core.hooksPath', '.githooks'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    chmodSync(hookPath, 0o755);
  } catch {
    // Windows does not use chmod on hooks; Git for Windows runs them with sh.
  }
  console.log('Installed the pre-push secret scan for this clone (core.hooksPath = .githooks).');
  console.log('The hook runs node scripts/scan-secrets.mjs on commits before they are pushed.');
  console.log('To remove it: git config --local --unset core.hooksPath');
} catch {
  console.error('Could not install hooks: this folder is not a Git clone, or git is not available.');
  process.exitCode = 1;
}
