(function () {
  'use strict';

  function byId(id) {
    return document.getElementById(id);
  }

  var els = {
    pairView: byId('pair-view'),
    chatView: byId('chat-view'),
    pairCode: byId('pair-code'),
    pairBtn: byId('pair-btn'),
    pairStatus: byId('pair-status'),
    providerLabel: byId('provider-label'),
    modelLabel: byId('model-label'),
    stateBar: byId('state-bar'),
    clearBtn: byId('clear-btn'),
    settingsBtn: byId('settings-btn'),
    messages: byId('messages'),
    emptyState: byId('empty-state'),
    input: byId('input'),
    sendBtn: byId('send-btn'),
    sendIcon: byId('send-icon'),
    stopIcon: byId('stop-icon'),
    chatStatus: byId('chat-status'),
    dialog: byId('settings-dialog'),
    sheetClose: byId('sheet-close'),
    providerSelect: byId('provider-select'),
    providerApply: byId('provider-apply'),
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

  var generation = 0;
  var streaming = false;
  var streamAbort = null;
  var commandBusy = false;
  var pairBusy = false;

  function setStatus(el, text, kind) {
    el.textContent = text || '';
    el.classList.toggle('is-error', kind === 'error');
    el.classList.toggle('is-ok', kind === 'ok');
  }

  function announce(text) {
    if (els.chatStatus) els.chatStatus.textContent = text || '';
  }

  function scrollToBottom() {
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function isNearBottom() {
    return els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 90;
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
    bubble.textContent = content || '';
    wrap.appendChild(bubble);
    els.messages.appendChild(wrap);
    refreshEmpty();
    scrollToBottom();
    return { wrap: wrap, bubble: bubble };
  }

  function removeElements(nodes) {
    nodes.forEach(function (node) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });
    refreshEmpty();
  }

  function addNotice(text, kind) {
    var notice = document.createElement('div');
    notice.className = 'notice' + (kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : '');
    notice.textContent = text;
    els.messages.appendChild(notice);
    refreshEmpty();
    scrollToBottom();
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
    scrollToBottom();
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
    scrollToBottom();
  }

  function autoGrow() {
    els.input.style.height = 'auto';
    var next = Math.min(els.input.scrollHeight, 120);
    els.input.style.height = Math.max(next, 46) + 'px';
  }

  function providerLabelFor(id) {
    if (!id) return '';
    for (var i = 0; i < state.providers.length; i++) {
      if (state.providers[i].id === id) return state.providers[i].label;
    }
    return id;
  }

  function populateProviders() {
    var select = els.providerSelect;
    var signature = state.providers
      .map(function (provider) {
        return provider.id + ':' + provider.label;
      })
      .join('|');
    if (select.getAttribute('data-signature') !== signature) {
      select.textContent = '';
      state.providers.forEach(function (provider) {
        var option = document.createElement('option');
        option.value = provider.id;
        option.textContent = provider.label;
        select.appendChild(option);
      });
      select.setAttribute('data-signature', signature);
    }
    var exists = state.providers.some(function (provider) {
      return provider.id === state.provider;
    });
    if (state.provider && exists) select.value = state.provider;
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

  function setStreaming(on) {
    streaming = on;
    els.sendBtn.classList.toggle('is-stop', on);
    els.sendBtn.setAttribute('aria-label', on ? 'Stop reply' : 'Send message');
    els.sendBtn.setAttribute('title', on ? 'Stop reply' : 'Send message');
    els.sendIcon.hidden = on;
    els.stopIcon.hidden = !on;
    els.clearBtn.disabled = on;
    els.settingsBtn.disabled = on;
    els.stateBar.disabled = on;
    updateSendState();
  }

  function updatePairButton() {
    var code = els.pairCode.value.trim();
    els.pairBtn.disabled = pairBusy || !/^\d{6}$/.test(code);
  }

  function showPairView() {
    generation += 1;
    els.chatView.hidden = true;
    els.pairView.hidden = false;
    updatePairButton();
  }

  function showChatView() {
    els.pairView.hidden = true;
    els.chatView.hidden = false;
    refreshEmpty();
    scrollToBottom();
  }

  function handleUnpaired(message) {
    generation += 1;
    if (streamAbort) {
      try {
        streamAbort.abort();
      } catch (error) {
        /* ignore */
      }
    }
    streamAbort = null;
    commandBusy = false;
    if (els.dialog.open) els.dialog.close();
    state.paired = false;
    clearMessages();
    setStreaming(false);
    els.chatView.hidden = true;
    els.pairView.hidden = false;
    els.pairCode.value = '';
    updatePairButton();
    setStatus(els.pairStatus, message || '', 'error');
    announce('');
    document.title = 'keyhush — phone';
    try {
      els.pairCode.focus();
      window.scrollTo(0, 0);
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

  async function sendChat(text) {
    if (streaming || commandBusy) return;
    var gen = generation;
    setStreaming(true);
    var user = addMessage('user', text);
    var meta = (state.providerLabel || state.provider || 'keyhush') + ' · ' + (state.model || 'no model');
    var assistant = addMessage('assistant', '', meta);
    assistant.bubble.classList.add('is-streaming');
    streamAbort = new AbortController();
    var failed = false;
    var finished = false;

    function fail(message, hint, discarded) {
      if (failed || gen !== generation) return;
      failed = true;
      removeElements([user.wrap, assistant.wrap]);
      restoreComposer(text);
      addError(message, hint, discarded);
    }

    try {
      var res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ message: text }),
        signal: streamAbort.signal,
        cache: 'no-store'
      });
      if (gen !== generation) return;
      if (res.status === 401) {
        handleUnpaired('This session ended. Restart keyhush serve on the PC and enter the new code.');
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

      var reply = '';
      await readEvents(res, function (event) {
        if (gen !== generation || failed) return;
        if (!event || typeof event !== 'object') return;
        if (event.type === 'delta' && typeof event.text === 'string') {
          var stick = isNearBottom();
          reply += event.text;
          assistant.bubble.textContent = reply;
          if (stick) scrollToBottom();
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
      assistant.bubble.textContent = reply;
      scrollToBottom();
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
      fail('Could not reach the PC. Check that keyhush serve is still running.', '', false);
    } finally {
      if (gen === generation) {
        streamAbort = null;
        setStreaming(false);
      }
    }
  }

  async function sendCommand(text) {
    if (commandBusy || streaming) return;
    var gen = generation;
    commandBusy = true;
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
        handleUnpaired('This session ended. Restart keyhush serve on the PC and enter the new code.');
        return;
      }
      var data = await safeJson(res);
      if (gen !== generation) return;
      if (!res.ok) {
        addError((data && data.error) || 'The command failed.', (data && data.hint) || '', false);
        return;
      }
      if (data && typeof data === 'object') applyState(data);
      if (data && data.cleared) {
        clearMessages();
        addNotice(data.text || 'Conversation cleared.', 'ok');
        announce('Conversation cleared.');
        return;
      }
      if (data && data.ok) {
        addSystem(text, data.text || '', false);
        announce('Command finished.');
      } else {
        var message = (data && data.error) || 'The command failed.';
        if (data && data.hint) message += '\n' + data.hint;
        addSystem(text, message, true);
        announce('Command failed.');
      }
    } catch (error) {
      if (gen !== generation) return;
      addError('Could not reach the PC. Check that keyhush serve is still running.', '', false);
    } finally {
      if (gen === generation) {
        commandBusy = false;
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
        applyState(data);
        els.pairCode.value = '';
        setStatus(els.pairStatus, '', '');
        showChatView();
        renderHistory(Array.isArray(data.history) ? data.history : []);
        return;
      }
      setStatus(
        els.pairStatus,
        (data && data.error) || 'Could not pair. Check the code on the PC.',
        'error'
      );
      els.pairCode.focus();
      try {
        els.pairCode.select();
      } catch (error) {
        /* ignore */
      }
    } catch (error) {
      setStatus(els.pairStatus, 'Could not reach the PC. Check that keyhush serve is still running.', 'error');
    } finally {
      pairBusy = false;
      updatePairButton();
    }
  }

  async function runSheetCommand(command) {
    if (commandBusy) return;
    commandBusy = true;
    updateSendState();
    setStatus(els.sheetStatus, 'Working…', '');
    try {
      var res = await fetch('/api/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ command: command }),
        cache: 'no-store'
      });
      if (res.status === 401) {
        handleUnpaired('This session ended. Restart keyhush serve on the PC and enter the new code.');
        return;
      }
      var data = await safeJson(res);
      if (!res.ok) {
        setStatus(els.sheetStatus, (data && data.error) || 'The command failed.', 'error');
        return;
      }
      if (data && typeof data === 'object') applyState(data);
      if (data && data.ok) {
        setStatus(els.sheetStatus, data.text || 'Saved.', 'ok');
        els.providerSelect.value = state.provider || '';
        els.modelInput.value = state.model || '';
      } else {
        var message = (data && data.error) || 'The command failed.';
        if (data && data.hint) message += '\n' + data.hint;
        setStatus(els.sheetStatus, message, 'error');
      }
    } catch (error) {
      setStatus(els.sheetStatus, 'Could not reach the PC. Check that keyhush serve is still running.', 'error');
    } finally {
      commandBusy = false;
      updateSendState();
    }
  }

  function openSheet() {
    if (streaming) return;
    setStatus(els.sheetStatus, '', '');
    populateProviders();
    els.providerSelect.value = state.provider || '';
    els.modelInput.value = state.model || '';
    if (typeof els.dialog.showModal === 'function') {
      if (!els.dialog.open) els.dialog.showModal();
    } else {
      els.dialog.setAttribute('open', '');
    }
  }

  function closeSheet() {
    if (typeof els.dialog.close === 'function' && els.dialog.open) els.dialog.close();
    else els.dialog.removeAttribute('open');
  }

  async function unpair() {
    if (commandBusy) return;
    commandBusy = true;
    els.unpairBtn.disabled = true;
    try {
      var res = await fetch('/api/unpair', {
        method: 'POST',
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      if (res.ok) {
        commandBusy = false;
        els.unpairBtn.disabled = false;
        handleUnpaired('This phone is unpaired. Restart keyhush serve on the PC to get a new code.');
        return;
      }
      if (res.status === 401) {
        commandBusy = false;
        els.unpairBtn.disabled = false;
        handleUnpaired('This session already ended. Restart keyhush serve on the PC to get a new code.');
        return;
      }
      var data = await safeJson(res);
      setStatus(els.sheetStatus, (data && data.error) || 'Could not unpair this phone.', 'error');
    } catch (error) {
      setStatus(els.sheetStatus, 'Could not reach the PC. Check that keyhush serve is still running.', 'error');
    } finally {
      commandBusy = false;
      els.unpairBtn.disabled = false;
      updateSendState();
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
    scrollToBottom();
  }

  async function loadSession() {
    try {
      var res = await fetch('/api/session', {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      if (!res.ok) throw new Error('Bad response.');
      var data = await safeJson(res);
      if (data && data.paired) {
        applyState(data);
        showChatView();
        renderHistory(Array.isArray(data.history) ? data.history : []);
      } else {
        showPairView();
      }
    } catch (error) {
      showPairView();
      setStatus(
        els.pairStatus,
        'Could not reach keyhush on your PC. Check that `keyhush serve` is still running.',
        'error'
      );
    }
  }

  function init() {
    els.pairCode.addEventListener('input', function () {
      var digits = els.pairCode.value.replace(/\D/g, '').slice(0, 6);
      if (digits !== els.pairCode.value) els.pairCode.value = digits;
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
      if (streaming) {
        if (streamAbort) {
          try {
            streamAbort.abort();
          } catch (error) {
            /* ignore */
          }
        }
      } else {
        submit();
      }
    });
    els.input.addEventListener('input', function () {
      autoGrow();
      updateSendState();
    });
    els.input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!streaming) submit();
      }
    });

    els.clearBtn.addEventListener('click', function () {
      if (!streaming) sendCommand('/clear');
    });
    els.settingsBtn.addEventListener('click', openSheet);
    els.stateBar.addEventListener('click', openSheet);
    els.sheetClose.addEventListener('click', closeSheet);
    els.dialog.addEventListener('click', function (event) {
      if (event.target === els.dialog) closeSheet();
    });

    els.providerApply.addEventListener('click', function () {
      var id = els.providerSelect.value;
      if (id) runSheetCommand('/provider ' + id);
    });
    els.modelApply.addEventListener('click', function () {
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

    refreshEmpty();
    updatePairButton();
    updateSendState();
    autoGrow();
    loadSession();
  }

  init();
})();
