(function () {
  'use strict';

  var INLINE_RE = /(`[^`\n]+`)|(\[[^\]\n]+\]\([^()\s]*(?:\([^()\s]*\)[^()\s]*)*\))|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*[^*\n]+\*)|(_[^_\n]+_)/g;
  var HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*)$/;
  var FENCE_RE = /^\s{0,3}```(.*)$/;
  var HR_RE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
  var QUOTE_RE = /^\s{0,3}>\s?(.*)$/;
  var UL_RE = /^\s{0,3}[-*+]\s+(.*)$/;
  var OL_RE = /^\s{0,3}(\d+)[.)]\s+(.*)$/;

  function safeHref(raw) {
    try {
      var url = new URL(raw);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
    } catch (error) {
      /* not a full URL */
    }
    return null;
  }

  function makeCode(doc, text) {
    var el = doc.createElement('code');
    el.textContent = text;
    return el;
  }

  function isWordChar(ch) {
    return !!ch && /[A-Za-z0-9]/.test(ch);
  }

  function renderInline(text, doc) {
    var frag = doc.createDocumentFragment();
    var source = String(text || '');
    var last = 0;
    var inlineRe = new RegExp(INLINE_RE.source, 'g');
    var match = inlineRe.exec(source);
    while (match) {
      if (match.index > last) {
        frag.appendChild(doc.createTextNode(source.slice(last, match.index)));
      }
      var token = match[0];
      var prev = source.charAt(match.index - 1);
      var next = source.charAt(match.index + token.length);
      var underscore = token.charAt(0) === '_';
      if (underscore && (isWordChar(prev) || isWordChar(next))) {
        frag.appendChild(doc.createTextNode(token));
        last = match.index + token.length;
        match = inlineRe.exec(source);
        continue;
      }
      if (token.charAt(0) === '`') {
        frag.appendChild(makeCode(doc, token.slice(1, -1)));
      } else if (token.charAt(0) === '[') {
        var close = token.indexOf('](');
        var label = token.slice(1, close);
        var rawHref = token.slice(close + 2, -1);
        var href = safeHref(rawHref);
        if (href) {
          var anchor = doc.createElement('a');
          anchor.setAttribute('href', href);
          anchor.setAttribute('target', '_blank');
          anchor.setAttribute('rel', 'noopener noreferrer');
          anchor.textContent = label;
          frag.appendChild(anchor);
        } else {
          frag.appendChild(doc.createTextNode(token));
        }
      } else if (token.indexOf('**') === 0 || token.indexOf('__') === 0) {
        var strong = doc.createElement('strong');
        strong.appendChild(renderInline(token.slice(2, -2), doc));
        frag.appendChild(strong);
      } else {
        var em = doc.createElement('em');
        em.appendChild(renderInline(token.slice(1, -1), doc));
        frag.appendChild(em);
      }
      last = match.index + token.length;
      match = inlineRe.exec(source);
    }
    if (last < source.length) {
      frag.appendChild(doc.createTextNode(source.slice(last)));
    }
    return frag;
  }

  function appendInlineLines(parent, lines, doc) {
    for (var i = 0; i < lines.length; i++) {
      if (i > 0) parent.appendChild(doc.createElement('br'));
      parent.appendChild(renderInline(lines[i], doc));
    }
  }

  function appendCodeBlock(frag, code, lang, doc, streaming) {
    var wrap = doc.createElement('div');
    wrap.className = 'code-block';

    var head = doc.createElement('div');
    head.className = 'code-head';

    var label = doc.createElement('span');
    label.className = 'code-lang';
    label.textContent = lang ? lang.slice(0, 24) : 'code';

    var copy = doc.createElement('button');
    copy.type = 'button';
    copy.className = 'copy-btn';
    copy.setAttribute('aria-label', 'Copy code block');
    copy.textContent = 'Copy';
    if (streaming) {
      copy.disabled = true;
      copy.title = 'Copy is ready when the reply finishes.';
    }

    head.appendChild(label);
    head.appendChild(copy);

    var pre = doc.createElement('pre');
    var codeEl = doc.createElement('code');
    if (lang) {
      var safeLang = lang.replace(/[^A-Za-z0-9_+-]/g, '').slice(0, 24);
      if (safeLang) codeEl.className = 'language-' + safeLang;
    }
    codeEl.textContent = code;
    pre.appendChild(codeEl);
    wrap.appendChild(head);
    wrap.appendChild(pre);
    frag.appendChild(wrap);
  }

  function isBlockStart(line) {
    return (
      FENCE_RE.test(line) ||
      HEADING_RE.test(line) ||
      HR_RE.test(line) ||
      QUOTE_RE.test(line) ||
      UL_RE.test(line) ||
      OL_RE.test(line)
    );
  }

  function renderMarkdown(text, options) {
    var opts = options && typeof options === 'object' ? options : {};
    var doc = opts.doc || document;
    var frag = doc.createDocumentFragment();
    var source = typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : '';
    var lines = source.split('\n');
    var streaming = Boolean(opts.streaming);
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];
      var fence = FENCE_RE.exec(line);
      if (fence) {
        var lang = String(fence[1] || '').trim().split(/\s+/)[0] || '';
        var codeLines = [];
        i += 1;
        while (i < lines.length && !/^\s{0,3}```/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        appendCodeBlock(frag, codeLines.join('\n'), lang, doc, streaming);
        continue;
      }

      var heading = HEADING_RE.exec(line);
      if (heading) {
        var level = Math.min(6, Math.max(1, heading[1].length));
        var h = doc.createElement('h' + level);
        h.appendChild(renderInline(heading[2], doc));
        frag.appendChild(h);
        i += 1;
        continue;
      }

      if (HR_RE.test(line)) {
        frag.appendChild(doc.createElement('hr'));
        i += 1;
        continue;
      }

      if (QUOTE_RE.test(line)) {
        var quoteLines = [];
        while (i < lines.length && QUOTE_RE.test(lines[i])) {
          var q = QUOTE_RE.exec(lines[i]);
          quoteLines.push(q ? q[1] : '');
          i += 1;
        }
        var blockquote = doc.createElement('blockquote');
        blockquote.appendChild(renderMarkdown(quoteLines.join('\n'), { doc: doc, streaming: streaming }));
        frag.appendChild(blockquote);
        continue;
      }

      if (UL_RE.test(line)) {
        var ul = doc.createElement('ul');
        while (i < lines.length && UL_RE.test(lines[i])) {
          var item = UL_RE.exec(lines[i]);
          var li = doc.createElement('li');
          li.appendChild(renderInline(item ? item[1] : '', doc));
          ul.appendChild(li);
          i += 1;
        }
        frag.appendChild(ul);
        continue;
      }

      var ordered = OL_RE.exec(line);
      if (ordered) {
        var ol = doc.createElement('ol');
        var start = Number(ordered[1]);
        if (Number.isFinite(start) && start > 1) ol.setAttribute('start', String(start));
        while (i < lines.length && OL_RE.test(lines[i])) {
          var oItem = OL_RE.exec(lines[i]);
          var oli = doc.createElement('li');
          oli.appendChild(renderInline(oItem ? oItem[2] : '', doc));
          ol.appendChild(oli);
          i += 1;
        }
        frag.appendChild(ol);
        continue;
      }

      if (!line.trim()) {
        i += 1;
        continue;
      }

      var paraLines = [];
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
        paraLines.push(lines[i].trim());
        i += 1;
      }
      if (paraLines.length === 0) {
        paraLines.push(line.trim());
        i += 1;
      }
      var p = doc.createElement('p');
      appendInlineLines(p, paraLines, doc);
      frag.appendChild(p);
    }

    return frag;
  }

  var root = typeof window !== 'undefined' ? window : globalThis;
  root.KeyhushMarkdown = { renderMarkdown: renderMarkdown };
})();
