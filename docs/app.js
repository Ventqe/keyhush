/* keyhush site script. No network requests, no inline styles, no dependencies. */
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

  /* ---------- Short loading screen ---------- */
  var loadingScreen = document.querySelector('[data-loading-screen]');
  var loadingDone = false;
  var leaveTimer = 0;
  var finishTimer = 0;

  var onLoadingKey = function () {
    leaveLoading();
  };

  var cleanupLoading = function () {
    document.removeEventListener('keydown', onLoadingKey);
    if (loadingScreen) loadingScreen.removeEventListener('click', leaveLoading);
  };

  var finishLoading = function () {
    if (loadingDone) return;
    loadingDone = true;
    window.clearTimeout(leaveTimer);
    window.clearTimeout(finishTimer);
    cleanupLoading();
    if (loadingScreen) {
      loadingScreen.classList.remove('is-leaving');
      loadingScreen.hidden = true;
    }
    root.classList.remove('is-loading');
    root.classList.add('is-ready');
  };

  var leaveLoading = function () {
    if (loadingDone || !loadingScreen || loadingScreen.classList.contains('is-leaving')) return;
    window.clearTimeout(leaveTimer);
    window.clearTimeout(finishTimer);
    cleanupLoading();
    loadingScreen.classList.add('is-leaving');
    finishTimer = window.setTimeout(finishLoading, 300);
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
    loadingScreen.hidden = false;
    root.classList.add('is-loading');
    loadingScreen.addEventListener('click', leaveLoading);
    document.addEventListener('keydown', onLoadingKey);
    leaveTimer = window.setTimeout(leaveLoading, 560);
  }

  /* ---------- Sticky header shadow ---------- */
  var header = document.querySelector('[data-header]');
  if (header) {
    var updateHeader = function () {
      header.classList.toggle('is-scrolled', window.scrollY > 8);
    };
    updateHeader();
    window.addEventListener('scroll', updateHeader, { passive: true });
  }

  /* ---------- Mobile menu ---------- */
  var navToggle = document.querySelector('[data-nav-toggle]');
  if (navToggle && header) {
    var setMenu = function (open) {
      header.classList.toggle('nav-open', open);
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
      if (target && target.closest && target.closest('#site-nav a')) setMenu(false);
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
      if (window.innerWidth > 960 && isMenuOpen()) setMenu(false);
    });
  }

  /* ---------- Install command tabs ---------- */
  each(document.querySelectorAll('[data-tabs]'), function (tablist) {
    var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
    if (!tabs.length) return;

    var selectTab = function (tab, focus) {
      tabs.forEach(function (item) {
        var selected = item === tab;
        item.setAttribute('aria-selected', selected ? 'true' : 'false');
        item.tabIndex = selected ? 0 : -1;
        var panel = document.getElementById(item.getAttribute('aria-controls'));
        if (panel) panel.hidden = !selected;
      });
      if (focus) tab.focus();
    };

    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () {
        selectTab(tab, false);
      });
      tab.addEventListener('keydown', function (event) {
        var next = -1;
        if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        if (next === -1) return;
        event.preventDefault();
        selectTab(tabs[next], true);
      });
    });

    var initial = tabs.filter(function (tab) {
      return tab.getAttribute('aria-selected') === 'true';
    })[0] || tabs[0];
    selectTab(initial, false);
  });

  /* ---------- Copy buttons ---------- */
  var copyStatus = document.getElementById('copy-status');
  var copyStatusTimer = 0;

  var legacyCopy = function (text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.className = 'sr-only';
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

  each(document.querySelectorAll('[data-copy]'), function (button) {
    var timer = 0;
    var label = button.querySelector('[data-copy-label]');
    var idleLabel = label ? label.textContent : 'Copy';

    button.hidden = false;
    button.addEventListener('click', function () {
      var text = button.getAttribute('data-copy') || '';
      copyText(text).then(function (ok) {
        window.clearTimeout(timer);
        button.classList.toggle('is-copied', ok);
        if (label) label.textContent = ok ? 'Copied!' : 'Try again';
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
        timer = window.setTimeout(function () {
          button.classList.remove('is-copied');
          if (label) label.textContent = idleLabel;
          if (copyStatus) copyStatus.textContent = '';
        }, 2200);
      });
    });
  });

  /* ---------- Animated example terminal ---------- */
  var demo = document.querySelector('[data-demo]');
  var setupDemo = null;

  if (demo) {
    var screenEl = demo.querySelector('[data-demo-screen]');
    var lines = Array.prototype.slice.call(demo.querySelectorAll('[data-demo-line]'));
    var cursorLine = demo.querySelector('[data-demo-cursor]');
    var controls = demo.querySelector('[data-demo-controls]');
    var toggleBtn = demo.querySelector('[data-demo-toggle]');
    var toggleLabel = demo.querySelector('[data-demo-toggle-label]');
    var skipBtn = demo.querySelector('[data-demo-skip]');
    var replayBtn = demo.querySelector('[data-demo-replay]');

    var items = lines.map(function (line) {
      var typeEl = line.querySelector('.t-type');
      return {
        el: line,
        typeEl: typeEl,
        text: typeEl ? typeEl.textContent : '',
        mode: line.getAttribute('data-type') || 'out',
        waitMs: parseInt(line.getAttribute('data-wait') || '0', 10) || 0
      };
    });

    var runId = 0;
    var paused = false;
    var started = false;
    var done = false;
    var resumeQueue = [];
    var observer = null;

    var wait = function (ms, token) {
      return new Promise(function (resolve) {
        window.setTimeout(function () {
          resolve(token === runId);
        }, ms);
      });
    };

    var checkpoint = function (token) {
      if (token !== runId) return Promise.resolve(false);
      if (!paused) return Promise.resolve(true);
      return new Promise(function (resolve) {
        resumeQueue.push(function () {
          resolve(token === runId && !paused);
        });
      });
    };

    var flushResume = function () {
      var queue = resumeQueue;
      resumeQueue = [];
      queue.forEach(function (fn) { fn(); });
    };

    var scrollToEnd = function () {
      if (screenEl) screenEl.scrollTop = screenEl.scrollHeight;
    };

    var updateToggle = function () {
      if (toggleLabel) toggleLabel.textContent = paused ? 'Resume' : 'Pause';
      if (toggleBtn) toggleBtn.setAttribute('aria-label', paused ? 'Resume animation' : 'Pause animation');
    };

    var setDone = function (value) {
      done = value;
      var active = document.activeElement;
      if (toggleBtn) toggleBtn.hidden = value;
      if (skipBtn) skipBtn.hidden = value;
      if (replayBtn) replayBtn.hidden = false;
      if (value && replayBtn && (active === toggleBtn || active === skipBtn)) replayBtn.focus();
    };

    var reset = function () {
      items.forEach(function (item) {
        item.el.hidden = true;
        if (item.typeEl) item.typeEl.textContent = '';
      });
      if (cursorLine) cursorLine.hidden = false;
      if (screenEl) screenEl.scrollTop = 0;
    };

    var revealAll = function () {
      items.forEach(function (item) {
        item.el.hidden = false;
        if (item.typeEl) item.typeEl.textContent = item.text;
      });
      if (cursorLine) cursorLine.hidden = false;
      scrollToEnd();
    };

    var run = function (token) {
      reset();

      var step = function (index) {
        if (token !== runId) return;
        if (index >= items.length) {
          setDone(true);
          scrollToEnd();
          return;
        }
        var item = items[index];

        checkpoint(token).then(function (ready) {
          if (!ready) return;
          var afterWait = function () {
            checkpoint(token).then(function (stillReady) {
              if (!stillReady) return;
              item.el.hidden = false;
              scrollToEnd();

              if (!item.typeEl) {
                step(index + 1);
                return;
              }

              var text = item.text;
              var charMs = item.mode === 'fast' ? 8 : 17;
              var pos = 0;

              var typeNext = function () {
                if (token !== runId) return;
                checkpoint(token).then(function (typing) {
                  if (!typing) return;
                  pos += 1;
                  item.typeEl.textContent = text.slice(0, pos);
                  scrollToEnd();
                  if (pos >= text.length) {
                    window.setTimeout(function () {
                      if (token === runId) step(index + 1);
                    }, 90);
                    return;
                  }
                  window.setTimeout(typeNext, charMs);
                });
              };
              typeNext();
            });
          };

          if (item.waitMs > 0) {
            wait(item.waitMs, token).then(function (ok) {
              if (ok) afterWait();
            });
          } else {
            afterWait();
          }
        });
      };

      step(0);
    };

    var startRun = function (startPaused) {
      runId += 1;
      paused = false;
      flushResume();
      var token = runId;
      paused = !!startPaused;
      started = true;
      setDone(false);
      updateToggle();
      run(token);
    };

    var stopRun = function () {
      runId += 1;
      paused = false;
      flushResume();
      started = false;
      done = false;
    };

    setupDemo = function () {
      if (observer) {
        observer.disconnect();
        observer = null;
      }

      if (prefersReduced) {
        stopRun();
        revealAll();
        if (screenEl) screenEl.scrollTop = 0;
        if (controls) controls.hidden = true;
        return;
      }

      if (controls) controls.hidden = false;
      reset();
      setDone(false);
      started = false;
      paused = false;
      updateToggle();

      if ('IntersectionObserver' in window) {
        observer = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            if (observer) {
              observer.disconnect();
              observer = null;
            }
            if (!started && !prefersReduced && !done) startRun(false);
          });
        }, { threshold: 0.2 });
        observer.observe(demo);
      } else {
        startRun(false);
      }
    };

    if (toggleBtn) {
      toggleBtn.addEventListener('click', function () {
        if (done) return;
        if (!started) {
          startRun(true);
          return;
        }
        paused = !paused;
        updateToggle();
        if (!paused) flushResume();
      });
    }

    if (skipBtn) {
      skipBtn.addEventListener('click', function () {
        if (prefersReduced) return;
        stopRun();
        revealAll();
        setDone(true);
        updateToggle();
      });
    }

    if (replayBtn) {
      replayBtn.addEventListener('click', function () {
        if (prefersReduced) return;
        startRun(false);
      });
    }

    setupDemo();
  }

  /* ---------- React to reduced-motion changes ---------- */
  if (motionQuery) {
    var onMotionChange = function (event) {
      prefersReduced = event.matches;
      if (prefersReduced) {
        finishLoading();
        root.classList.remove('is-loading');
        root.classList.add('is-ready');
      }
      if (setupDemo) setupDemo();
    };
    if (typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', onMotionChange);
    } else if (typeof motionQuery.addListener === 'function') {
      motionQuery.addListener(onMotionChange);
    }
  }
})();
