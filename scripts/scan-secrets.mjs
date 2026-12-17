#!/usr/bin/env node
/**
 * keyhush secret scanner (zero dependencies).
 *
 * Usage:
 *   node scripts/scan-secrets.mjs              Scan the working tree (tracked + untracked, non-ignored files)
 *   node scripts/scan-secrets.mjs --revs ARGS  Scan commits selected by `git rev-list ARGS` (used by the pre-push hook)
 *
 * The scanner never prints the matched text. It reports only the location and rule name.
 * Findings exit with code 1. Scanner errors exit with code 2.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const MAX_BYTES = 2 * 1024 * 1024;
const cwd = process.cwd();

// Built from parts so this file does not match its own private-key rule.
const PRIVATE_KEY_PATTERN = new RegExp('-----BEGIN ' + '(?:[A-Z0-9]+ )?' + 'PRIVATE KEY-----');

const RULES = [
  { name: 'private-key-block', pattern: PRIVATE_KEY_PATTERN },
  { name: 'openai-style-key', pattern: /\bsk-(?:ant-|proj-|svcacct-|admin-|or-v1-|or-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: 'groq-key', pattern: /\bgsk_[A-Za-z0-9]{20,}\b/g },
  { name: 'google-api-key', pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  { name: 'github-token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,})\b/g },
  { name: 'aws-access-key-id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    name: 'secret-assignment',
    pattern:
      /(?:KEYHUSH_[A-Z0-9_]*API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|GROQ_API_KEY|OPENROUTER_API_KEY|CUSTOM_API_KEY|API_KEY|ACCESS_TOKEN|AUTH_TOKEN|CLIENT_SECRET|PASSWORD)\s*[:=]\s*["']?([A-Za-z0-9_\-./+=]{16,})["']?/g,
  },
];

function scanText(text, location) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? '';
    for (const rule of RULES) {
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(line)) findings.push({ location, line: index + 1, rule: rule.name });
    }
  }
  return findings;
}

function isBinary(buffer) {
  const limit = Math.min(buffer.length, 8000);
  for (let index = 0; index < limit; index++) {
    if (buffer[index] === 0) return true;
  }
  return false;
}

function git(args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
}

function walkFallback(dir, files) {
  const skipDirs = new Set(['.git', 'node_modules', 'dist', 'coverage']);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name)) walkFallback(full, files);
    } else if (entry.isFile()) {
      if (!/\.(tgz|log)$/i.test(entry.name)) files.push(path.relative(cwd, full));
    }
  }
}

function listWorkingTreeFiles() {
  try {
    const output = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.']);
    return [...new Set(output.toString('utf8').split('\0').filter(Boolean))];
  } catch {
    // No git, or not inside a repository: walk the folder and use a small ignore list.
    const files = [];
    walkFallback(cwd, files);
    return files;
  }
}

function report(findings, checked) {
  if (findings.length === 0) {
    console.log(`Secret scan passed: ${checked} checked, no secrets found.`);
    return 0;
  }
  console.error(`Secret scan FAILED: ${findings.length} possible secret(s) found.`);
  for (const finding of findings) {
    console.error(`  ${finding.location}:${finding.line} [${finding.rule}]`);
  }
  console.error('No secret values were printed. Remove the secret, rotate it at the provider, and clean the history if it was committed.');
  return 1;
}

function scanWorkingTree() {
  const files = listWorkingTreeFiles();
  const findings = [];
  let scanned = 0;
  for (const file of files) {
    const full = path.join(cwd, file);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue; // deleted from the working tree but still tracked
    }
    if (!info.isFile() || info.size > MAX_BYTES) continue;
    let buffer;
    try {
      buffer = readFileSync(full);
    } catch {
      continue;
    }
    scanned++;
    if (isBinary(buffer)) continue;
    findings.push(...scanText(buffer.toString('utf8'), file));
  }
  return report(findings, `${scanned} file(s)`);
}

function scanCommits(revArgs) {
  let output;
  try {
    output = git(['rev-list', ...revArgs], { encoding: 'utf8' });
  } catch {
    console.error('Secret scan could not list the commits to check. Push blocked.');
    return 2;
  }
  const commits = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (commits.length === 0) {
    console.log('Secret scan passed: no new commits to check.');
    return 0;
  }

  const findings = [];
  const seenBlobs = new Set();
  let blobsChecked = 0;

  for (const commit of commits) {
    const short = commit.slice(0, 12);

    let message = '';
    try {
      message = git(['show', '-s', '--format=%B', commit], { encoding: 'utf8' });
    } catch {
      // If the message cannot be read, the tree check below still runs.
    }
    findings.push(...scanText(message, `commit ${short} message`));

    let tree;
    try {
      tree = git(['ls-tree', '-r', '-z', commit]);
    } catch {
      console.error(`Secret scan could not read the tree of commit ${short}. Push blocked.`);
      return 2;
    }

    for (const entry of tree.toString('utf8').split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t');
      if (tab === -1) continue;
      const [mode, type, sha] = entry.slice(0, tab).split(' ');
      const filePath = entry.slice(tab + 1);
      if (type !== 'blob' || !sha || mode === '120000') continue;
      if (seenBlobs.has(sha)) continue;
      seenBlobs.add(sha);

      let buffer;
      try {
        const size = Number(git(['cat-file', '-s', sha], { encoding: 'utf8' }).trim());
        if (!Number.isFinite(size) || size > MAX_BYTES) continue;
        buffer = git(['cat-file', 'blob', sha]);
      } catch {
        continue;
      }
      blobsChecked++;
      if (isBinary(buffer)) continue;
      findings.push(...scanText(buffer.toString('utf8'), `${filePath} (commit ${short})`));
    }
  }

  return report(findings, `${blobsChecked} object(s) across ${commits.length} commit(s)`);
}

const args = process.argv.slice(2);
let exitCode;

if (args.length === 0) {
  exitCode = scanWorkingTree();
} else if (args[0] === '--revs') {
  const revArgs = args.slice(1);
  if (revArgs.length === 0) {
    console.error('Usage: node scripts/scan-secrets.mjs --revs <git rev-list arguments...>');
    exitCode = 2;
  } else {
    exitCode = scanCommits(revArgs);
  }
} else {
  console.error('Usage: node scripts/scan-secrets.mjs [--revs <git rev-list arguments...>]');
  exitCode = 2;
}

process.exitCode = exitCode;
