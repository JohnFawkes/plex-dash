import { windowSeconds } from './config.js';

/** Plex library types this dashboard knows how to show. Photo libraries are deliberately left out. */
export const SUPPORTED_LIBRARY_TYPES = Object.freeze({ movie: 'Movies', show: 'TV Shows', artist: 'Music' });

// Plex metadata type numbers used in /library/sections/:id/all?type=
const PLEX_TYPE = { movie: 1, episode: 4, album: 9 };
const EPISODE_FETCH_LIMIT = 5000;
const METADATA_BATCH_SIZE = 40;
const SECTION_CONCURRENCY = 4;

const IMAGE_PATH = /^\/library\/metadata\/(\d{1,12})\/(thumb|art)(?:\/(\d{1,12}))?$/;

/**
 * Converts a Plex image path into a URL served by our own image proxy, and records it in the
 * allowlist so the proxy only ever serves artwork for items that are on the dashboard.
 */
function imageRef(plexPath, images) {
  if (typeof plexPath !== 'string') return null;
  const m = IMAGE_PATH.exec(plexPath);
  if (!m) return null;
  const id = `${m[1]}/${m[2]}/${m[3] || '0'}`;
  images.set(id, plexPath);
  return `/api/image/${id}`;
}

const tags = (list, limit) => (Array.isArray(list) ? list.map((t) => t?.tag).filter(Boolean).slice(0, limit) : []);

function rating(item) {
  const value = item?.audienceRating ?? item?.rating;
  return typeof value === 'number' && value > 0 ? Math.round(value * 10) / 10 : null;
}

function yearOf(item) {
  if (Number.isInteger(item?.year)) return item.year;
  const m = /^(\d{4})-/.exec(item?.originallyAvailableAt || '');
  return m ? Number(m[1]) : null;
}

function sectionQuery(type, cutoff, limit) {
  return {
    type,
    sort: 'addedAt:desc',
    // Becomes addedAt>>=<epoch> which is Plex's "added after" filter.
    'addedAt>>': cutoff,
    'X-Plex-Container-Start': 0,
    'X-Plex-Container-Size': limit,
  };
}

const isRecent = (cutoff) => (item) => Number.isFinite(item?.addedAt) && item.addedAt >= cutoff && item.ratingKey != null;

async function loadMovies(plex, section, cutoff, settings, images) {
  const mc = await plex.getJson(`/library/sections/${section.id}/all`, sectionQuery(PLEX_TYPE.movie, cutoff, settings.maxItemsPerLibrary));
  return (mc.Metadata || []).filter(isRecent(cutoff)).map((m) => ({
    id: String(m.ratingKey),
    kind: 'movie',
    libraryId: section.id,
    title: m.title || 'Untitled',
    year: yearOf(m),
    addedAt: m.addedAt,
    summary: m.summary || '',
    tagline: m.tagline || '',
    contentRating: m.contentRating || null,
    duration: m.duration || null,
    rating: rating(m),
    genres: tags(m.Genre, 4),
    directors: tags(m.Director, 2),
    cast: tags(m.Role, 5),
    studio: m.studio || null,
    thumb: imageRef(m.thumb, images),
    art: imageRef(m.art, images),
  }));
}

async function loadShowMetadata(plex, keys) {
  const meta = new Map();
  for (let i = 0; i < keys.length; i += METADATA_BATCH_SIZE) {
    const batch = keys.slice(i, i + METADATA_BATCH_SIZE);
    try {
      const mc = await plex.getJson(`/library/metadata/${batch.join(',')}`);
      for (const show of mc.Metadata || []) meta.set(String(show.ratingKey), show);
    } catch (err) {
      // Not fatal: the episodes already carry the show title and artwork.
      console.warn(`[feed] Could not load details for ${batch.length} show(s): ${err.message}`);
    }
  }
  return meta;
}

async function loadShows(plex, section, cutoff, settings, images) {
  // Plex adds episodes, not shows, so fetch the new episodes and group them by show.
  const mc = await plex.getJson(`/library/sections/${section.id}/all`, sectionQuery(PLEX_TYPE.episode, cutoff, EPISODE_FETCH_LIMIT));
  const groups = new Map();
  for (const ep of (mc.Metadata || []).filter(isRecent(cutoff))) {
    if (ep.grandparentRatingKey == null) continue;
    const key = String(ep.grandparentRatingKey);
    let group = groups.get(key);
    if (!group) {
      group = { key, episodes: [], latest: 0, sample: ep };
      groups.set(key, group);
    }
    group.episodes.push(ep);
    group.latest = Math.max(group.latest, ep.addedAt);
  }

  const selected = [...groups.values()].sort((a, b) => b.latest - a.latest).slice(0, settings.maxItemsPerLibrary);
  const meta = await loadShowMetadata(plex, selected.map((g) => g.key));

  return selected.map((group) => {
    const show = meta.get(group.key) || {};
    const sample = group.sample;
    const seasons = new Map();
    for (const ep of group.episodes) {
      const number = Number.isInteger(ep.parentIndex) ? ep.parentIndex : null;
      const seasonKey = number ?? -1;
      if (!seasons.has(seasonKey)) seasons.set(seasonKey, { season: number, episodes: [] });
      seasons.get(seasonKey).episodes.push({
        id: String(ep.ratingKey),
        episode: Number.isInteger(ep.index) ? ep.index : null,
        title: ep.title || '',
        addedAt: ep.addedAt,
        airDate: ep.originallyAvailableAt || null,
        duration: ep.duration || null,
      });
    }
    const seasonList = [...seasons.values()]
      .sort((a, b) => (a.season ?? 9999) - (b.season ?? 9999))
      .map((s) => ({ ...s, episodes: s.episodes.sort((a, b) => (a.episode ?? 9999) - (b.episode ?? 9999)) }));

    return {
      id: group.key,
      kind: 'show',
      libraryId: section.id,
      title: show.title || sample.grandparentTitle || 'Untitled',
      year: yearOf(show),
      addedAt: group.latest,
      summary: show.summary || '',
      contentRating: show.contentRating || sample.contentRating || null,
      rating: rating(show),
      genres: tags(show.Genre, 4),
      cast: tags(show.Role, 5),
      studio: show.studio || null,
      isNewShow: Number.isFinite(show.addedAt) ? show.addedAt >= cutoff : false,
      newEpisodeCount: group.episodes.length,
      totalEpisodeCount: Number.isInteger(show.leafCount) ? show.leafCount : null,
      seasonCount: Number.isInteger(show.childCount) ? show.childCount : null,
      seasons: seasonList,
      thumb: imageRef(show.thumb || sample.grandparentThumb, images),
      art: imageRef(show.art || sample.grandparentArt, images),
    };
  });
}

async function loadAlbums(plex, section, cutoff, settings, images) {
  const mc = await plex.getJson(`/library/sections/${section.id}/all`, sectionQuery(PLEX_TYPE.album, cutoff, settings.maxItemsPerLibrary));
  return (mc.Metadata || []).filter(isRecent(cutoff)).map((a) => ({
    id: String(a.ratingKey),
    kind: 'album',
    libraryId: section.id,
    title: a.title || 'Untitled',
    artist: a.parentTitle || null,
    year: yearOf(a),
    addedAt: a.addedAt,
    summary: a.summary || '',
    genres: tags(a.Genre, 3),
    studio: a.studio || null,
    trackCount: Number.isInteger(a.leafCount) ? a.leafCount : null,
    rating: null,
    thumb: imageRef(a.thumb, images),
    art: imageRef(a.art || a.parentArt, images),
  }));
}

const LOADERS = { movie: loadMovies, show: loadShows, artist: loadAlbums };

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Which libraries are shown, given the admin's selection. */
export function selectLibraries(sections, libraryIds) {
  return sections.filter((s) => SUPPORTED_LIBRARY_TYPES[s.type] && (libraryIds === null || libraryIds.includes(s.id)));
}

export async function buildFeed(plex, settings, now = Date.now()) {
  const cutoff = Math.floor(now / 1000) - windowSeconds(settings);
  const [identity, sections] = await Promise.all([plex.identity(), plex.sections()]);
  const included = selectLibraries(sections, settings.libraryIds);
  const images = new Map();
  const errors = [];

  const perSection = await mapLimit(included, SECTION_CONCURRENCY, async (section) => {
    try {
      return await LOADERS[section.type](plex, section, cutoff, settings, images);
    } catch (err) {
      errors.push({ libraryId: section.id, library: section.title, message: err.message });
      console.warn(`[feed] Could not load library "${section.title}": ${err.message}`);
      return [];
    }
  });

  if (included.length > 0 && errors.length === included.length) {
    // Every library failed: treat it as an outage rather than "nothing new".
    const err = new Error(errors[0].message);
    err.details = errors;
    throw err;
  }

  const items = perSection.flat().sort((a, b) => b.addedAt - a.addedAt);
  const libraries = included.map((s, i) => ({ id: s.id, title: s.title, type: s.type, count: perSection[i].length }));

  return {
    generatedAt: now,
    cutoff,
    server: identity,
    libraries,
    items,
    images,
    errors,
  };
}

const RETRY_AFTER_FAILURE_MS = 15_000;

/**
 * Caches the feed so family members opening the page don't each hit Plex.
 * Once there is a list, visitors always get it straight away; when it's older than the refresh
 * interval a new one is fetched in the background. If Plex is down, the last good list is served
 * (marked stale) and Plex is retried at most every 15 seconds.
 */
export class FeedService {
  constructor({ store, createClient, now = () => Date.now() }) {
    this.store = store;
    this.createClient = createClient;
    this.now = now;
    this.generation = 0;
    this.cache = null;
    this.inflight = null;
    this.failedAt = null;
    this.lastError = null;
  }

  isConfigured(settings = this.store.get()) {
    return Boolean(settings.plexUrl && settings.plexToken);
  }

  /** Call after settings change. Drops the cache so excluded libraries vanish immediately. */
  invalidate() {
    this.generation += 1;
    this.cache = null;
    this.failedAt = null;
    this.lastError = null;
  }

  inBackoff() {
    return this.failedAt !== null && this.now() - this.failedAt < RETRY_AFTER_FAILURE_MS;
  }

  /** Returns the feed, or null if Plex isn't configured. `force` waits for a fresh build. */
  async get({ force = false } = {}) {
    const settings = this.store.get();
    if (!this.isConfigured(settings)) return null;

    if (!force && this.cache) {
      const expired = this.now() - this.cache.generatedAt >= settings.cacheMinutes * 60_000;
      if (expired && !this.inBackoff()) this.refresh(settings).catch(() => {});
      return this.failedAt !== null ? { ...this.cache, stale: true } : this.cache;
    }

    if (!force && this.inBackoff() && !this.inflight) {
      throw new Error(this.lastError?.message || 'Plex could not be reached.');
    }
    try {
      return await this.refresh(settings);
    } catch (err) {
      if (this.cache) return { ...this.cache, stale: true };
      throw err;
    }
  }

  /** Builds a new feed. Concurrent callers share one build. */
  refresh(settings) {
    const generation = this.generation;
    if (this.inflight?.generation === generation) return this.inflight.promise;

    const promise = (async () => {
      try {
        const feed = await buildFeed(this.createClient(settings), settings, this.now());
        if (this.generation === generation) {
          this.cache = feed;
          this.failedAt = null;
          this.lastError = feed.errors.length
            ? { message: feed.errors.map((e) => `${e.library}: ${e.message}`).join(' '), at: this.now() }
            : null;
        }
        return feed;
      } catch (err) {
        if (this.generation === generation) {
          this.failedAt = this.now();
          this.lastError = { message: err.message, at: this.now() };
        }
        throw err;
      }
    })();
    const entry = { generation, promise };
    this.inflight = entry;
    promise.finally(() => {
      if (this.inflight === entry) this.inflight = null;
    }).catch(() => {});
    return promise;
  }

  status() {
    return {
      configured: this.isConfigured(),
      lastBuiltAt: this.cache?.generatedAt ?? null,
      itemCount: this.cache?.items.length ?? null,
      server: this.cache?.server ?? null,
      lastError: this.lastError,
    };
  }
}
