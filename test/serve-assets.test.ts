import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ASSETS_DIR = fileURLToPath(new URL('../src/serve/assets/', import.meta.url));

function asset(name: string): string {
  return path.join(ASSETS_DIR, name);
}

function readAsset(name: string): string {
  return readFileSync(asset(name), 'utf8');
}

class FakeText {
  readonly nodeType = 3;
  readonly textContent: string;

  constructor(text: string) {
    this.textContent = String(text);
  }
}

class FakeElement {
  readonly nodeType = 1;
  readonly tagName: string;
  readonly children: Array<FakeElement | FakeText> = [];
  readonly attrs: Record<string, string> = {};
  parentNode: FakeElement | null = null;
  className = '';
  type = '';

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  get textContent(): string {
    return this.children.map((child) => child.textContent).join('');
  }

  set textContent(value: string) {
    this.children.length = 0;
    const text = String(value);
    if (text) this.children.push(new FakeText(text));
  }

  appendChild(child: FakeElement | FakeText): FakeElement | FakeText {
    this.children.push(child);
    if (child instanceof FakeElement) child.parentNode = this;
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs[name] = String(value);
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? (this.attrs[name] ?? null) : null;
  }
}

type FakeNode = FakeElement | FakeText;

interface FakeDocument {
  createElement(tagName: string): FakeElement;
  createTextNode(text: string): FakeText;
  createDocumentFragment(): FakeElement;
}

function makeDocument(): FakeDocument {
  return {
    createElement: (tagName: string) => new FakeElement(tagName),
    createTextNode: (text: string) => new FakeText(text),
    createDocumentFragment: () => new FakeElement('#fragment'),
  };
}

interface MarkdownApi {
  renderMarkdown(text: string, options?: { doc?: FakeDocument; streaming?: boolean }): FakeElement;
}

interface MarkdownWindow {
  KeyhushMarkdown?: MarkdownApi;
}

function loadRenderer(): MarkdownApi {
  const source = readAsset('markdown.js');
  const windowObject: MarkdownWindow = {};
  const sandbox: {
    window: MarkdownWindow;
    document: FakeDocument;
    URL: typeof URL;
  } = {
    window: windowObject,
    document: makeDocument(),
    URL,
  };
  vm.runInNewContext(source, sandbox, { filename: 'markdown.js' });
  const api = windowObject.KeyhushMarkdown;
  if (!api) throw new Error('markdown.js did not expose window.KeyhushMarkdown.renderMarkdown');
  return api;
}

function renderMarkdown(text: string): FakeElement {
  return loadRenderer().renderMarkdown(text, { doc: makeDocument() });
}

function walk(node: FakeNode): FakeNode[] {
  const nodes: FakeNode[] = [node];
  if (node instanceof FakeElement) {
    for (const child of node.children) nodes.push(...walk(child));
  }
  return nodes;
}

function elements(root: FakeNode, tagName?: string): FakeElement[] {
  return walk(root).filter(
    (node): node is FakeElement =>
      node instanceof FakeElement && (tagName === undefined || node.tagName === tagName),
  );
}

function firstElement(root: FakeNode, tagName: string): FakeElement {
  const found = elements(root, tagName)[0];
  assert.ok(found, `expected a <${tagName}> element`);
  return found;
}

test('markdown renders headings, emphasis, inline code, lists, quotes, rules and line breaks', () => {
  const fragment = renderMarkdown(
    [
      '# Title',
      '',
      'Hello **bold** and *italic* and `code` and __strong__ and _em_.',
      '',
      '- one',
      '- two',
      '',
      '> quoted line',
      '',
      '3. first',
      '4. second',
      '',
      '---',
    ].join('\n'),
  );

  assert.equal(firstElement(fragment, 'h1').textContent, 'Title');

  const paragraph = firstElement(fragment, 'p');
  assert.equal(paragraph.textContent, 'Hello bold and italic and code and strong and em.');
  assert.equal(elements(paragraph, 'strong')[0]?.textContent, 'bold');
  assert.equal(elements(paragraph, 'strong')[1]?.textContent, 'strong');
  assert.equal(elements(paragraph, 'em')[0]?.textContent, 'italic');
  assert.equal(elements(paragraph, 'em')[1]?.textContent, 'em');
  assert.equal(elements(paragraph, 'code')[0]?.textContent, 'code');

  const unordered = firstElement(fragment, 'ul');
  assert.deepEqual(
    elements(unordered, 'li').map((item) => item.textContent),
    ['one', 'two'],
  );

  assert.equal(firstElement(fragment, 'blockquote').textContent, 'quoted line');

  const ordered = firstElement(fragment, 'ol');
  assert.equal(ordered.getAttribute('start'), '3');
  assert.deepEqual(
    elements(ordered, 'li').map((item) => item.textContent),
    ['first', 'second'],
  );

  assert.equal(elements(fragment, 'hr').length, 1);

  const multiline = renderMarkdown('first line\nsecond line');
  const multilineParagraph = firstElement(multiline, 'p');
  assert.equal(elements(multilineParagraph, 'br').length, 1);
  assert.equal(multilineParagraph.textContent, 'first linesecond line');
});

test('markdown renders fenced code blocks with a copy button, including unclosed fences', () => {
  const code = 'const x = 1;\nconsole.log("<b>");';
  const fragment = renderMarkdown(`\`\`\`js\n${code}\n\`\`\``);

  const block = elements(fragment).find((element) => element.className === 'code-block');
  assert.ok(block, 'expected a .code-block wrapper');

  const copy = elements(block, 'button').find((element) => element.className === 'copy-btn');
  assert.ok(copy, 'expected a .copy-btn button');
  assert.equal(copy.type, 'button');
  assert.match(copy.getAttribute('aria-label') ?? '', /copy/i);
  assert.equal(copy.textContent, 'Copy');

  const pre = firstElement(block, 'pre');
  const codeElement = firstElement(pre, 'code');
  assert.equal(codeElement.textContent, code);
  assert.equal(codeElement.className, 'language-js');
  assert.equal(pre.textContent, code);
  assert.equal(elements(block, 'span')[0]?.textContent, 'js');

  const unclosed = renderMarkdown('```python\nprint("hi")');
  const unclosedBlock = elements(unclosed).find((element) => element.className === 'code-block');
  assert.ok(unclosedBlock, 'unclosed fence should still render a code block');
  assert.equal(firstElement(unclosedBlock, 'code').textContent, 'print("hi")');
  assert.equal(elements(unclosedBlock, 'span')[0]?.textContent, 'python');
});

test('markdown renders raw HTML and event attributes as text only, never as elements', () => {
  const dangerous =
    'Hello <script>alert(1)</script> and ' +
    '<img src=x onerror="alert(2)"> **safe**';
  const fragment = renderMarkdown(dangerous);
  const tags = elements(fragment).map((element) => element.tagName);

  assert.ok(!tags.includes('script'), 'script markup must not create a script element');
  assert.ok(!tags.includes('img'), 'img markup must not create an img element');
  assert.ok(fragment.textContent.includes('<script>alert(1)</script>'));
  assert.ok(fragment.textContent.includes('<img src=x onerror="alert(2)">'));
  assert.equal(elements(fragment, 'strong')[0]?.textContent, 'safe');

  for (const element of elements(fragment)) {
    assert.equal(element.getAttribute('onerror'), null);
  }

  const source = readAsset('markdown.js');
  assert.ok(!/\.innerHTML\b|insertAdjacentHTML|outerHTML|document\.write/.test(source));
});

test('markdown allows only http/https links and rejects unsafe links', () => {
  const fragment = renderMarkdown(
    '[bad](javascript:alert(1)) [bad2](javascript:alert) [ok](https://example.com/a) [rel](/local)',
  );
  const anchors = elements(fragment, 'a');

  assert.equal(anchors.length, 1, 'only the https link should become an anchor');
  const anchor = anchors[0];
  assert.ok(anchor);
  assert.equal(anchor.textContent, 'ok');
  assert.equal(anchor.getAttribute('href'), 'https://example.com/a');
  assert.equal(anchor.getAttribute('target'), '_blank');
  assert.match(anchor.getAttribute('rel') ?? '', /noopener/);
  assert.match(anchor.getAttribute('rel') ?? '', /noreferrer/);
  assert.ok(fragment.textContent.includes('javascript:alert'));
  assert.ok(!elements(fragment, 'a').some((item) => (item.getAttribute('href') ?? '').startsWith('javascript:')));
});

test('markdown does not throw on malformed or non-string input', () => {
  for (const input of [
    '**unclosed',
    '[link](',
    '```',
    '>',
    '-',
    '1.',
    '',
    '`code',
    '***',
    '# ',
    '[x](javascript:alert(1))',
    'text **bold *nested* bold**',
  ]) {
    assert.doesNotThrow(() => renderMarkdown(input));
  }
  const nonString = loadRenderer().renderMarkdown(null as unknown as string, { doc: makeDocument() });
  assert.equal(nonString.children.length, 0);
});

function pngSize(filePath: string): { width: number; height: number } {
  assert.ok(existsSync(filePath), `${path.basename(filePath)} should exist`);
  const buffer = readFileSync(filePath);
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${path.basename(filePath)} PNG signature`);
  assert.equal(buffer.subarray(12, 16).toString('ascii'), 'IHDR', `${path.basename(filePath)} IHDR`);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test('manifest and mascot icons are valid PWA assets', () => {
  interface ManifestIcon {
    src?: string;
    sizes?: string;
    type?: string;
    purpose?: string;
  }
  interface Manifest {
    name?: string;
    short_name?: string;
    description?: string;
    start_url?: string;
    scope?: string;
    display?: string;
    theme_color?: string;
    background_color?: string;
    icons?: ManifestIcon[];
  }

  const manifest = JSON.parse(readAsset('manifest.webmanifest')) as Manifest;
  assert.match(manifest.name ?? '', /keyhush/i);
  assert.match(manifest.short_name ?? '', /keyhush/i);
  assert.ok((manifest.description ?? '').length > 10);
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#143c3f');
  assert.equal(manifest.background_color, '#0c1414');

  const icons = manifest.icons ?? [];
  const icon192 = icons.find((icon) => icon.src === '/icon-192.png');
  const icon512 = icons.find((icon) => icon.src === '/icon-512.png');
  assert.ok(icon192, 'expected /icon-192.png in manifest');
  assert.ok(icon512, 'expected /icon-512.png in manifest');
  assert.equal(icon192.sizes, '192x192');
  assert.equal(icon192.type, 'image/png');
  assert.equal(icon512.sizes, '512x512');
  assert.equal(icon512.type, 'image/png');

  assert.deepEqual(pngSize(asset('icon-192.png')), { width: 192, height: 192 });
  assert.deepEqual(pngSize(asset('icon-512.png')), { width: 512, height: 512 });
  assert.deepEqual(pngSize(asset('apple-touch-icon.png')), { width: 180, height: 180 });
  assert.deepEqual(pngSize(asset('hush.png')), { width: 512, height: 512 });
});

test('index.html has PWA metadata, offline and pair/chat views, dialogs and accessible labels', () => {
  const html = readAsset('index.html');

  for (const expected of [
    'viewport-fit=cover',
    'name="theme-color" content="#143c3f"',
    'rel="manifest" href="/manifest.webmanifest"',
    'rel="apple-touch-icon" href="/apple-touch-icon.png"',
    'name="apple-mobile-web-app-capable" content="yes"',
    'name="apple-mobile-web-app-status-bar-style" content="black-translucent"',
    "Can't reach your computer",
    'id="offline-retry"',
    '>Try again</button>',
    'id="help-dialog"',
    'id="settings-dialog"',
    'id="pair-view"',
    'id="chat-view"',
    'id="pair-code"',
    '<noscript>',
    '/hush.png',
    'aria-label="Show help"',
    'aria-label="Provider and model settings"',
    'aria-label="New chat"',
    'role="status"',
    'aria-live="polite"',
    'enterkeyhint="enter"',
    '<script src="/keys.js" defer></script>',
    'The PC prints a fresh code after expiry, lockout or unpair.',
  ]) {
    assert.ok(html.includes(expected), `index.html should include ${JSON.stringify(expected)}`);
  }

  assert.ok(html.indexOf('<script src="/keys.js"') < html.indexOf('<script src="/app.js"'));
  assert.ok(!/<form\b/i.test(html), 'index.html must not contain a form');
  assert.ok(!/https?:\/\//.test(html), 'index.html must not contain an external URL');
  assert.ok(/<label[^>]*for="pair-code"/.test(html));
  assert.ok(/<label[^>]*for="input"/.test(html));
});

test('service worker caches the app shell and never intercepts API requests', () => {
  const sw = readAsset('sw.js');
  assert.match(sw, /keyhush-shell-v3/);

  const shellMatch = /var SHELL = \[([\s\S]*?)\];/.exec(sw);
  assert.ok(shellMatch, 'sw.js should list the shell assets');
  const entries = [...(shellMatch[1] ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1]);
  for (const expected of [
    '/',
    '/index.html',
    '/app.css',
    '/app.js',
    '/keys.js',
    '/markdown.js',
    '/manifest.webmanifest',
    '/hush.png',
    '/icon-192.png',
    '/icon-512.png',
    '/apple-touch-icon.png',
  ]) {
    assert.ok(entries.includes(expected), `sw.js shell should include ${expected}`);
  }

  assert.match(sw, /if \(url\.pathname\.indexOf\('\/api\/'\) === 0\) return;/);
  assert.ok(!/https?:\/\//.test(sw), 'sw.js must not contain an external URL');
  assert.match(sw, /addEventListener\('install'/);
  assert.match(sw, /addEventListener\('fetch'/);
  assert.match(sw, /cache\.match\('\/index\.html'\)/);
});

test('app.css uses the hush palette, safe areas, focus styles and reduced motion', () => {
  const css = readAsset('app.css');
  for (const token of ['#143c3f', '#2bb3a3', '#9ff5e6', '#e0b04a', '#f7f1e3', '#0c1414']) {
    assert.ok(css.toLowerCase().includes(token), `app.css should include ${token}`);
  }
  assert.match(css, /env\(safe-area-inset-/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /:focus-visible/);
  assert.ok(!/https?:\/\//.test(css), 'app.css must not contain an external URL');
  assert.ok(!/innerHTML|insertAdjacentHTML/.test(css));
});

test('app.js maps plain-English errors, uses safe APIs and registers the service worker', () => {
  const js = readAsset('app.js');
  const lower = js.toLowerCase();

  assert.ok(js.includes('/api/providers'));
  assert.ok(js.includes('/api/models?provider='));
  assert.ok(js.includes("navigator.serviceWorker.register('/sw.js')"));
  assert.ok(js.includes('window.isSecureContext'));
  assert.ok(js.includes('visualViewport'));
  assert.ok(js.includes('textContent'));
  assert.ok(js.includes("(pointer: coarse)"));
  assert.ok(js.includes('KeyhushKeys'));
  assert.ok(js.includes('actionForEnter'));
  assert.ok(js.includes("window.confirm('Clear this chat? This removes the messages from this phone and the PC.')"));
  assert.ok(
    js.includes("window.confirm('Unpair this phone? This ends this session. The PC will show a new pairing code.')"),
  );
  assert.ok(js.includes('Check the PC terminal for a new pairing code'));

  assert.ok(lower.includes('no api key'), 'missing key mapping');
  assert.ok(lower.includes('model was not found'), 'model not found mapping');
  assert.ok(lower.includes('could not reach your computer'), 'computer offline mapping');
  assert.ok(lower.includes('your session ended'), 'session expired mapping');
  assert.ok(js.includes('/api/chat'));
  assert.ok(js.includes('/api/command'));
  assert.ok(js.includes('/api/unpair'));

  for (const assetName of ['app.js', 'markdown.js', 'keys.js']) {
    const source = readAsset(assetName);
    assert.ok(!/https?:\/\//.test(source), `${assetName} must not contain an external URL`);
    assert.ok(
      !/\.innerHTML\b|insertAdjacentHTML|outerHTML|document\.write/.test(source),
      `${assetName} must not use unsafe HTML sinks`,
    );
    assert.ok(!/\beval\s*\(/.test(source), `${assetName} must not use eval`);
  }
  assert.ok(js.includes('className'));
});

test('keys.js lets touch screens insert a newline and keeps keyboard shortcuts', () => {
  interface KeysApi {
    actionForEnter(isCoarsePointer: boolean, event: Record<string, unknown> | null): string;
  }
  interface KeysWindow {
    KeyhushKeys?: KeysApi;
  }
  const windowObject: KeysWindow = {};
  vm.runInNewContext(readAsset('keys.js'), { window: windowObject }, { filename: 'keys.js' });
  const api = windowObject.KeyhushKeys;
  assert.ok(api, 'keys.js should expose window.KeyhushKeys');

  assert.equal(api.actionForEnter(true, { key: 'Enter' }), 'newline');
  assert.equal(api.actionForEnter(true, { key: 'Enter', shiftKey: true }), 'newline');
  assert.equal(api.actionForEnter(true, { key: 'Enter', ctrlKey: true }), 'send');
  assert.equal(api.actionForEnter(true, { key: 'Enter', metaKey: true }), 'send');
  assert.equal(api.actionForEnter(false, { key: 'Enter' }), 'send');
  assert.equal(api.actionForEnter(false, { key: 'Enter', shiftKey: true }), 'newline');
  assert.equal(api.actionForEnter(false, { key: 'a' }), 'none');
  assert.equal(api.actionForEnter(false, { key: 'Enter', isComposing: true }), 'none');
  assert.equal(api.actionForEnter(false, { key: 'Enter', keyCode: 229 }), 'none');
  assert.equal(api.actionForEnter(false, null), 'none');
});
