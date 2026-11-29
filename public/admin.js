'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const views = { disabled: $('view-disabled'), login: $('view-login'), settings: $('view-settings') };
  const form = $('settings-form');
  const state = { settings: null, locked: {}, libraries: null, dirty: false };

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else if (key === 'checked' || key === 'disabled') el[key] = Boolean(value);
      else el.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }

  function show(name) {
    for (const [key, el] of Object.entries(views)) el.hidden = key !== name;
  }

  function message(el, text, kind) {
    el.textContent = text || '';
    el.hidden = !text;
    el.classList.toggle('is-ok', kind === 'ok');
    el.classList.toggle('is-error', kind === 'error');
  }

  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`/api/admin${path}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    let data = {};
    try { data = await res.json(); } catch { /* empty body */ }
    if (res.status === 401 && path !== '/login') {
      show('login');
      throw new Error(data.error || 'Please sign in again.');
    }
    if (!res.ok && data.ok === undefined) throw new Error(data.error || `Request failed (${res.status}).`);
    return data;
  }

  function formatTime(ms) {
    if (!ms) return '—';
    return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  const LIB_TYPES = { movie: 'Movies', show: 'TV', artist: 'Music', photo: 'Photos' };

  // ---- Settings form ----------------------------------------------------------------------

  function fillForm(view) {
    const { settings, locked } = view;
    state.settings = settings;
    state.locked = locked;

    const url = $('plexUrl');
    url.value = settings.plexUrl || '';
    url.disabled = Boolean(locked.plexUrl);
    $('plexUrl-hint').textContent = locked.plexUrl
      ? 'Set by PLEX_URL in your .env file. Change it there and restart to edit.'
      : "The address this server uses to reach Plex, usually your Plex server's local IP with port 32400.";

    const token = $('plexToken');
    token.value = '';
    token.disabled = Boolean(locked.plexToken);
    token.placeholder = locked.plexToken ? `Set in .env (${settings.plexTokenHint})`
      : settings.hasPlexToken ? `Saved (${settings.plexTokenHint}). Leave blank to keep it.` : 'Paste your Plex token';
    if (locked.plexToken) {
      $('plexToken-hint').textContent = 'Set by PLEX_TOKEN in your .env file. Change it there and restart to edit.';
    }

    $('windowValue').value = settings.windowValue;
    $('windowUnit').value = settings.windowUnit;
    $('maxItemsPerLibrary').value = settings.maxItemsPerLibrary;
    $('siteTitle').value = settings.siteTitle;
    $('welcomeMessage').value = settings.welcomeMessage;
    $('showPlexLinks').checked = settings.showPlexLinks;
    $('cacheMinutes').value = settings.cacheMinutes;
    $('allLibraries').checked = settings.libraryIds === null;

    renderStatus(view.status);
    renderLibraries();
    setDirty(false);
  }

  function renderStatus(status) {
    const rows = [];
    rows.push(['Plex', status.server ? `${status.server.name}${status.server.version ? ` (v${status.server.version})` : ''}` : status.configured ? 'Not checked yet' : 'Not connected']);
    rows.push(['Last updated', formatTime(status.lastBuiltAt)]);
    rows.push(['Titles shown', status.itemCount ?? '—']);
    if (status.lastError) rows.push(['Last problem', `${status.lastError.message} (${formatTime(status.lastError.at)})`]);
    $('status-list').replaceChildren(...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, String(v))]));
  }

  function selectedLibraryIds() {
    return [...$('library-list').querySelectorAll('input[type=checkbox]:checked:not(:disabled)')].map((el) => el.value);
  }

  function renderLibraries() {
    const list = $('library-list');
    const all = $('allLibraries').checked;
    const libs = state.libraries;
    if (!libs) {
      list.hidden = true;
      return;
    }
    const explicit = state.settings.libraryIds;
    const previouslyChecked = list.childElementCount ? new Set(selectedLibraryIds()) : null;
    list.replaceChildren(...libs.map((lib) => {
      const checked = !lib.supported ? false
        : all ? true
          : previouslyChecked ? previouslyChecked.has(lib.id)
            : explicit ? explicit.includes(lib.id) : true;
      const note = lib.supported ? LIB_TYPES[lib.type] || lib.type : 'Photo libraries are never shown';
      return h('label', { class: `check${lib.supported ? '' : ' is-disabled'}` },
        h('input', { type: 'checkbox', value: lib.id, checked, disabled: !lib.supported || all, onchange: () => setDirty(true) }),
        h('span', { class: 'check-label' }, lib.title, h('small', null, note)));
    }));
    list.hidden = false;
  }

  async function loadLibraries() {
    const msg = $('library-message');
    try {
      const data = await api('/libraries');
      if (data.ok) {
        state.libraries = data.libraries;
        msg.textContent = data.libraries.length ? '' : 'Your Plex server has no libraries yet.';
      } else {
        state.libraries = null;
        msg.textContent = data.error === 'Connect to Plex first.' ? 'Connect to Plex above to choose libraries.' : `Couldn't load libraries: ${data.error}`;
      }
    } catch (err) {
      state.libraries = null;
      msg.textContent = `Couldn't load libraries: ${err.message}`;
    }
    const list = $('library-list');
    list.replaceChildren();
    renderLibraries();
  }

  function collect() {
    const body = {
      windowValue: Number($('windowValue').value),
      windowUnit: $('windowUnit').value,
      maxItemsPerLibrary: Number($('maxItemsPerLibrary').value),
      siteTitle: $('siteTitle').value,
      welcomeMessage: $('welcomeMessage').value,
      showPlexLinks: $('showPlexLinks').checked,
      cacheMinutes: Number($('cacheMinutes').value),
    };
    if (!state.locked.plexUrl) body.plexUrl = $('plexUrl').value;
    if (!state.locked.plexToken && $('plexToken').value.trim()) body.plexToken = $('plexToken').value.trim();
    if ($('allLibraries').checked) body.libraryIds = null;
    else if (state.libraries) body.libraryIds = selectedLibraryIds();
    return body;
  }

  function setDirty(dirty) {
    state.dirty = dirty;
    $('save-status').textContent = dirty ? 'You have unsaved changes.' : '';
  }

  // ---- Event wiring -----------------------------------------------------------------------

  form.addEventListener('input', () => setDirty(true));
  $('allLibraries').addEventListener('change', () => {
    if (!$('allLibraries').checked && state.libraries) {
      // Start the custom selection from what is currently shown.
      for (const el of $('library-list').querySelectorAll('input')) el.disabled = el.closest('.is-disabled') !== null;
    } else {
      renderLibraries();
    }
    setDirty(true);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const saveMsg = $('save-message');
    message(saveMsg, '');
    const body = collect();
    if (body.libraryIds && body.libraryIds.length === 0) {
      message(saveMsg, 'Pick at least one library, or tick “Show every movie, TV and music library”.', 'error');
      return;
    }
    const connectionChanged = (body.plexUrl !== undefined && body.plexUrl !== state.settings.plexUrl) || body.plexToken !== undefined;
    $('save-status').textContent = 'Saving…';
    try {
      const view = await api('/settings', { method: 'PUT', body });
      fillForm(view);
      $('save-status').textContent = 'Saved. Visitors will see the changes when they reload.';
      if (connectionChanged || !state.libraries) await loadLibraries();
    } catch (err) {
      $('save-status').textContent = '';
      message(saveMsg, err.message, 'error');
    }
  });

  $('test-connection').addEventListener('click', async () => {
    const out = $('test-message');
    const button = $('test-connection');
    button.disabled = true;
    message(out, 'Connecting…');
    try {
      const body = {};
      if (!state.locked.plexUrl) body.plexUrl = $('plexUrl').value;
      if (!state.locked.plexToken && $('plexToken').value.trim()) body.plexToken = $('plexToken').value.trim();
      const data = await api('/test', { method: 'POST', body });
      if (data.ok) {
        const count = data.libraries.length;
        message(out, `Connected to “${data.server.name}”${data.server.version ? ` (v${data.server.version})` : ''} with ${count} ${count === 1 ? 'library' : 'libraries'}.${state.dirty ? ' Remember to save.' : ''}`, 'ok');
        state.libraries = data.libraries;
        $('library-message').textContent = '';
        renderLibraries();
      } else {
        message(out, data.error, 'error');
      }
    } catch (err) {
      message(out, err.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  $('refresh-now').addEventListener('click', async () => {
    const out = $('refresh-message');
    const button = $('refresh-now');
    button.disabled = true;
    message(out, 'Checking Plex…');
    try {
      const data = await api('/refresh', { method: 'POST', body: {} });
      if (data.ok) {
        const problems = data.errors?.length ? ` ${data.errors.length} library(s) had problems: ${data.errors.map((e) => `${e.library}: ${e.message}`).join('; ')}` : '';
        message(out, `Updated. ${data.itemCount} ${data.itemCount === 1 ? 'title is' : 'titles are'} on the dashboard.${problems}`, problems ? 'error' : 'ok');
      } else {
        message(out, data.error, 'error');
      }
      const view = await api('/settings');
      renderStatus(view.status);
    } catch (err) {
      message(out, err.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  $('logout').addEventListener('click', async () => {
    await api('/logout', { method: 'POST', body: {} }).catch(() => {});
    state.dirty = false;
    show('login');
    $('login-password').value = '';
  });

  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const out = $('login-message');
    message(out, '');
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ username: $('login-username').value, password: $('login-password').value }),
        credentials: 'same-origin',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        message(out, data.error || 'Sign in failed.', 'error');
        return;
      }
      $('login-password').value = '';
      await openSettings();
    } catch {
      message(out, 'Could not reach the server.', 'error');
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (state.dirty && !views.settings.hidden) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

  // ---- Start ------------------------------------------------------------------------------

  async function openSettings() {
    const view = await api('/settings');
    show('settings');
    fillForm(view);
    if (view.status.configured) await loadLibraries();
    else $('library-message').textContent = 'Connect to Plex above to choose libraries.';
  }

  async function start() {
    let session;
    try {
      session = await fetch('/api/admin/session', { credentials: 'same-origin' }).then((r) => r.json());
    } catch {
      show('login');
      message($('login-message'), 'Could not reach the server.', 'error');
      return;
    }
    if (!session.enabled) {
      $('disabled-reason').textContent = session.problem;
      show('disabled');
      return;
    }
    if (!session.authenticated) {
      show('login');
      $('login-username').focus();
      return;
    }
    await openSettings();
  }

  start();
})();
