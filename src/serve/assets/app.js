(function () {
  'use strict';

  function byId(id) {
    return document.getElementById(id);
  }

  var els = {
    bootView: byId('boot-view'),
    offlineView: byId('offline-view'),
    offlineRetry: byId('offline-retry'),
    offlineStatus: byId('offline-status'),
    pairView: byId('pair-view'),
    pairTitle: byId('pair-title'),
    pairCallout: byId('pair-callout'),
    pairCode: byId('pair-code'),
    pairBtn: byId('pair-btn'),
    pairStatus: byId('pair-status'),
    chatView: byId('chat-view'),
    providerLabel: byId('provider-label'),
    modelLabel: byId('model-label'),
    stateBar: byId('state-bar'),
    newChatBtn: byId('new-chat-btn'),
    helpBtn: byId('help-btn'),
    settingsBtn: byId('settings-btn'),
    messages: byId('messages'),
    emptyState: byId('empty-state'),
    jumpBtn: byId('jump-btn'),
    input: byId('input'),
    sendBtn: byId('send-btn'),
    sendIcon: byId('send-icon'),
    stopIcon: byId('stop-icon'),
    chatStatus: byId('chat-status'),
    helpDialog: byId('help-dialog'),
    helpClose: byId('help-close'),
    dialog: byId('settings-dialog'),
    sheetClose: byId('sheet-close'),
    providerSelect: byId('provider-select'),
    providerKeyNote: byId('provider-key-note'),
    providerApply: byId('provider-apply'),
    modelSelect: byId('model-select'),
    modelNote: byId('model-note'),
    modelInput: byId('model-input'),
    modelApply: byId('model-apply'),
    sheetStatus: byId('sheet-status'),
    unpairBtn: byId('unpair-btn')
  };

  var state = {
    paired: false,
    provider: null,
    providerLabel: '',
    model: null,
    providers: []
  };

  var providerInfo = [];
  var modelOptions = [];
  var pairMode = 'normal';
  var generation = 0;
  var streaming = false;
  var streamAbort = null;
  var commandBusy = false;
  var pairBusy = false;
  var coarsePointer = false;
  var modelsRequestId = 0;
  var modelsLoading = false;

  var EXPIRED_MESSAGE = 'Your session ended. Check the PC terminal for a new pairing code, then pair again.';
  var UNPAIRED_MESSAGE = 'This phone is unpaired. Check the PC terminal for a new pairing code, then pair again.';
  var OFFLINE_MESSAGE = 'Could not reach your computer. Check that keyhush serve is still running on the PC and that your phone is on the same Wi-Fi.';

  function setStatus(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('is-error', kind === 'error');
    el.classList.toggle('is-ok', kind === 'ok');
  }

  function announce(text) {
    if (!els.chatStatus) return;
    els.chatStatus.textContent = '';
    var value = text || '';
    if (!value) return;
    window.setTimeout(function () {
      els.chatStatus.textContent = value;
    }, 30);
  }

  function prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (error) {
      return false;
    }
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function isNearBottom() {
    return els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 100;
  }

  function updateJump() {
    if (!els.jumpBtn) return;
    var far = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight > 180;
    var hasContent = els.messages.querySelector('.msg, .system, .notice') !== null;
    els.jumpBtn.hidden = !(far && hasContent);
  }

  function scrollToBottom(smooth) {
    var top = els.messages.scrollHeight;
    var behavior = smooth && !prefersReducedMotion() ? 'smooth' : 'auto';
    if (typeof els.messages.scrollTo === 'function') {
      try {
        els.messages.scrollTo({ top: top, behavior: behavior });
      } catch (error) {
        els.messages.scrollTop = top;
      }
    } else {
      els.messages.scrollTop = top;
    }
    updateJump();
  }

  function refreshEmpty() {
    var hasContent = els.messages.querySelector('.msg, .system, .notice') !== null;
    els.emptyState.hidden = hasContent;
  }

  function clearMessages() {
    var nodes = els.messages.querySelectorAll('.msg, .system, .notice');
    Array.prototype.forEach.call(nodes, function (node) {
      if (node.parentNode) node.parentNode.removeChild(node);
    });
    refreshEmpty();
    updateJump();
  }

  function renderInto(bubble, text, isStreaming) {
    clearNode(bubble);
    if (window.KeyhushMarkdown && typeof window.KeyhushMarkdown.renderMarkdown === 'function') {
      try {
        bubble.appendChild(window.KeyhushMarkdown.renderMarkdown(text || '', { streaming: Boolean(isStreaming) }));
        return;
      } catch (error) {
        clearNode(bubble);
      }
    }
    bubble.textContent = text || '';
  }

  function addMessage(role, content, meta) {
    var wrap = document.createElement('div');
    wrap.className = 'msg ' + role;
    if (role === 'assistant' && meta) {
      var metaEl = document.createElement('div');
      metaEl.className = 'msg-meta';
      metaEl.textContent = meta;
      wrap.appendChild(metaEl);
    }
    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    if (role === 'assistant') renderInto(bubble, content || '', false);
    else bubble.textContent = content || '';
    wrap.appendChild(bubble);
    els.messages.appendChild(wrap);
    refreshEmpty();
    scrollToBottom(false);
    return { wrap: wrap, bubble: bubble };
  }

  function removeElements(nodes) {
    nodes.forEach(function (node) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });
    refreshEmpty();
    updateJump();
  }

  function addNotice(text, kind) {
    var notice = document.createElement('div');
    notice.className = 'notice' + (kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : '');
    notice.textContent = text;
    els.messages.appendChild(notice);
    refreshEmpty();
    scrollToBottom(true);
  }

  function addError(message, hint, discarded) {
    var notice = document.createElement('div');
    notice.className = 'notice is-error';
    notice.setAttribute('role', 'alert');
    var main = document.createElement('div');
    main.textContent = message || 'Something went wrong.';
    notice.appendChild(main);
    if (hint) {
      var hintEl = document.createElement('span');
      hintEl.className = 'notice-hint';
      hintEl.textContent = hint;
      notice.appendChild(hintEl);
    }
    if (discarded) {
      var discardedEl = document.createElement('span');
      discardedEl.className = 'notice-hint';
      discardedEl.textContent = 'The partial reply was discarded.';
      notice.appendChild(discardedEl);
    }
    els.messages.appendChild(notice);
    refreshEmpty();
    scrollToBottom(true);
    announce(main.textContent);
  }

  function addSystem(commandText, outputText, isError) {
    var block = document.createElement('div');
    block.className = 'system' + (isError ? ' is-error' : '');
    var cmd = document.createElement('div');
    cmd.className = 'system-cmd';
    cmd.textContent = commandText;
    block.appendChild(cmd);
    if (outputText) {
      var out = document.createElement('div');
      out.className = 'system-out';
      out.textContent = outputText;
      block.appendChild(out);
    }
    els.messages.appendChild(block);
    refreshEmpty();
    scrollToBottom(true);
  }

  function friendlyError(message, hint) {
    var raw = String(message || '').trim();
    var extra = String(hint || '').trim();
    if (/no api key|missing.{0,24}key|api key.{0,24}(not found|missing)/i.test(raw)) {
      return {
        message: 'No API key for this provider on your PC. Run keyhush init on the PC, or pick another provider in Settings.',
        hint: ''
      };
    }
    if (/model[^.\n]{0,60}(not found|does not exist|not exist|unknown|invalid)|unknown model|not a valid model|invalid model|model_not_found/i.test(raw)) {
      return {
        message: 'That model was not found. Pick another model in Settings, or check the model ID.',
        hint: ''
      };
    }
    if (/incorrect api key|invalid api key|api key.{0,30}(invalid|incorrect|rejected)|unauthorized|authentication failed|rejected.{0,20}key/i.test(raw)) {
      return {
        message: 'The provider did not accept the API key saved on your PC. Check the key on the PC with keyhush init, or pick another provider in Settings.',
        hint: ''
      };
    }
    return { message: raw || 'Something went wrong.', hint: extra };
  }

  function friendlyText(message, hint) {
    var info = friendlyError(message, hint);
    return info.message + (info.hint ? '\n' + info.hint : '');
  }

  function autoGrow() {
    els.input.style.height = 'auto';
    var next = Math.min(els.input.scrollHeight, 140);
    els.input.style.height = Math.max(next, 46) + 'px';
  }

  function syncViewportHeight() {
    var height = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    if (typeof height === 'number' && height > 0) {
      document.documentElement.style.setProperty('--app-height', Math.round(height) + 'px');
    }
  }

  function providerLabelFor(id) {
    if (!id) return '';
    for (var i = 0; i < state.providers.length; i++) {
      if (state.providers[i].id === id) return state.providers[i].label;
    }
    for (var j = 0; j < providerInfo.length; j++) {
      if (providerInfo[j].id === id) return providerInfo[j].label;
    }
    return id;
  }

  function findProviderInfo(id) {
    for (var i = 0; i < providerInfo.length; i++) {
      if (providerInfo[i].id === id) return providerInfo[i];
    }
    return null;
  }

  function rememberPaired(on) {
    try {
      if (on) window.localStorage.setItem('keyhush_paired', '1');
      else window.localStorage.removeItem('keyhush_paired');
    } catch (error) {
      /* storage can be blocked; pairing still works */
    }
  }

  function populateProviders() {
    var select = els.providerSelect;
    var signature = state.providers
      .map(function (provider) {
        return provider.id + ':' + provider.label;
      })
      .join('|');
    if (select.getAttribute('data-signature') !== signature) {
      clearNode(select);
      state.providers.forEach(function (provider) {
        var option = document.createElement('option');
        option.value = provider.id;
        option.textContent = provider.label;
        select.appendChild(option);
      });
      select.setAttribute('data-signature', signature);
    }
    var exists = state.providers.some(function (provider) {
      return provider.id === select.value;
    });
    if (!exists) {
      var currentExists = state.providers.some(function (provider) {
        return provider.id === state.provider;
      });
      if (state.provider && currentExists) select.value = state.provider;
    }
  }

  function applyState(data) {
    if (!data || typeof data !== 'object') return;
    if (typeof data.provider === 'string') state.provider = data.provider;
    if (typeof data.providerLabel === 'string') state.providerLabel = data.providerLabel;
    if (Array.isArray(data.providers)) {
      state.providers = data.providers.filter(function (provider) {
        return provider && typeof provider.id === 'string' && typeof provider.label === 'string';
      });
    }
    if ('model' in data) state.model = typeof data.model === 'string' ? data.model : null;
    if (typeof data.paired === 'boolean') state.paired = data.paired;
    els.providerLabel.textContent = state.providerLabel || state.provider || '—';
    els.modelLabel.textContent = state.model || 'no model';
    els.modelInput.value = state.model || '';
    els.stateBar.setAttribute('aria-label', 'Change provider or model. Current: ' + (state.providerLabel || state.provider || 'none') + ', ' + (state.model || 'no model'));
    populateProviders();
    document.title = 'keyhush' + (state.providerLabel ? ' — ' + state.providerLabel : '');
  }

  function updateSendState() {
    if (streaming) {
      els.sendBtn.disabled = false;
      return;
    }
    els.sendBtn.disabled = commandBusy || els.input.value.trim().length === 0;
  }

  function selectedProviderIsActive() {
    var selected = els.providerSelect.value || state.provider || '';
    return !selected || selected === state.provider;
  }

  function syncModelControls() {
    var active = selectedProviderIsActive();
    var busy = streaming || commandBusy;
    els.providerApply.disabled = busy || active;
    els.modelSelect.disabled = busy || !active || modelsLoading;
    els.modelInput.disabled = busy || !active;
    els.modelApply.disabled = busy || !active;
  }

  function updateControls() {
    var busy = streaming || commandBusy;
    els.newChatBtn.disabled = busy;
    els.settingsBtn.disabled = busy;
    els.stateBar.disabled = busy;
    els.helpBtn.disabled = busy;
    els.unpairBtn.disabled = commandBusy;
    syncModelControls();
  }

  function setStreaming(on) {
    streaming = on;
    els.sendBtn.classList.toggle('is-stop', on);
    els.sendBtn.setAttribute('aria-label', on ? 'Stop reply' : 'Send message');
    els.sendBtn.setAttribute('title', on ? 'Stop reply' : 'Send message');
    els.sendIcon.hidden = on;
    els.stopIcon.hidden = !on;
    updateControls();
    updateSendState();
  }

  function updatePairButton() {
    var code = els.pairCode.value.trim();
    els.pairBtn.disabled = pairBusy || !/^\d{6}$/.test(code);
    els.pairBtn.textContent = pairBusy ? 'Pairing…' : pairMode === 'expired' ? 'Pair again' : 'Pair phone';
    els.pairCode.setAttribute('aria-busy', pairBusy ? 'true' : 'false');
  }

  function setPairMode(mode, message) {
    pairMode = mode === 'expired' ? 'expired' : 'normal';
    if (pairMode === 'expired') {
      els.pairTitle.textContent = 'Pair again';
      els.pairCallout.hidden = false;
      els.pairCallout.textContent = message || EXPIRED_MESSAGE;
    } else {
      els.pairTitle.textContent = 'Pair with your PC';
      els.pairCallout.hidden = true;
      els.pairCallout.textContent = '';
    }
    updatePairButton();
  }

  function hideBoot() {
    if (els.bootView) els.bootView.hidden = true;
  }

  function hideOffline() {
    hideBoot();
    els.offlineView.hidden = true;
  }

  function showOffline(message) {
    generation += 1;
    if (streamAbort) {
      try {
        streamAbort.abort();
      } catch (error) {
        /* ignore */
      }
    }
    streamAbort = null;
    pairBusy = false;
    setStreaming(false);
    commandBusy = false;
    els.unpairBtn.disabled = false;
    updateControls();
    updatePairButton();
    closeAllDialogs();
    hideBoot();
    els.pairView.hidden = true;
    els.chatView.hidden = true;
    els.offlineView.hidden = false;
    els.offlineStatus.textContent = message || '';
    els.offlineRetry.disabled = false;
    document.title = 'keyhush — offline';
    try {
      els.offlineRetry.focus();
    } catch (error) {
      /* ignore */
    }
  }

  function showPairView() {
    hideOffline();
    hideBoot();
    els.chatView.hidden = true;
    els.pairView.hidden = false;
    document.title = 'keyhush — pair';
    updatePairButton();
    try {
      els.pairCode.focus();
      window.scrollTo(0, 0);
    } catch (error) {
      /* ignore */
    }
  }

  function showChatView() {
    hideOffline();
    hideBoot();
    els.pairView.hidden = true;
    els.chatView.hidden = false;
    refreshEmpty();
    updateJump();
    scrollToBottom(false);
    try {
      els.input.focus({ preventScroll: true });
    } catch (error) {
      /* ignore */
    }
  }

  function handleUnpaired(message) {
    generation += 1;
    rememberPaired(false);
    if (streamAbort) {
      try {
        streamAbort.abort();
      } catch (error) {
        /* ignore */
      }
    }
    streamAbort = null;
    pairBusy = false;
    commandBusy = false;
    setStreaming(false);
    updateControls();
    closeAllDialogs();
    state.paired = false;
    clearMessages();
    els.pairCode.value = '';
    setStatus(els.pairStatus, '', '');
    announce('');
    setPairMode('expired', message || EXPIRED_MESSAGE);
    showPairView();
    try {
      els.pairCode.focus();
    } catch (error) {
      /* ignore */
    }
  }

  function restoreComposer(text) {
    if (!els.input.value.trim()) {
      els.input.value = text;
      autoGrow();
      updateSendState();
    }
  }

  async function safeJson(res) {
    try {
      return await res.json();
    } catch (error) {
      return null;
    }
  }

  async function readEvents(res, onEvent) {
    if (!res.body) throw new Error('No response body.');
    var reader = res.body.getReader();
    var decoder = new TextDecoder();
    var buffer = '';

    function handleBlock(block) {
      if (!block.trim()) return;
      var lines = block.split('\n');
      var dataLines = [];
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (line.charAt(line.length - 1) === '\r') line = line.slice(0, -1);
        if (line.indexOf('data:') === 0) dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (!dataLines.length) return;
      var parsed;
      try {
        parsed = JSON.parse(dataLines.join('\n'));
      } catch (error) {
        return;
      }
      onEvent(parsed);
    }

    for (;;) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      var parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (var j = 0; j < parts.length; j++) handleBlock(parts[j]);
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleBlock(buffer);
    try {
      reader.releaseLock();
    } catch (error) {
      /* ignore */
    }
  }

  function abortStream() {
    if (streamAbort) {
      try {
        streamAbort.abort();
      } catch (error) {
        /* ignore */
      }
    }
  }

  async function sendChat(text) {
    if (streaming || commandBusy) return;
    var gen = generation;
    setStreaming(true);
    var user = addMessage('user', text);
    var meta = (state.providerLabel || state.provider || 'keyhush') + ' · ' + (state.model || 'no model');
    var assistant = addMessage('assistant', '', meta);
    assistant.bubble.classList.add('is-streaming');
    assistant.bubble.setAttribute('aria-busy', 'true');
    var aborter = new AbortController();
    streamAbort = aborter;
    var failed = false;
    var finished = false;
    var reply = '';
    var pendingText = '';
    var renderQueued = false;
    var raf = window.requestAnimationFrame || function (fn) {
      return window.setTimeout(fn, 50);
    };

    function queueRender() {
      pendingText = reply;
      if (renderQueued) return;
      renderQueued = true;
      raf(function () {
        renderQueued = false;
        if (gen !== generation || failed) return;
        var stick = isNearBottom();
        renderInto(assistant.bubble, pendingText, true);
        if (stick) scrollToBottom(true);
        else updateJump();
      });
    }

    function fail(message, hint, discarded) {
      if (failed || gen !== generation) return;
      failed = true;
      removeElements([user.wrap, assistant.wrap]);
      restoreComposer(text);
      var info = friendlyError(message, hint);
      addError(info.message, info.hint, discarded);
    }

    try {
      var res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ message: text }),
        signal: aborter.signal,
        cache: 'no-store'
      });
      if (gen !== generation) return;
      if (res.status === 401) {
        handleUnpaired(EXPIRED_MESSAGE);
        return;
      }
      if (!res.ok) {
        var errorData = await safeJson(res);
        if (gen !== generation) return;
        fail(
          (errorData && errorData.error) || 'The request failed.',
          (errorData && errorData.hint) || '',
          false
        );
        return;
      }

      await readEvents(res, function (event) {
        if (gen !== generation || failed) return;
        if (!event || typeof event !== 'object') return;
        if (event.type === 'delta' && typeof event.text === 'string') {
          reply += event.text;
          queueRender();
        } else if (event.type === 'done') {
          finished = true;
        } else if (event.type === 'error') {
          if (event.code === 'stopped') {
            if (!failed) {
              failed = true;
              removeElements([user.wrap, assistant.wrap]);
              restoreComposer(text);
              addNotice(event.message || 'Stopped. Your message was not added to the conversation.');
              announce('Reply stopped.');
            }
          } else {
            fail(event.message || 'The reply failed.', event.hint || '', Boolean(event.discarded));
          }
        }
      });
      if (gen !== generation || failed) return;
      if (!finished) {
        fail('The connection to the PC closed before the reply finished.', '', false);
        return;
      }
      assistant.bubble.classList.remove('is-streaming');
      assistant.bubble.removeAttribute('aria-busy');
      renderInto(assistant.bubble, reply, false);
      if (isNearBottom()) scrollToBottom(true);
      else updateJump();
      announce('Reply finished.');
    } catch (error) {
      if (gen !== generation) return;
      if (error && error.name === 'AbortError') {
        if (!failed) {
          failed = true;
          removeElements([user.wrap, assistant.wrap]);
          restoreComposer(text);
          addNotice('Stopped. Your message was not added to the conversation.');
          announce('Reply stopped.');
        }
        return;
      }
      if (!failed) {
        failed = true;
        removeElements([user.wrap, assistant.wrap]);
        restoreComposer(text);
      }
      showOffline(OFFLINE_MESSAGE);
      return;
    } finally {
      if (gen === generation) {
        streamAbort = null;
        setStreaming(false);
      }
    }
  }

  async function sendCommand(text, options) {
    if (commandBusy || streaming) return;
    var opts = options || {};
    var gen = generation;
    commandBusy = true;
    updateControls();
    updateSendState();
    try {
      var res = await fetch('/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ command: text }),
        cache: 'no-store'
      });
      if (gen !== generation) return;
      if (res.status === 401) {
        handleUnpaired(EXPIRED_MESSAGE);
        return;
      }
      var data = await safeJson(res);
      if (gen !== generation) return;
      if (!res.ok) {
        var info = friendlyError((data && data.error) || 'The command failed.', (data && data.hint) || '');
        addError(info.message, info.hint, false);
        announce('Command failed.');
        return;
      }
      if (data && typeof data === 'object') applyState(data);
      if (data && data.cleared) {
        clearMessages();
        if (opts.newChat) {
          announce('New chat started.');
        } else {
          addNotice(data.text || 'Conversation cleared.', 'ok');
          announce('Conversation cleared.');
        }
        try {
          els.input.focus({ preventScroll: true });
        } catch (error) {
          /* ignore */
        }
        return;
      }
      if (data && data.ok) {
        addSystem(text, data.text || '', false);
        announce('Command finished.');
      } else {
        var failedInfo = friendlyError((data && data.error) || 'The command failed.', (data && data.hint) || '');
        addSystem(text, failedInfo.message + (failedInfo.hint ? '\n' + failedInfo.hint : ''), true);
        announce('Command failed.');
      }
    } catch (error) {
      if (gen !== generation) return;
      showOffline(OFFLINE_MESSAGE);
      return;
    } finally {
      if (gen === generation) {
        commandBusy = false;
        updateControls();
        updateSendState();
      }
    }
  }

  function submit() {
    if (streaming || commandBusy) return;
    var text = els.input.value.trim();
    if (!text) return;
    els.input.value = '';
    autoGrow();
    updateSendState();
    if (text.charAt(0) === '/') sendCommand(text);
    else sendChat(text);
  }

  function newChat() {
    if (streaming || commandBusy) return;
    if (els.messages.querySelector('.msg, .system, .notice') === null) {
      announce('New chat is already empty.');
      try {
        els.input.focus({ preventScroll: true });
      } catch (error) {
        /* ignore */
      }
      return;
    }
    if (!window.confirm('Clear this chat? This removes the messages from this phone and the PC.')) {
      return;
    }
    sendCommand('/clear', { newChat: true });
  }

  async function pairPhone() {
    if (pairBusy) return;
    var code = els.pairCode.value.trim();
    if (!/^\d{6}$/.test(code)) {
      setStatus(els.pairStatus, 'Enter the 6-digit code from the PC terminal.', 'error');
      return;
    }
    pairBusy = true;
    updatePairButton();
    setStatus(els.pairStatus, '', '');
    try {
      var res = await fetch('/api/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ code: code }),
        cache: 'no-store'
      });
      var data = await safeJson(res);
      if (res.ok && data && data.ok) {
        generation += 1;
        rememberPaired(true);
        applyState(data);
        state.paired = true;
        els.pairCode.value = '';
        setStatus(els.pairStatus, '', '');
        setPairMode('normal');
        showChatView();
        renderHistory(Array.isArray(data.history) ? data.history : []);
        return;
      }
      var text = (data && data.error) || 'Could not pair. Check the code on the PC.';
      if (data && data.hint) text += '\n' + data.hint;
      setStatus(els.pairStatus, text, 'error');
      try {
        els.pairCode.focus();
        els.pairCode.select();
      } catch (error) {
        /* ignore */
      }
    } catch (error) {
      showOffline(OFFLINE_MESSAGE);
      return;
    } finally {
      pairBusy = false;
      updatePairButton();
    }
  }

  function updateProviderKeyNote() {
    var id = els.providerSelect.value || state.provider;
    var info = findProviderInfo(id);
    if (!info) {
      els.providerKeyNote.textContent = '';
      return;
    }
    var text;
    if (info.requiresKey) {
      text = info.hasKey
        ? 'Key saved on your PC. It is never sent to this page.'
        : 'No API key saved for ' + info.label + '. Run keyhush init on the PC.';
    } else if (info.keyOptional) {
      text = info.hasKey ? 'Key saved on your PC (optional). It is never sent to this page.' : 'No key saved (optional for this provider).';
    } else {
      text = 'No key needed for ' + info.label + '.';
    }
    els.providerKeyNote.textContent = text;
  }

  function populateModelSelect(current) {
    var select = els.modelSelect;
    var active = selectedProviderIsActive();
    clearNode(select);
    var placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = modelOptions.length ? (active ? 'Pick a model…' : 'Switch provider first…') : 'No models listed';
    select.appendChild(placeholder);
    var seen = {};
    modelOptions.forEach(function (model) {
      var id = String(model.id);
      if (seen[id]) return;
      seen[id] = true;
      var option = document.createElement('option');
      option.value = id;
      var label = id + (model.free ? ' (free)' : '');
      if (model.label && model.label !== id) label += ' — ' + String(model.label);
      option.textContent = label;
      select.appendChild(option);
    });
    if (current && active) {
      if (!seen[current]) {
        var currentOption = document.createElement('option');
        currentOption.value = current;
        currentOption.textContent = current + ' (current)';
        select.appendChild(currentOption);
      }
      select.value = current;
    } else {
      select.value = '';
    }
  }

  async function loadProviders() {
    var gen = generation;
    var wanted = els.providerSelect.value || state.provider || '';
    try {
      var res = await fetch('/api/providers', {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      if (gen !== generation) return false;
      if (res.status === 401) {
        handleUnpaired(EXPIRED_MESSAGE);
        return false;
      }
      var data = await safeJson(res);
      if (gen !== generation) return false;
      if (!res.ok || !data || typeof data !== 'object') {
        setStatus(els.sheetStatus, friendlyText((data && data.error) || 'Could not load providers.', (data && data.hint) || ''), 'error');
        return false;
      }
      if (Array.isArray(data.providers)) {
        providerInfo = data.providers.filter(function (provider) {
          return provider && typeof provider.id === 'string' && typeof provider.label === 'string';
        });
      }
      applyState(data);
      populateProviders();
      var wantedExists = providerInfo.some(function (provider) {
        return provider.id === wanted;
      });
      els.providerSelect.value = wantedExists ? wanted : state.provider || '';
      updateProviderKeyNote();
      if (!selectedProviderIsActive()) els.modelInput.value = '';
      syncModelControls();
      return true;
    } catch (error) {
      if (gen !== generation) return false;
      showOffline(OFFLINE_MESSAGE);
      return false;
    }
  }

  async function loadModelsFor(providerId) {
    var id = providerId || state.provider;
    if (!id) return;
    var gen = generation;
    modelsRequestId += 1;
    var requestId = modelsRequestId;
    els.modelNote.classList.remove('is-error');
    els.modelNote.textContent = 'Loading models…';
    modelsLoading = true;
    syncModelControls();
    try {
      var res = await fetch('/api/models?provider=' + encodeURIComponent(id), {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      if (gen !== generation || requestId !== modelsRequestId) return;
      if (res.status === 401) {
        handleUnpaired(EXPIRED_MESSAGE);
        return;
      }
      var data = await safeJson(res);
      if (gen !== generation || requestId !== modelsRequestId) return;
      if (!res.ok || !data || typeof data !== 'object') {
        modelOptions = [];
        populateModelSelect('');
        els.modelNote.classList.add('is-error');
        els.modelNote.textContent = friendlyText((data && data.error) || 'Could not list models. You can type a model ID below.', (data && data.hint) || '');
        return;
      }
      modelOptions = Array.isArray(data.models)
        ? data.models.filter(function (model) {
            return model && typeof model.id === 'string';
          })
        : [];
      var isActive = id === state.provider;
      var current = isActive && typeof data.current === 'string' ? data.current : '';
      populateModelSelect(current);
      if (isActive && document.activeElement !== els.modelInput) els.modelInput.value = current;
      if (!isActive) els.modelInput.value = '';
      if (modelOptions.length > 0) {
        var note = 'Showing ' + modelOptions.length + ' model' + (modelOptions.length === 1 ? '' : 's') + ' for ' + (data.providerLabel || data.provider || id) + '.';
        if (data.truncated && data.total) note += ' Showing the first ' + modelOptions.length + ' of ' + data.total + '.';
        if (data.note) note += ' ' + data.note;
        if (!isActive) note += ' Tap Switch to use this provider, then pick a model.';
        els.modelNote.textContent = note;
      } else {
        els.modelNote.textContent = (data.note || 'No models were listed. You can type a model ID below.') + (isActive ? '' : ' Tap Switch to use this provider.');
      }
    } catch (error) {
      if (gen !== generation || requestId !== modelsRequestId) return;
      showOffline(OFFLINE_MESSAGE);
      return;
    } finally {
      if (gen === generation && requestId === modelsRequestId) {
        modelsLoading = false;
        syncModelControls();
      }
    }
  }

  async function runSheetCommand(command) {
    if (commandBusy || streaming) return;
    var gen = generation;
    commandBusy = true;
    updateControls();
    updateSendState();
    setStatus(els.sheetStatus, 'Working…', '');
    try {
      var res = await fetch('/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ command: command }),
        cache: 'no-store'
      });
      if (gen !== generation) return;
      if (res.status === 401) {
        handleUnpaired(EXPIRED_MESSAGE);
        return;
      }
      var data = await safeJson(res);
      if (gen !== generation) return;
      if (!res.ok) {
        setStatus(els.sheetStatus, friendlyText((data && data.error) || 'The command failed.', (data && data.hint) || ''), 'error');
        return;
      }
      if (data && typeof data === 'object') applyState(data);
      if (data && data.ok) {
        var okText = data.text || 'Saved.';
        if (command.indexOf('/provider') === 0) {
          els.providerSelect.value = state.provider || '';
          setStatus(els.sheetStatus, okText, 'ok');
          var providersOk = await loadProviders();
          if (gen !== generation) return;
          if (providersOk) await loadModelsFor(state.provider);
          if (gen !== generation) return;
          updateProviderKeyNote();
          syncModelControls();
          setStatus(els.sheetStatus, okText, 'ok');
        } else {
          els.modelInput.value = state.model || '';
          populateModelSelect(state.model);
          updateProviderKeyNote();
          syncModelControls();
          setStatus(els.sheetStatus, okText, 'ok');
        }
      } else {
        setStatus(els.sheetStatus, friendlyText((data && data.error) || 'The command failed.', (data && data.hint) || ''), 'error');
      }
    } catch (error) {
      if (gen !== generation) return;
      showOffline(OFFLINE_MESSAGE);
      return;
    } finally {
      if (gen === generation) {
        commandBusy = false;
        updateControls();
        updateSendState();
      }
    }
  }

  function showDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeDialog(dialog) {
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
  }

  function closeAllDialogs() {
    closeDialog(els.dialog);
    closeDialog(els.helpDialog);
  }

  function openSheet() {
    if (streaming || commandBusy) return;
    modelsLoading = false;
    modelsRequestId += 1;
    setStatus(els.sheetStatus, '', '');
    populateProviders();
    els.providerSelect.value = state.provider || '';
    els.modelInput.value = state.model || '';
    populateModelSelect(state.model);
    els.providerKeyNote.textContent = '';
    els.modelNote.textContent = '';
    syncModelControls();
    showDialog(els.dialog);
    updateProviderKeyNote();
    var selected = els.providerSelect.value || state.provider || '';
    void (async function () {
      var ok = await loadProviders();
      if (!ok) return;
      if (genStillOpen()) {
        if (!els.providerSelect.value) els.providerSelect.value = selected || state.provider || '';
        updateProviderKeyNote();
        await loadModelsFor(els.providerSelect.value || state.provider);
      }
    })();
  }

  function genStillOpen() {
    return els.dialog && (els.dialog.open || els.dialog.hasAttribute('open'));
  }

  function openHelp() {
    if (streaming || commandBusy) return;
    showDialog(els.helpDialog);
  }

  async function unpair() {
    if (commandBusy) return;
    if (!window.confirm('Unpair this phone? This ends this session. The PC will show a new pairing code.')) {
      return;
    }
    var gen = generation;
    commandBusy = true;
    updateControls();
    updateSendState();
    els.unpairBtn.disabled = true;
    try {
      var res = await fetch('/api/unpair', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      if (gen !== generation) return;
      if (res.ok) {
        commandBusy = false;
        els.unpairBtn.disabled = false;
        handleUnpaired(UNPAIRED_MESSAGE);
        return;
      }
      if (res.status === 401) {
        commandBusy = false;
        els.unpairBtn.disabled = false;
        handleUnpaired(EXPIRED_MESSAGE);
        return;
      }
      var data = await safeJson(res);
      if (gen !== generation) return;
      setStatus(els.sheetStatus, (data && data.error) || 'Could not unpair this phone.', 'error');
    } catch (error) {
      if (gen !== generation) return;
      showOffline(OFFLINE_MESSAGE);
      return;
    } finally {
      if (gen === generation) {
        commandBusy = false;
        els.unpairBtn.disabled = false;
        updateControls();
        updateSendState();
      }
    }
  }

  function renderHistory(history) {
    clearMessages();
    if (Array.isArray(history)) {
      history.forEach(function (entry) {
        if (!entry || typeof entry.content !== 'string') return;
        if (entry.role === 'user') {
          addMessage('user', entry.content);
        } else if (entry.role === 'assistant') {
          var label = providerLabelFor(entry.providerId);
          var meta = label ? (entry.model ? label + ' · ' + entry.model : label) : '';
          addMessage('assistant', entry.content, meta);
        }
      });
    }
    refreshEmpty();
    scrollToBottom(false);
    updateJump();
  }

  async function fetchWithTimeout(url, options, timeoutMs) {
    var controller = new AbortController();
    var timer = window.setTimeout(function () {
      controller.abort();
    }, timeoutMs || 10000);
    var opts = Object.assign({}, options || {}, { signal: controller.signal });
    try {
      return await fetch(url, opts);
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function loadSession() {
    try {
      var res = await fetchWithTimeout('/api/session', {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      }, 6000);
      if (!res.ok) throw new Error('Bad response.');
      var data = await safeJson(res);
      if (!data || typeof data !== 'object' || typeof data.paired !== 'boolean') throw new Error('Bad response.');
      hideOffline();
      if (data.paired) {
        generation += 1;
        rememberPaired(true);
        applyState(data);
        state.paired = true;
        setPairMode('normal');
        showChatView();
        renderHistory(Array.isArray(data.history) ? data.history : []);
        return true;
      }
      state.paired = false;
      var wasPaired = false;
      try {
        wasPaired = window.localStorage.getItem('keyhush_paired') === '1';
      } catch (error) {
        wasPaired = false;
      }
      rememberPaired(false);
      clearMessages();
      setPairMode(wasPaired ? 'expired' : 'normal', EXPIRED_MESSAGE);
      showPairView();
      return true;
    } catch (error) {
      showOffline('');
      return false;
    }
  }

  async function retryConnection() {
    els.offlineRetry.disabled = true;
    els.offlineStatus.textContent = 'Trying again…';
    var ok = await loadSession();
    els.offlineRetry.disabled = false;
    if (!ok) {
      els.offlineStatus.textContent = "Still can't reach your computer. Check the PC and Wi-Fi, then try again.";
      try {
        els.offlineRetry.focus();
      } catch (error) {
        /* ignore */
      }
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (error) {
      /* try the fallback below */
    }
    try {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.focus();
      area.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(area);
      return ok;
    } catch (error) {
      return false;
    }
  }

  async function handleCopy(button) {
    var block = button.closest ? button.closest('.code-block') : null;
    var codeEl = block ? block.querySelector('code') : null;
    var text = codeEl ? codeEl.textContent : '';
    if (!text) return;
    var ok = await copyText(text);
    if (ok) {
      button.textContent = 'Copied';
      announce('Code copied.');
      window.setTimeout(function () {
        if (button.isConnected) button.textContent = 'Copy';
      }, 1600);
    } else {
      announce('Could not copy code.');
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    try {
      navigator.serviceWorker.register('/sw.js').catch(function () {
        /* offline shell is optional when the browser blocks it */
      });
    } catch (error) {
      /* ignore */
    }
  }

  function init() {
    try {
      coarsePointer = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    } catch (error) {
      coarsePointer = false;
    }
    if (!coarsePointer) els.input.setAttribute('enterkeyhint', 'send');

    syncViewportHeight();
    window.addEventListener('resize', function () {
      syncViewportHeight();
      if (window.requestAnimationFrame) {
        window.requestAnimationFrame(function () {
          if (!els.chatView.hidden && document.activeElement === els.input && isNearBottom()) scrollToBottom(false);
        });
      }
    });
    window.addEventListener('orientationchange', function () {
      window.setTimeout(syncViewportHeight, 120);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () {
        syncViewportHeight();
        if (window.requestAnimationFrame) {
          window.requestAnimationFrame(function () {
            if (!els.chatView.hidden && document.activeElement === els.input && isNearBottom()) scrollToBottom(false);
          });
        }
      });
      window.visualViewport.addEventListener('scroll', syncViewportHeight);
    }

    els.pairCode.addEventListener('input', function () {
      var digits = els.pairCode.value.replace(/\D/g, '').slice(0, 6);
      if (digits !== els.pairCode.value) els.pairCode.value = digits;
      if (els.pairStatus.classList.contains('is-error')) setStatus(els.pairStatus, '', '');
      updatePairButton();
    });
    els.pairCode.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        if (!els.pairBtn.disabled) pairPhone();
      }
    });
    els.pairBtn.addEventListener('click', pairPhone);

    els.sendBtn.addEventListener('click', function () {
      if (streaming) abortStream();
      else submit();
    });
    els.input.addEventListener('input', function () {
      autoGrow();
      updateSendState();
    });
    els.input.addEventListener('keydown', function (event) {
      var action = 'none';
      if (window.KeyhushKeys && typeof window.KeyhushKeys.actionForEnter === 'function') {
        action = window.KeyhushKeys.actionForEnter(coarsePointer, event);
      } else if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
        if (coarsePointer) action = (event.metaKey || event.ctrlKey) ? 'send' : 'newline';
        else action = event.shiftKey ? 'newline' : 'send';
      }
      if (action === 'send') {
        event.preventDefault();
        if (!streaming) submit();
      }
    });
    els.input.addEventListener('focus', function () {
      window.setTimeout(function () {
        syncViewportHeight();
        if (!els.chatView.hidden) scrollToBottom(false);
      }, 320);
    });

    els.newChatBtn.addEventListener('click', newChat);
    els.helpBtn.addEventListener('click', openHelp);
    els.settingsBtn.addEventListener('click', openSheet);
    els.stateBar.addEventListener('click', openSheet);
    els.sheetClose.addEventListener('click', function () {
      closeDialog(els.dialog);
    });
    els.helpClose.addEventListener('click', function () {
      closeDialog(els.helpDialog);
    });
    els.dialog.addEventListener('click', function (event) {
      if (event.target === els.dialog) closeDialog(els.dialog);
    });
    els.helpDialog.addEventListener('click', function (event) {
      if (event.target === els.helpDialog) closeDialog(els.helpDialog);
    });

    els.providerSelect.addEventListener('change', function () {
      var id = els.providerSelect.value;
      updateProviderKeyNote();
      modelOptions = [];
      els.modelInput.value = id === state.provider ? (state.model || '') : '';
      populateModelSelect(id === state.provider ? (state.model || '') : '');
      syncModelControls();
      void loadModelsFor(id);
    });
    els.providerApply.addEventListener('click', function () {
      var id = els.providerSelect.value;
      if (!id || id === state.provider) return;
      runSheetCommand('/provider ' + id);
    });
    els.modelSelect.addEventListener('change', function () {
      var value = els.modelSelect.value;
      if (!value) return;
      if (!selectedProviderIsActive()) {
        setStatus(els.sheetStatus, 'Tap Switch first to use this provider, then pick a model.', 'error');
        return;
      }
      els.modelInput.value = value;
      runSheetCommand('/model ' + value);
    });
    els.modelApply.addEventListener('click', function () {
      if (!selectedProviderIsActive()) {
        setStatus(els.sheetStatus, 'Tap Switch first to use this provider, then set a model.', 'error');
        return;
      }
      var model = els.modelInput.value.trim();
      if (!model) {
        setStatus(els.sheetStatus, 'Type a model ID first.', 'error');
        return;
      }
      runSheetCommand('/model ' + model);
    });
    els.modelInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        els.modelApply.click();
      }
    });
    els.unpairBtn.addEventListener('click', unpair);

    els.offlineRetry.addEventListener('click', retryConnection);

    els.messages.addEventListener('scroll', updateJump);
    els.jumpBtn.addEventListener('click', function () {
      scrollToBottom(true);
    });
    els.messages.addEventListener('click', function (event) {
      var target = event.target;
      var copyBtn = target && target.closest ? target.closest('.copy-btn') : null;
      if (copyBtn) {
        event.preventDefault();
        void handleCopy(copyBtn);
      }
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-suggest]'), function (button) {
      button.addEventListener('click', function () {
        var text = button.getAttribute('data-suggest') || '';
        if (!text) return;
        els.input.value = text;
        autoGrow();
        updateSendState();
        submit();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-command]'), function (button) {
      button.addEventListener('click', function () {
        var command = button.getAttribute('data-command') || '';
        if (!command) return;
        closeDialog(els.helpDialog);
        els.input.value = command;
        autoGrow();
        updateSendState();
        try {
          els.input.focus({ preventScroll: true });
        } catch (error) {
          /* ignore */
        }
      });
    });

    window.addEventListener('offline', function () {
      if (!els.chatView.hidden || !els.pairView.hidden) {
        showOffline('Your phone went offline. Check Wi-Fi, then try again.');
      }
    });
    window.addEventListener('online', function () {
      if (!els.offlineView.hidden) {
        els.offlineStatus.textContent = 'Back online. Tap Try again.';
      }
    });

    if (document.readyState === 'complete') registerServiceWorker();
    else window.addEventListener('load', registerServiceWorker);

    refreshEmpty();
    updatePairButton();
    updateSendState();
    updateControls();
    autoGrow();
    loadSession();
  }

  init();
})();
