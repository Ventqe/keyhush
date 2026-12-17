/* keyhush site script. No network requests. */
(function () {
  'use strict';

  var root = document.documentElement;
  root.classList.remove('no-js');
  root.classList.add('js');

  var each = function (list, fn) {
    Array.prototype.forEach.call(list, fn);
  };

  var motionQuery = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  var prefersReduced = !!(motionQuery && motionQuery.matches);

  /* Loading screen (home page only) */
  var loadingScreen = document.querySelector('[data-loading-screen]');
  var loadingDone = false;
  var leaveLoadingTimer = 0;
  var finishLoadingTimer = 0;

  var cleanupLoadingListeners = function () {
    if (!loadingScreen) return;
    loadingScreen.removeEventListener('click', onSkipLoading);
    document.removeEventListener('keydown', onLoadingKey);
  };

  var finishLoading = function () {
    if (loadingDone) return;
    loadingDone = true;
    window.clearTimeout(leaveLoadingTimer);
    window.clearTimeout(finishLoadingTimer);
    cleanupLoadingListeners();
    if (loadingScreen) {
      loadingScreen.classList.remove('is-leaving');
      loadingScreen.hidden = true;
    }
    root.classList.remove('is-loading');
    root.classList.add('is-ready');
  };

  var leaveLoading = function () {
    if (loadingDone || !loadingScreen || loadingScreen.classList.contains('is-leaving')) return;
    window.clearTimeout(leaveLoadingTimer);
    cleanupLoadingListeners();
    loadingScreen.classList.add('is-leaving');
    finishLoadingTimer = window.setTimeout(finishLoading, 360);
  };

  var onSkipLoading = function () {
    leaveLoading();
  };

  var onLoadingKey = function (event) {
    var key = event.key;
    if (key === 'Enter' || key === ' ' || key === 'Spacebar' || key === 'Escape') {
      event.preventDefault();
      leaveLoading();
    }
  };

  var navigationType = '';
  try {
    if (window.performance && typeof window.performance.getEntriesByType === 'function') {
      var navEntries = window.performance.getEntriesByType('navigation');
      if (navEntries && navEntries.length && navEntries[0].type) {
        navigationType = navEntries[0].type;
      }
    }
  } catch (error) {
    navigationType = '';
  }

  if (!loadingScreen || prefersReduced || navigationType === 'back_forward') {
    finishLoading();
  } else {
    root.classList.add('is-loading');
    loadingScreen.addEventListener('click', onSkipLoading);
    document.addEventListener('keydown', onLoadingKey);
    leaveLoadingTimer = window.setTimeout(leaveLoading, 650);
  }

  /* Scroll reveals and cartoon motion hooks */
  var revealItems = [];
  var markReveal = function (el, kind, stagger) {
    if (!el || el.getAttribute('data-reveal')) return;
    el.setAttribute('data-reveal', kind);
    if (typeof stagger === 'number') {
      el.setAttribute('data-stagger', String(Math.max(0, Math.min(5, stagger))));
    }
    revealItems.push(el);
  };

  var markGroup = function (parentSelector, childSelector) {
    each(document.querySelectorAll(parentSelector), function (group) {
      var nodes = childSelector ? group.querySelectorAll(childSelector) : group.children;
      var index = 0;
      each(nodes, function (node) {
        if (!node || node.nodeType !== 1) return;
        if (childSelector && (!node.matches || !node.matches(childSelector))) return;
        markReveal(node, 'pop', index);
        index += 1;
      });
    });
  };

  if (!prefersReduced) {
    root.classList.add('motion');

    each(document.querySelectorAll('.eyebrow'), function (el) {
      markReveal(el, 'sticker', 0);
    });

    each(document.querySelectorAll('.section-head > h2'), function (el) {
      markReveal(el, 'pop', 1);
    });
    each(document.querySelectorAll('.section-head > .lede'), function (el) {
      markReveal(el, 'pop', 2);
    });

    each(document.querySelectorAll('.phone-copy > h2'), function (el) {
      markReveal(el, 'pop', 1);
    });
    each(document.querySelectorAll('.phone-copy > .lede'), function (el) {
      markReveal(el, 'pop', 2);
    });
    markReveal(document.querySelector('.phone-command'), 'pop', 3);
    markReveal(document.querySelector('.phone-steps'), 'pop', 4);
    markReveal(document.querySelector('.phone-keyline'), 'pop', 5);

    each(document.querySelectorAll('.cta-copy > h2'), function (el) {
      markReveal(el, 'pop', 1);
    });
    each(document.querySelectorAll('.cta-copy > p:not(.eyebrow)'), function (el) {
      markReveal(el, 'pop', 2);
    });
    markReveal(document.querySelector('.cta-actions'), 'pop', 3);

    markGroup('.why-grid', '.why-card');
    markGroup('.steps', '.step-card');
    markGroup('.info-grid', '.info-card');
    markGroup('.commands-grid', '.command-card');
    markGroup('.security-grid', '.security-card');
    markGroup('.faq-list', '.faq-item');
    markGroup('.roadmap-featured', '.road-card');
    markGroup('.road-grid', '.road-card');
    markGroup('.trust-flow', null);
    markGroup('.footer-grid', null);

    each(document.querySelectorAll(
      '.maker-note, .start-next, .phone-art, .safety-card, .table-card, .fine-print, ' +
      '.planned-panel, .planned-note, .tip-bar, .honest-panel, .road-subhead, .road-more, .terminal-demo, .footer-bottom'
    ), function (el) {
      markReveal(el, 'pop', 0);
    });
  }

  var revealAll = function () {
    each(revealItems, function (el) {
      el.classList.add('is-revealed');
    });
  };

  if (!prefersReduced && revealItems.length) {
    if ('IntersectionObserver' in window) {
      try {
        var revealObserver = new IntersectionObserver(function (entries, observer) {
          each(entries, function (entry) {
            if (!entry.isIntersecting) return;
            entry.target.classList.add('is-revealed');
            observer.unobserve(entry.target);
          });
        }, { threshold: 0.08, rootMargin: '0px' });
        each(revealItems, function (el) {
          revealObserver.observe(el);
        });
      } catch (error) {
        revealAll();
      }
    } else {
      revealAll();
    }
  }

  /* Sparkle burst for copy and replay buttons */
  var burst = function (button) {
    if (!button || !root.classList.contains('motion')) return;
    var oldSparks = button.querySelectorAll('.spark');
    each(oldSparks, function (node) {
      if (node.parentNode) node.parentNode.removeChild(node);
    });
    if (button._sparkTimer) {
      window.clearTimeout(button._sparkTimer);
      button._sparkTimer = 0;
    }
    var colors = ['spark-gold', 'spark-aqua', 'spark-paper'];
    for (var i = 1; i <= 8; i += 1) {
      var spark = document.createElement('span');
      spark.className = 'spark spark-' + i + ' ' + colors[(i - 1) % colors.length];
      spark.setAttribute('aria-hidden', 'true');
      button.appendChild(spark);
    }
    button._sparkTimer = window.setTimeout(function () {
      var sparks = button.querySelectorAll('.spark');
      each(sparks, function (node) {
        if (node.parentNode) node.parentNode.removeChild(node);
      });
      button._sparkTimer = 0;
    }, 700);
  };

  /* Sticky header shadow */
  var header = document.querySelector('[data-header]');
  if (header) {
    var updateHeader = function () {
      header.classList.toggle('is-scrolled', window.scrollY > 8);
    };
    updateHeader();
    window.addEventListener('scroll', updateHeader, { passive: true });
  }

  /* Mobile menu */
  var navToggle = document.querySelector('[data-nav-toggle]');
  if (navToggle && header) {
    var setMenu = function (open) {
      header.classList.toggle('nav-open', open);
      document.body.classList.toggle('nav-open', open);
      navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      navToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    };
    var isMenuOpen = function () {
      return navToggle.getAttribute('aria-expanded') === 'true';
    };

    navToggle.addEventListener('click', function () {
      setMenu(!isMenuOpen());
    });

    header.addEventListener('click', function (event) {
      var target = event.target;
      if (target && target.closest && target.closest('#site-nav a')) {
        setMenu(false);
      }
    });

    document.addEventListener('click', function (event) {
      if (!isMenuOpen()) return;
      var target = event.target;
      if (target && target.closest && (target.closest('#site-nav') || target.closest('[data-nav-toggle]'))) {
        return;
      }
      setMenu(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && isMenuOpen()) {
        setMenu(false);
        navToggle.focus();
      }
    });

    window.addEventListener('resize', function () {
      if (window.innerWidth >= 1000 && isMenuOpen()) {
        setMenu(false);
      }
    });
  }

  /* Copy buttons */
  var copyStatus = document.getElementById('copy-status');
  var copyStatusTimer = 0;

  var legacyCopy = function (text) {
    var area = document.createElement('textarea');
    area.className = 'clipboard-helper';
    area.value = text;
    area.setAttribute('readonly', '');
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  };

  var copyText = function (text) {
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return legacyCopy(text); }
      );
    }
    return Promise.resolve(legacyCopy(text));
  };

  var copyButtons = document.querySelectorAll('[data-copy]');
  Array.prototype.forEach.call(copyButtons, function (button) {
    var timer = 0;
    var label = button.querySelector('[data-copy-label]');

    button.addEventListener('click', function () {
      var text = button.getAttribute('data-copy') || '';
      copyText(text).then(function (ok) {
        window.clearTimeout(timer);
        button.classList.toggle('is-copied', ok);
        if (label) label.textContent = ok ? 'Copied' : 'Try again';
        window.clearTimeout(copyStatusTimer);
        if (copyStatus) {
          var message = ok
            ? 'Copied to clipboard: ' + text
            : 'Could not copy. Select the command and copy it by hand.';
          copyStatus.textContent = '';
          window.setTimeout(function () {
            copyStatus.textContent = message;
          }, 30);
        }
        if (ok) burst(button);
        copyStatusTimer = window.setTimeout(function () {
          if (copyStatus) copyStatus.textContent = '';
        }, 2200);
        timer = window.setTimeout(function () {
          button.classList.remove('is-copied');
          if (label) label.textContent = 'Copy';
        }, 2200);
      });
    });
  });

  /* Reduced-motion changes after load */
  if (motionQuery) {
    var onMotionPreferenceChange = function (event) {
      if (!event.matches) return;
      finishLoading();
      root.classList.remove('motion');
      root.classList.add('is-ready');
      revealAll();
    };
    if (typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', onMotionPreferenceChange);
    } else if (typeof motionQuery.addListener === 'function') {
      motionQuery.addListener(onMotionPreferenceChange);
    }
  }

  /* Interactive example terminal */
  var screen = document.querySelector('[data-demo-screen]');
  var log = document.querySelector('[data-demo-log]');
  if (!screen || !log) return;

  var reduceMotion = prefersReduced;

  var providerInfo = {
    groq: { name: 'Groq', defaultModel: 'openai/gpt-oss-120b', keyMask: 'gsk_...7x6w' },
    openrouter: { name: 'OpenRouter', defaultModel: 'openrouter/free', keyMask: 'sk-or-v1-...9a3c' }
  };

  var state = {
    provider: 'openrouter',
    model: 'z-ai/glm-5.3:free',
    history: 1,
    chatIndex: 1
  };

  var answers = [
    {
      q: 'why is the sky blue? keep it short',
      a: 'Air scatters blue light from the sun more than red light. That blue reaches your eyes from all over the sky.'
    },
    {
      q: 'write a short note asking for Friday off',
      a: 'Hi, I would like to take Friday off for a personal matter. I will catch up on anything urgent before I go. Thanks.'
    },
    {
      q: 'plan a simple dinner with what I have',
      a: 'Roast chopped vegetables and a can of chickpeas with oil, salt and pepper at 200 C for 25 minutes. Serve with rice or bread.'
    }
  ];

  var makeNode = function (tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  var initialRender = false;
  var markNew = function (el) {
    if (!initialRender) el.classList.add('is-new');
  };

  var addYou = function (text) {
    var line = makeNode('p', 'log-line log-cmd');
    line.appendChild(makeNode('span', 'log-mark mark-user', 'you ›'));
    line.appendChild(makeNode('span', /^\//.test(text) ? 'log-command' : '', text));
    markNew(line);
    log.appendChild(line);
  };

  var addAI = function (text) {
    var line = makeNode('p', 'log-line log-cmd');
    line.appendChild(makeNode('span', 'log-mark mark-ai', 'ai ›'));
    line.appendChild(makeNode('span', '', text));
    markNew(line);
    log.appendChild(line);
  };

  var addPrompt = function () {
    var line = makeNode('p', 'log-line log-cmd');
    line.appendChild(makeNode('span', 'log-mark mark-prompt', '$'));
    line.appendChild(makeNode('span', '', 'npx github:Ventqe/keyhush'));
    log.appendChild(line);
  };

  var addOut = function (parts) {
    var box = makeNode('div', 'log-out');
    parts.forEach(function (part) {
      if (typeof part === 'string') {
        box.appendChild(document.createTextNode(part));
      } else {
        box.appendChild(makeNode('span', part[0], part[1]));
      }
    });
    markNew(box);
    log.appendChild(box);
  };

  var addKV = function (rows) {
    var box = makeNode('div', 'log-out log-kv');
    rows.forEach(function (row) {
      box.appendChild(makeNode('span', 'kv-k', row[0]));
      var value = makeNode('span', 'kv-v');
      value.appendChild(document.createTextNode(row[1]));
      if (row[2]) value.appendChild(makeNode('span', 'log-dim', row[2]));
      box.appendChild(value);
    });
    markNew(box);
    log.appendChild(box);
  };

  var addCursor = function () {
    var line = makeNode('p', 'log-line log-cmd log-cursor-line');
    line.appendChild(makeNode('span', 'log-mark mark-user', 'you ›'));
    var cursor = makeNode('span', 'cursor', '▍');
    cursor.setAttribute('aria-hidden', 'true');
    line.appendChild(cursor);
    log.appendChild(line);
  };

  var removeCursor = function () {
    var current = log.querySelector('.log-cursor-line');
    if (current) current.remove();
  };

  var scrollToEnd = function () {
    if (typeof screen.scrollTo === 'function' && !reduceMotion) {
      screen.scrollTo({ top: screen.scrollHeight, behavior: 'smooth' });
    } else {
      screen.scrollTop = screen.scrollHeight;
    }
  };

  var renderInitial = function () {
    state.provider = 'openrouter';
    state.model = 'z-ai/glm-5.3:free';
    state.history = 1;
    state.chatIndex = 1;
    log.textContent = '';

    initialRender = true;
    addPrompt();
    addYou(answers[0].q);
    addAI(answers[0].a);
    addYou('/provider openrouter');
    addOut(['Switched to OpenRouter ', ['log-dim', '(model: openrouter/free). History kept.']]);
    addYou('/model z-ai/glm-5.3:free');
    addOut(['Model set to ', ['log-strong', 'z-ai/glm-5.3:free'], ['log-dim', ' (OpenRouter). History kept.']]);
    addYou('/status');
    addKV([
      ['Provider', 'OpenRouter'],
      ['Model', 'z-ai/glm-5.3:free'],
      ['Theme', 'hush'],
      ['Key', 'sk-or-v1-...9a3c', ' (OS keychain)'],
      ['History', '1 message']
    ]);
    addYou('/clear');
    addOut(['Conversation cleared.']);
    addCursor();
    initialRender = false;

    screen.scrollTop = 0;
  };

  var runAction = function (action) {
    if (action === 'ask') {
      var entry = answers[state.chatIndex % answers.length];
      state.chatIndex += 1;
      state.history += 1;
      removeCursor();
      addYou(entry.q);
      addAI(entry.a);
      addCursor();
      scrollToEnd();
      return;
    }

    if (action === 'provider') {
      removeCursor();
      if (state.provider === 'openrouter') {
        state.provider = 'groq';
        state.model = providerInfo.groq.defaultModel;
        addYou('/provider groq');
        addOut(['Switched to Groq ', ['log-dim', '(model: openai/gpt-oss-120b). History kept.']]);
      } else {
        state.provider = 'openrouter';
        state.model = providerInfo.openrouter.defaultModel;
        addYou('/provider openrouter');
        addOut(['Switched to OpenRouter ', ['log-dim', '(model: openrouter/free). History kept.']]);
      }
      addCursor();
      scrollToEnd();
      return;
    }

    if (action === 'model') {
      removeCursor();
      if (state.provider === 'openrouter') {
        if (state.model !== 'z-ai/glm-5.3:free') {
          state.model = 'z-ai/glm-5.3:free';
          addYou('/model z-ai/glm-5.3:free');
          addOut(['Model set to ', ['log-strong', 'z-ai/glm-5.3:free'], ['log-dim', ' (OpenRouter). History kept.']]);
        } else {
          addYou('/model');
          addOut(['Current model: z-ai/glm-5.3:free ', ['log-dim', '(OpenRouter).']]);
        }
      } else {
        addYou('/model');
        addOut(['Current model: openai/gpt-oss-120b ', ['log-dim', '(Groq). Try /provider to switch.']]);
      }
      addCursor();
      scrollToEnd();
      return;
    }

    if (action === 'status') {
      removeCursor();
      addYou('/status');
      addKV([
        ['Provider', providerInfo[state.provider].name],
        ['Model', state.model],
        ['Theme', 'hush'],
        ['Key', providerInfo[state.provider].keyMask, ' (OS keychain)'],
        ['History', state.history + (state.history === 1 ? ' message' : ' messages')]
      ]);
      addCursor();
      scrollToEnd();
      return;
    }

    if (action === 'clear') {
      removeCursor();
      state.history = 0;
      log.textContent = '';
      addYou('/clear');
      addOut(['Conversation cleared.']);
      addCursor();
      scrollToEnd();
    }
  };

  var actionButtons = document.querySelectorAll('[data-demo-action]');
  Array.prototype.forEach.call(actionButtons, function (button) {
    button.addEventListener('click', function () {
      runAction(button.getAttribute('data-demo-action'));
    });
  });

  var resetButton = document.querySelector('[data-demo-reset]');
  if (resetButton) {
    resetButton.addEventListener('click', function () {
      renderInitial();
      burst(resetButton);
    });
  }
})();
