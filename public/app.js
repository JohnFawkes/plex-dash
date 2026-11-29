'use strict';

(() => {
  const REFRESH_MS = 10 * 60 * 1000;
  const state = { data: null, library: 'all', query: '', loadedAt: 0, loading: false };

  const $ = (id) => document.getElementById(id);
  const els = {
    title: $('site-title'),
    subtitle: $('site-subtitle'),
    welcome: $('welcome'),
    toolbar: $('toolbar'),
    chips: $('chips'),
    search: $('search'),
    content: $('content'),
    footer: $('footer'),
    dialog: $('details'),
  };

  /** Builds DOM nodes. Text is always inserted as text, never as HTML. */
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }

  function icon(pathData, size = 20) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('d', pathData);
    svg.append(path);
    return svg;
  }

  // ---- Formatting -------------------------------------------------------------------------

  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  function runtime(ms) {
    if (!ms) return null;
    const mins = Math.round(ms / 60000);
    const hrs = Math.floor(mins / 60);
    if (!hrs) return `${mins}m`;
    return mins % 60 ? `${hrs}h ${mins % 60}m` : `${hrs}h`;
  }

  function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function daysAgo(sec) {
    return Math.round((startOfDay(Date.now()) - startOfDay(sec * 1000)) / 86400000);
  }

  function relativeTime(ms) {
    const diff = Math.max(0, (Date.now() - ms) / 1000);
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
    if (diff < 86400) return plural(Math.floor(diff / 3600), 'hour') + ' ago';
    const days = daysAgo(ms / 1000);
    return days <= 1 ? 'yesterday' : `${days} days ago`;
  }

  function addedLabel(sec) {
    const days = daysAgo(sec);
    const time = new Date(sec * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (days <= 0) return `today at ${time}`;
    if (days === 1) return `yesterday at ${time}`;
    return new Date(sec * 1000).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  }

  function shortDate(sec) {
    const days = daysAgo(sec);
    if (days <= 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return new Date(sec * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function windowPhrase(site) {
    const n = site.windowValue;
    const unit = n === 1 ? site.windowUnit.replace(/s$/, '') : site.windowUnit;
    return n === 1 ? `the last ${unit}` : `the last ${n} ${unit}`;
  }

  const BUCKETS = [
    { maxDays: 0, label: 'Today' },
    { maxDays: 1, label: 'Yesterday' },
    { maxDays: 6, label: 'This past week' },
    { maxDays: 13, label: 'Last week' },
    { maxDays: 31, label: 'A few weeks ago' },
    { maxDays: Infinity, label: 'More than a month ago' },
  ];
  const bucketFor = (sec) => BUCKETS.find((b) => daysAgo(sec) <= b.maxDays);

  const seasonName = (s) => (s.season == null ? 'Episodes' : s.season === 0 ? 'Specials' : `Season ${s.season}`);
  const seasonShort = (s) => (s.season == null ? '' : s.season === 0 ? 'Specials' : `S${s.season}`);

  function episodeSummary(item) {
    const seasons = item.seasons || [];
    if (seasons.length === 1) {
      const s = seasons[0];
      const nums = s.episodes.map((e) => e.episode).filter((n) => n != null);
      const prefix = seasonShort(s);
      if (nums.length === s.episodes.length && nums.length > 0) {
        const contiguous = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
        if (nums.length === 1) return `${prefix} E${nums[0]}`.trim();
        if (contiguous) return `${prefix} E${nums[0]}–${nums[nums.length - 1]}`.trim();
      }
      return [prefix, plural(s.episodes.length, 'episode')].filter(Boolean).join(' · ');
    }
    return `${plural(seasons.length, 'season')} · ${plural(item.newEpisodeCount, 'episode')}`;
  }

  function cardMeta(item) {
    if (item.kind === 'show') return episodeSummary(item);
    if (item.kind === 'album') return item.artist || 'Album';
    return [item.year, runtime(item.duration)].filter(Boolean).join(' · ');
  }

  function badgeFor(item) {
    if (item.kind !== 'show') return null;
    if (item.isNewShow) return { text: 'New series', short: 'New series' };
    const n = item.newEpisodeCount;
    return n === 1 ? { text: 'New episode', short: 'New' } : { text: `${n} new episodes`, short: `${n} new` };
  }

  function libraryTitle(id) {
    return state.data?.libraries.find((l) => l.id === id)?.title || '';
  }

  function plexLink(item) {
    const machineId = state.data?.plex?.machineId;
    if (!machineId) return null;
    const key = encodeURIComponent(`/library/metadata/${item.id}`);
    return `https://app.plex.tv/desktop/#!/server/${encodeURIComponent(machineId)}/details?key=${key}`;
  }

  // ---- Images -----------------------------------------------------------------------------

  function posterImage(item, { widths = [240, 360, 480], sizes = '(max-width: 560px) 34vw, 190px', eager = false } = {}) {
    const wrap = h('div', { class: `poster${item.kind === 'album' ? ' is-square' : ''}` });
    const fallback = h('div', { class: 'poster-fallback', 'aria-hidden': 'true' }, item.title);
    if (item.thumb) {
      const img = h('img', {
        src: `${item.thumb}?w=${widths[1] || widths[0]}`,
        srcset: widths.map((w) => `${item.thumb}?w=${w} ${w}w`).join(', '),
        sizes,
        alt: '',
        loading: eager ? 'eager' : 'lazy',
        decoding: 'async',
      });
      img.addEventListener('error', () => img.replaceWith(fallback), { once: true });
      wrap.append(img);
    } else {
      wrap.append(fallback);
    }
    return wrap;
  }

  // ---- Rendering --------------------------------------------------------------------------

  function renderHeader() {
    const { site } = state.data;
    document.title = site.title;
    els.title.textContent = site.title;
    const count = state.data.items.length;
    els.subtitle.textContent = state.data.status === 'ok'
      ? `${plural(count, 'title')} added in ${windowPhrase(site)}`
      : `What's new from ${windowPhrase(site)}`;
    els.welcome.textContent = site.welcomeMessage || '';
    els.welcome.hidden = !site.welcomeMessage;
  }

  function renderChips() {
    const libs = state.data.libraries.filter((l) => l.count > 0);
    if (state.library !== 'all' && !libs.some((l) => l.id === state.library)) state.library = 'all';
    els.chips.replaceChildren();
    els.chips.hidden = libs.length < 2;
    const chip = (id, label, count) => h('button', {
      class: 'chip',
      type: 'button',
      'aria-pressed': String(state.library === id),
      onclick: () => {
        state.library = id;
        syncUrl();
        renderChips();
        renderItems();
      },
    }, label, ' ', h('span', { class: 'chip-count' }, count));
    els.chips.append(chip('all', 'All', state.data.items.length), ...libs.map((l) => chip(l.id, l.title, l.count)));
  }

  function matches(item, query) {
    if (!query) return true;
    const haystack = [item.title, item.artist, ...(item.genres || [])]
      .concat((item.seasons || []).flatMap((s) => s.episodes.map((e) => e.title)))
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    return query.toLowerCase().split(/\s+/).every((word) => haystack.includes(word));
  }

  function card(item) {
    const badge = badgeFor(item);
    const poster = posterImage(item);
    if (badge) {
      poster.append(h('span', { class: 'badge', 'aria-hidden': 'true' },
        h('span', { class: 'badge-long' }, badge.text), h('span', { class: 'badge-short' }, badge.short)));
    }
    const meta = cardMeta(item);
    const label = [item.title, item.kind === 'show' ? 'TV show' : item.kind === 'album' ? 'Album' : 'Movie', badge?.text, meta]
      .filter(Boolean).join(', ');
    return h('button', { class: 'card', type: 'button', 'aria-label': label, onclick: () => openDetails(item) },
      poster,
      h('div', { class: 'card-title' }, item.title),
      h('div', { class: 'card-meta' }, meta || ' '),
    );
  }

  function renderItems() {
    const data = state.data;
    const items = data.items.filter((i) => (state.library === 'all' || i.libraryId === state.library) && matches(i, state.query));
    const nodes = [];

    if (data.stale) nodes.push(h('p', { class: 'notice' }, "The media server isn't responding right now, so you're seeing the last list we have."));
    else if (data.partial) nodes.push(h('p', { class: 'notice' }, "Some libraries couldn't be loaded just now, so a few new titles may be missing."));

    if (!data.items.length) {
      nodes.push(stateBlock('🍿', 'Nothing new yet', `Nothing has been added in ${windowPhrase(data.site)}. Check back soon!`));
    } else if (!items.length) {
      nodes.push(stateBlock('🔍', 'No matches', state.query ? `Nothing new matches “${state.query}”.` : 'Nothing new in this library.'));
    } else {
      const groups = new Map();
      for (const item of items) {
        const bucket = bucketFor(item.addedAt);
        if (!groups.has(bucket)) groups.set(bucket, []);
        groups.get(bucket).push(item);
      }
      for (const bucket of BUCKETS) {
        const list = groups.get(bucket);
        if (!list) continue;
        nodes.push(h('section', { class: 'group', 'aria-label': bucket.label },
          h('h2', { class: 'group-title' }, bucket.label, h('span', { class: 'group-count' }, list.length)),
          h('div', { class: 'grid' }, list.map(card)),
        ));
      }
    }
    els.content.replaceChildren(...nodes);
  }

  function renderFooter() {
    const data = state.data;
    const parts = [];
    if (data.generatedAt) parts.push(`Updated ${relativeTime(data.generatedAt)}`);
    parts.push(`Showing everything added in ${windowPhrase(data.site)}`);
    els.footer.textContent = parts.join(' · ');
  }

  function stateBlock(icon, title, ...lines) {
    return h('div', { class: 'state' },
      h('div', { class: 'state-icon', 'aria-hidden': 'true' }, icon),
      h('h2', null, title),
      lines.map((l) => (l instanceof Node ? l : h('p', null, l))),
    );
  }

  function renderSkeleton() {
    const cards = Array.from({ length: 12 }, () => h('div', { class: 'skeleton', 'aria-hidden': 'true' },
      h('div', { class: 'poster' }), h('div', { class: 'skeleton-line' }), h('div', { class: 'skeleton-line is-short' })));
    els.content.replaceChildren(h('section', { class: 'group' }, h('div', { class: 'grid' }, cards)));
  }

  function render() {
    const data = state.data;
    renderHeader();
    els.content.setAttribute('aria-busy', 'false');
    if (data.status === 'not_configured') {
      els.toolbar.hidden = true;
      els.content.replaceChildren(stateBlock('🛠️', 'Almost ready',
        "This dashboard isn't connected to a media server yet.",
        h('p', null, 'Running it yourself? ', h('a', { href: '/admin' }, 'Open the admin page'), ' to connect Plex.')));
      els.footer.textContent = '';
      return;
    }
    if (data.status === 'error') {
      els.toolbar.hidden = true;
      els.content.replaceChildren(stateBlock('📡', "Can't reach the media server", data.message || 'Please try again in a little while.',
        h('p', null, h('button', { class: 'button', type: 'button', onclick: () => load({ showSkeleton: true }) }, 'Try again'))));
      els.footer.textContent = '';
      return;
    }
    els.toolbar.hidden = data.items.length === 0;
    renderChips();
    renderItems();
    renderFooter();
  }

  // ---- Details dialog ---------------------------------------------------------------------

  function factsFor(item) {
    const facts = [];
    if (item.kind === 'show' && item.isNewShow) facts.push({ text: 'New series', accent: true });
    if (item.year) facts.push({ text: String(item.year) });
    if (item.contentRating) facts.push({ text: item.contentRating });
    if (item.kind === 'movie' && item.duration) facts.push({ text: runtime(item.duration) });
    if (item.kind === 'show' && item.seasonCount) facts.push({ text: plural(item.seasonCount, 'season') });
    if (item.kind === 'album' && item.trackCount) facts.push({ text: plural(item.trackCount, 'track') });
    if (item.rating) facts.push({ text: `★ ${item.rating.toFixed(1)}` });
    return facts;
  }

  function episodesBlock(item) {
    return h('div', { class: 'episodes' },
      h('h3', null, item.newEpisodeCount === 1 ? 'New episode' : `${item.newEpisodeCount} new episodes`),
      item.seasons.map((season) => h('div', { class: 'season' },
        item.seasons.length > 1 || season.season != null ? h('h4', { class: 'season-title' }, seasonName(season)) : null,
        h('ul', { class: 'episode-list' }, season.episodes.map((ep) => h('li', { class: 'episode' },
          h('span', { class: 'episode-num' }, ep.episode != null ? `E${ep.episode}` : '—'),
          h('span', { class: 'episode-title' }, ep.title || 'Untitled episode'),
          h('span', { class: 'episode-added' }, shortDate(ep.addedAt)),
        ))),
      )),
    );
  }

  function openDetails(item) {
    const dialog = els.dialog;
    const credits = [];
    if (item.directors?.length) credits.push(['Director', item.directors.join(', ')]);
    if (item.cast?.length) credits.push(['Starring', item.cast.join(', ')]);
    if (item.genres?.length) credits.push(['Genre', item.genres.join(', ')]);
    if (item.studio) credits.push([item.kind === 'album' ? 'Label' : 'Studio', item.studio]);
    const link = plexLink(item);
    const library = libraryTitle(item.libraryId);
    const kindWord = item.kind === 'show' ? 'Latest episode added' : 'Added';

    const hero = h('div', { class: 'details-hero' });
    if (item.art) {
      const img = h('img', { src: `${item.art}?w=1280`, alt: '' });
      img.addEventListener('error', () => img.remove(), { once: true });
      hero.append(img);
    }

    dialog.replaceChildren(
      h('button', { class: 'details-close', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() },
        icon('M6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z')),
      hero,
      h('div', { class: 'details-body' },
        h('div', { class: 'details-poster' }, posterImage(item, { widths: [240, 360, 480], sizes: '(max-width: 560px) 96px, 180px', eager: true })),
        h('div', { class: 'details-main' },
          h('h2', { class: 'details-title', id: 'details-title' }, item.title),
          item.kind === 'album' && item.artist ? h('p', { class: 'details-sub' }, item.artist) : null,
          h('ul', { class: 'facts' }, factsFor(item).map((f) => h('li', { class: `fact${f.accent ? ' is-accent' : ''}` }, f.text))),
        ),
        h('div', { class: 'details-section' },
          item.tagline ? h('p', { class: 'tagline' }, item.tagline) : null,
          item.summary ? h('p', { class: 'summary' }, item.summary) : null,
          credits.length ? h('dl', { class: 'credits' }, credits.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])) : null,
          item.kind === 'show' ? episodesBlock(item) : null,
          h('p', { class: 'added-line' }, `${kindWord} ${addedLabel(item.addedAt)}${library ? ` · ${library}` : ''}`),
          link ? h('div', { class: 'actions' },
            h('a', { class: 'button is-primary', href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Open in Plex')) : null,
        ),
      ),
    );
    dialog.scrollTop = 0;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('.details-close').focus();
  }

  els.dialog.addEventListener('click', (event) => {
    if (event.target === els.dialog) els.dialog.close();
  });

  // ---- Data loading -----------------------------------------------------------------------

  function syncUrl() {
    const url = new URL(window.location.href);
    if (state.library === 'all') url.searchParams.delete('library');
    else url.searchParams.set('library', state.library);
    history.replaceState(null, '', url);
  }

  async function load({ showSkeleton = false } = {}) {
    if (state.loading) return;
    state.loading = true;
    if (showSkeleton) {
      els.content.setAttribute('aria-busy', 'true');
      renderSkeleton();
    }
    try {
      const res = await fetch('/api/recent', { headers: { Accept: 'application/json' } });
      const data = await res.json();
      state.data = data;
      state.loadedAt = Date.now();
      render();
    } catch {
      if (!state.data) {
        state.data = { status: 'error', site: { title: document.title, windowValue: 0, windowUnit: 'days' }, items: [], libraries: [] };
        els.subtitle.textContent = '';
        els.content.replaceChildren(stateBlock('📡', 'Something went wrong', 'The dashboard could not be loaded. Check your connection and try again.',
          h('p', null, h('button', { class: 'button', type: 'button', onclick: () => { state.data = null; load({ showSkeleton: true }); } }, 'Try again'))));
      }
    } finally {
      state.loading = false;
    }
  }

  function maybeRefresh() {
    if (document.visibilityState !== 'visible' || !state.data) return;
    if (Date.now() - state.loadedAt >= REFRESH_MS) load();
    else if (state.data.status === 'ok') renderFooter();
  }

  let searchTimer;
  els.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = els.search.value.trim();
      if (state.data?.status === 'ok') renderItems();
    }, 120);
  });

  // Show a hairline under the toolbar once it sticks to the top.
  const sentinel = h('div', { 'aria-hidden': 'true' });
  els.toolbar.before(sentinel);
  new IntersectionObserver(([entry]) => els.toolbar.classList.toggle('is-stuck', !entry.isIntersecting)).observe(sentinel);

  document.addEventListener('visibilitychange', maybeRefresh);
  setInterval(maybeRefresh, 60 * 1000);

  state.library = new URL(window.location.href).searchParams.get('library') || 'all';
  load({ showSkeleton: true });
})();
