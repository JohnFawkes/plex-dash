const ALLOWED_WIDTHS = [160, 240, 360, 480, 720, 1080, 1440, 1920];
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** Small least-recently-used cache bounded by total bytes. */
export class ByteLRU {
  constructor(maxBytes) {
    this.maxBytes = maxBytes;
    this.bytes = 0;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry;
  }

  set(key, entry) {
    if (entry.body.length > this.maxBytes / 4) return;
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.body.length;
      this.map.delete(key);
    }
    this.map.set(key, entry);
    this.bytes += entry.body.length;
    for (const [oldKey, oldEntry] of this.map) {
      if (this.bytes <= this.maxBytes) break;
      this.map.delete(oldKey);
      this.bytes -= oldEntry.body.length;
    }
  }
}

function pickWidth(requested, kind) {
  const fallback = kind === 'art' ? 1280 : 360;
  const n = Number.parseInt(requested, 10);
  const target = Number.isFinite(n) && n > 0 ? n : fallback;
  return ALLOWED_WIDTHS.find((w) => w >= target) ?? ALLOWED_WIDTHS[ALLOWED_WIDTHS.length - 1];
}

async function fetchImage(plex, pathname, query) {
  const res = await plex.request(pathname, { query, accept: 'image/webp,image/jpeg,image/png,image/*;q=0.8' });
  const type = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (res.statusCode !== 200 || !ALLOWED_TYPES.has(type)) {
    res.resume();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > MAX_IMAGE_BYTES) {
      res.destroy();
      return null;
    }
    chunks.push(chunk);
  }
  return { body: Buffer.concat(chunks), type };
}

/**
 * Express handler for /api/image/:ratingKey/:kind/:ts. Serves posters and backdrops through
 * this server so the Plex token stays private. Only artwork for items currently shown on the
 * dashboard (the feed's allowlist) is served.
 */
export function createImageHandler({ feed, createClient, getSettings, cacheBytes = 96 * 1024 * 1024 }) {
  const cache = new ByteLRU(cacheBytes);
  const inflight = new Map();

  async function load(plexPath, kind, width) {
    const plex = createClient(getSettings());
    const height = kind === 'art' ? Math.round((width * 9) / 16) : Math.round(width * 1.5);
    try {
      const transcoded = await fetchImage(plex, '/photo/:/transcode', {
        url: plexPath,
        width,
        height,
        minSize: 1,
        upscale: 1,
      });
      if (transcoded) return transcoded;
    } catch (err) {
      console.warn(`[images] Transcode failed, trying the original image: ${err.message}`);
    }
    // Some servers refuse to transcode; fall back to the original artwork.
    return fetchImage(plex, plexPath);
  }

  return async function imageHandler(req, res) {
    const { ratingKey, kind, ts } = req.params;
    if (!/^\d{1,12}$/.test(ratingKey) || !/^(thumb|art)$/.test(kind) || !/^\d{1,12}$/.test(ts)) {
      return res.status(404).end();
    }
    const id = `${ratingKey}/${kind}/${ts}`;

    let current = feed.cache;
    if (!current) {
      try { current = await feed.get(); } catch { current = null; }
    }
    const plexPath = current?.images.get(id);
    if (!plexPath) return res.status(404).end();

    const width = pickWidth(req.query.w, kind);
    const cacheKey = `${id}@${width}`;
    let image = cache.get(cacheKey);
    if (!image) {
      let pending = inflight.get(cacheKey);
      if (!pending) {
        pending = load(plexPath, kind, width).finally(() => inflight.delete(cacheKey));
        inflight.set(cacheKey, pending);
      }
      try {
        image = await pending;
      } catch (err) {
        console.warn(`[images] Could not load ${id}: ${err.message}`);
        image = null;
      }
      if (!image) return res.status(502).set('Cache-Control', 'no-store').end();
      cache.set(cacheKey, image);
    }

    // The Plex timestamp in the URL changes whenever the artwork changes, so this is safe to cache.
    res.set({
      'Content-Type': image.type,
      'Content-Length': String(image.body.length),
      'Cache-Control': 'public, max-age=604800, immutable',
    });
    return res.end(image.body);
  };
}
