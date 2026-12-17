#!/usr/bin/env node
/*
 * Sync the generated parts of docs/index.html and docs/404.html from two sources
 * of truth:
 *   - package.json `version` (the live version shown on the site)
 *   - ROADMAP.md (planned releases after the live version)
 *
 * Markers:
 *   <!-- sync:version:start -->v0.3.0<!-- sync:version:end -->  (both pages)
 *   <!-- sync:roadmap-lede:start -->...<!-- sync:roadmap-lede:end -->
 *   <!-- sync:roadmap:start --> ... <!-- sync:roadmap:end -->
 *
 * Usage:
 *   node scripts/sync-site.mjs                 Write docs files if needed
 *   node scripts/sync-site.mjs --check         Exit 1 if the docs are out of sync
 *   node scripts/sync-site.mjs --version 0.4.0 Preview a fake version (never edits package.json)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PACKAGE_FILE = path.join(ROOT, 'package.json');
const ROADMAP_FILE = path.join(ROOT, 'ROADMAP.md');
const SITE_FILE = path.join(ROOT, 'docs', 'index.html');
const SITE_404_FILE = path.join(ROOT, 'docs', '404.html');

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const VERSION_MARKER_RE = /<!--\s*sync:version:start\s*-->[\s\S]*?<!--\s*sync:version:end\s*-->/g;
const LEDE_MARKER_RE = /<!--\s*sync:roadmap-lede:start\s*-->[\s\S]*?<!--\s*sync:roadmap-lede:end\s*-->/g;
const ROADMAP_MARKER_RE = /([ \t]*)<!--\s*sync:roadmap:start\s*-->[\s\S]*?<!--\s*sync:roadmap:end\s*-->/;
const VERSION_MARKER_START = '<!-- sync:version:start -->';
const VERSION_MARKER_END = '<!-- sync:version:end -->';
const LEDE_MARKER_START = '<!-- sync:roadmap-lede:start -->';
const LEDE_MARKER_END = '<!-- sync:roadmap-lede:end -->';
const ROADMAP_MARKER_START = '<!-- sync:roadmap:start -->';
const ROADMAP_MARKER_END = '<!-- sync:roadmap:end -->';
const ROADMAP_CONTENT_INDENT = '          '; // 10 spaces, inside the roadmap section markup

function fail(message) {
  console.error(`sync-site: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { version: null, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') {
      options.check = true;
    } else if (arg === '--version') {
      const value = argv[i + 1];
      if (!value) fail('--version needs a value, for example --version 0.4.0');
      options.version = value.replace(/^v/, '');
      i += 1;
    } else if (arg.startsWith('--version=')) {
      options.version = arg.slice('--version='.length).replace(/^v/, '');
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/sync-site.mjs [--check] [--version x.y.z]\n' +
          '  --check           Exit 1 when docs/index.html would change. Write nothing.\n' +
          '  --version x.y.z   Preview a version override. Does not edit package.json.'
      );
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  if (options.version !== null && !VERSION_RE.test(options.version)) {
    fail(`--version must look like 0.4.0 (got "${options.version}")`);
  }
  return options;
}

function readPackageVersion() {
  let raw;
  try {
    raw = fs.readFileSync(PACKAGE_FILE, 'utf8');
  } catch (error) {
    fail(`cannot read package.json at ${PACKAGE_FILE}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`cannot parse package.json: ${error.message}`);
  }
  if (!parsed || typeof parsed.version !== 'string' || !VERSION_RE.test(parsed.version)) {
    fail(`package.json has no valid "version" (got ${JSON.stringify(parsed && parsed.version)})`);
  }
  return parsed.version;
}

function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  if (!match) fail(`invalid version: ${version}`);
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || ''
  };
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] - pb[key];
  }
  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease) return 1; // release > prerelease
  if (!pb.prerelease) return -1;
  return pa.prerelease < pb.prerelease ? -1 : 1;
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInline(text) {
  const parts = String(text).split(/(`[^`]+`)/g);
  return parts
    .map((part) => {
      if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      }
      return escapeHtml(part).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    })
    .join('')
    .trim();
}

function parseRoadmap(markdown) {
  const releases = [];
  const seen = new Set();
  let current = null;
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('<!--')) continue;

    const heading = /^##\s+v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*(?:[—–-]\s*(.+))?$/.exec(line);
    if (heading) {
      const version = heading[1];
      if (seen.has(version)) fail(`ROADMAP.md lists v${version} more than once`);
      seen.add(version);
      current = {
        version,
        title: (heading[2] || 'Coming soon').trim(),
        items: []
      };
      releases.push(current);
      continue;
    }

    if (!current) continue;
    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (!bullet) continue;

    let body = bullet[1].trim();
    let name = '';
    let description = '';

    const bold = /^\*\*(.+?)\*\*\s*(?::|—|–|-)\s*(.+)$/.exec(body);
    if (bold) {
      name = bold[1].trim();
      description = bold[2].trim();
    } else {
      const split = /^(.+?)\s*(?::|—|–)\s*(.+)$/.exec(body);
      if (split) {
        name = split[1].trim();
        description = split[2].trim();
      } else {
        name = body;
        description = '';
      }
    }

    if (!name) fail(`ROADMAP.md has a bullet with no name under v${current.version}: ${line}`);
    current.items.push({ name, description });
  }

  return releases;
}

function formatVersionList(versions) {
  if (versions.length === 0) return '';
  if (versions.length === 1) return versions[0];
  if (versions.length === 2) return `${versions[0]} and ${versions[1]}`;
  return `${versions.slice(0, -1).join(', ')} and ${versions[versions.length - 1]}`;
}

function buildLede(currentVersion, upcoming) {
  const current = `v${currentVersion}`;
  if (upcoming.length === 0) {
    return `Live now: ${current}. No dates promised.`;
  }
  const next = formatVersionList(upcoming.map((release) => `v${release.version}`));
  return `Live now: ${current}. Planned next: ${next}. No dates promised.`;
}

function buildRoadmapBlock(upcoming) {
  const lines = [];

  if (upcoming.length === 0) {
    lines.push('<article class="road-card road-release">');
    lines.push('  <div class="road-release-head"><span class="pill pill-planned">Planned</span></div>');
    lines.push('  <h3>More soon</h3>');
    lines.push('  <p>No dates promised. Follow the repository for the next release.</p>');
    lines.push('</article>');
  } else {
    upcoming.forEach((release, index) => {
      if (index > 0) lines.push('');
      lines.push('<article class="road-card road-release">');
      lines.push(
        `  <div class="road-release-head"><span class="pill pill-planned">Planned</span><span class="road-version">v${escapeHtml(release.version)}</span></div>`
      );
      lines.push(`  <h3>${renderInline(release.title)}</h3>`);
      if (release.items.length) {
        lines.push('  <ul class="road-release-list">');
        for (const item of release.items) {
          const name = renderInline(item.name);
          const description = item.description ? renderInline(item.description) : '';
          const text = description ? `<strong>${name}</strong>: ${description}` : `<strong>${name}</strong>`;
          lines.push(`    <li>${text}</li>`);
        }
        lines.push('  </ul>');
      }
      lines.push('</article>');
    });
  }

  return lines.map((line) => (line ? ROADMAP_CONTENT_INDENT + line : '')).join('\n');
}

function replaceVersionMarkers(html, version, label) {
  let count = 0;
  const next = html.replace(VERSION_MARKER_RE, () => {
    count += 1;
    return `${VERSION_MARKER_START}v${version}${VERSION_MARKER_END}`;
  });
  if (count === 0) {
    fail(`${label} has no version markers (expected <!-- sync:version:start -->...<!-- sync:version:end -->)`);
  }
  return { html: next, count };
}

function replaceLedeMarkers(html, lede) {
  let count = 0;
  const next = html.replace(LEDE_MARKER_RE, () => {
    count += 1;
    return `${LEDE_MARKER_START}${escapeHtml(lede)}${LEDE_MARKER_END}`;
  });
  if (count === 0) {
    fail('docs/index.html has no roadmap lede markers (expected <!-- sync:roadmap-lede:start -->...<!-- sync:roadmap-lede:end -->)');
  }
  return { html: next, count };
}

function replaceRoadmapBlock(html, upcoming) {
  if (!ROADMAP_MARKER_RE.test(html)) {
    fail('docs/index.html has no roadmap block markers (expected <!-- sync:roadmap:start -->...<!-- sync:roadmap:end -->)');
  }
  const block = buildRoadmapBlock(upcoming);
  return html.replace(ROADMAP_MARKER_RE, (_match, indent) => {
    return (
      `${indent}${ROADMAP_MARKER_START}\n` +
      `${block}\n` +
      `${indent}${ROADMAP_MARKER_END}`
    );
  });
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const packageVersion = readPackageVersion();
  const version = options.version || packageVersion;

  let roadmapRaw;
  try {
    roadmapRaw = fs.readFileSync(ROADMAP_FILE, 'utf8');
  } catch (error) {
    fail(`cannot read ROADMAP.md at ${ROADMAP_FILE}: ${error.message}`);
  }
  const releases = parseRoadmap(roadmapRaw);
  const upcoming = releases
    .filter((release) => compareVersions(release.version, version) > 0)
    .sort((a, b) => compareVersions(a.version, b.version));

  if (options.version) {
    console.error(`sync-site: preview version v${version} (package.json stays at v${packageVersion})`);
  }

  let original;
  try {
    original = fs.readFileSync(SITE_FILE, 'utf8');
  } catch (error) {
    fail(`cannot read docs/index.html at ${SITE_FILE}: ${error.message}`);
  }

  let original404;
  try {
    original404 = fs.readFileSync(SITE_404_FILE, 'utf8');
  } catch (error) {
    fail(`cannot read docs/404.html at ${SITE_404_FILE}: ${error.message}`);
  }

  const lede = buildLede(version, upcoming);
  const withVersions = replaceVersionMarkers(original, version, 'docs/index.html');
  const withLede = replaceLedeMarkers(withVersions.html, lede);
  const next = replaceRoadmapBlock(withLede.html, upcoming);
  const next404 = replaceVersionMarkers(original404, version, 'docs/404.html').html;

  const changed = [];
  if (next !== original) changed.push('docs/index.html');
  if (next404 !== original404) changed.push('docs/404.html');

  if (changed.length === 0) {
    console.log(`No changes: site is in sync with v${version}.`);
    process.exit(0);
  }

  if (options.check) {
    console.error(
      `Out of sync: ${changed.join(', ')} would change for v${version}. Run node scripts/sync-site.mjs.`
    );
    process.exit(1);
  }

  if (next !== original) fs.writeFileSync(SITE_FILE, next, 'utf8');
  if (next404 !== original404) fs.writeFileSync(SITE_404_FILE, next404, 'utf8');
  const nextNames = upcoming.length ? upcoming.map((release) => `v${release.version}`).join(', ') : 'none';
  console.log(`Updated ${changed.join(', ')} for v${version}:`);
  console.log(`- version markers: ${withVersions.count} in index.html, 1 in 404.html`);
  console.log(`- roadmap lede: ${withLede.count}`);
  console.log(`- planned releases: ${nextNames}`);
}

main();
