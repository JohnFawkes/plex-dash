// A fake Plex Media Server used by the tests and for local UI development (npm run mock-plex).
import http from 'node:http';
import zlib from 'node:zlib';

const DAY = 86400;
const HOUR = 3600;

// ---- Tiny PNG encoder so the mock can serve real images without dependencies ----------------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}
function hash(str) {
  let h = 2166136261;
  for (const ch of str) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}
/** Poster-like artwork: a two-tone gradient with a soft "sun" and horizon, seeded by the path. */
export function makePng(seed, width, height) {
  const h = hash(seed);
  const hue = h % 360;
  const top = hsl(hue, 0.55, 0.32);
  const bottom = hsl((hue + 40) % 360, 0.6, 0.12);
  const sun = hsl((hue + 180) % 360, 0.7, 0.62);
  const cx = width * (0.3 + ((h >> 9) % 40) / 100);
  const cy = height * (0.28 + ((h >> 3) % 20) / 100);
  const r = Math.min(width, height) * 0.22;
  const horizon = height * (0.62 + ((h >> 14) % 10) / 100);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0;
    const t = y / height;
    for (let x = 0; x < width; x++) {
      let px = [0, 1, 2].map((i) => top[i] * (1 - t) + bottom[i] * t);
      const d = Math.hypot(x - cx, y - cy);
      if (d < r) px = sun;
      else if (d < r * 1.6) {
        const g = (1 - (d - r) / (r * 0.6)) * 0.25;
        px = px.map((v, i) => v * (1 - g) + sun[i] * g);
      }
      if (y > horizon) px = px.map((v) => v * 0.55);
      raw[o++] = px[0];
      raw[o++] = px[1];
      raw[o++] = px[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- Fixture library -------------------------------------------------------------------------
export function buildFixtures(nowSec = Math.floor(Date.now() / 1000)) {
  const ago = (s) => nowSec - s;
  const art = (rk, kind, ts) => `/library/metadata/${rk}/${kind}/${ts}`;

  const sections = [
    { key: '1', type: 'movie', title: 'Movies' },
    { key: '2', type: 'show', title: 'TV Shows' },
    { key: '3', type: 'artist', title: 'Music' },
    { key: '4', type: 'photo', title: 'Family Photos' },
    { key: '5', type: 'movie', title: 'Kids Movies' },
  ];

  const movie = (rk, title, year, addedAt, extra = {}) => ({
    ratingKey: String(rk), key: `/library/metadata/${rk}`, type: 'movie', title, year, addedAt,
    summary: extra.summary || `${title} is a film about people, places and the stories that connect them.`,
    tagline: extra.tagline, contentRating: extra.contentRating || 'PG-13', duration: extra.duration || 6_600_000,
    audienceRating: extra.audienceRating ?? 7.4, studio: extra.studio || 'Northlight Pictures',
    Genre: (extra.genres || ['Drama']).map((tag) => ({ tag })),
    Director: [{ tag: extra.director || 'Ada Moreno' }],
    Role: (extra.cast || ['Sam Rivera', 'Jo Park', 'Lee Okafor']).map((tag) => ({ tag })),
    thumb: art(rk, 'thumb', addedAt), art: art(rk, 'art', addedAt),
    librarySectionID: extra.section || 1,
  });

  const movies = {
    1: [
      movie(101, 'Orbital Drift', 2025, ago(3 * HOUR), { genres: ['Science Fiction', 'Thriller'], tagline: 'Gravity always wins.', audienceRating: 8.6, duration: 8_160_000 }),
      movie(102, 'The Lighthouse Keeper\'s Daughter', 2024, ago(1 * DAY + 2 * HOUR), { genres: ['Drama', 'Romance'], contentRating: 'PG' }),
      movie(103, 'Midnight at the Diner', 2023, ago(3 * DAY), { genres: ['Comedy'], contentRating: 'R', audienceRating: 6.9 }),
      movie(104, 'Paper Kingdoms', 2025, ago(5 * DAY), { genres: ['Fantasy', 'Adventure'], duration: 9_300_000 }),
      movie(105, 'Salt & Static', 2022, ago(9 * DAY), { genres: ['Documentary'], contentRating: 'NR', audienceRating: 8.1 }),
      movie(106, 'The Long Way North', 2024, ago(12 * DAY), { genres: ['Western'] }),
      movie(107, 'An Old Favourite', 1999, ago(40 * DAY), { genres: ['Drama'] }), // outside a 14 day window
    ],
    5: [
      movie(501, 'Captain Pancake', 2024, ago(2 * DAY), { genres: ['Animation', 'Family'], contentRating: 'G', section: 5, duration: 5_100_000 }),
      movie(502, 'The Moonlit Zoo', 2023, ago(6 * DAY), { genres: ['Animation'], contentRating: 'G', section: 5 }),
    ],
  };

  const shows = {
    201: { ratingKey: '201', type: 'show', title: 'Harbor Lights', year: 2021, addedAt: ago(400 * DAY), summary: 'A small coastal town keeps a big secret.', contentRating: 'TV-14', audienceRating: 8.2, studio: 'Seaglass TV', leafCount: 26, childCount: 3, Genre: [{ tag: 'Drama' }, { tag: 'Mystery' }], Role: [{ tag: 'Ines Duarte' }], thumb: art(201, 'thumb', 1700000000), art: art(201, 'art', 1700000000) },
    202: { ratingKey: '202', type: 'show', title: 'Kitchen Chemistry', year: 2025, addedAt: ago(2 * DAY), summary: 'Two chefs, one lab, endless experiments.', contentRating: 'TV-PG', audienceRating: 7.7, studio: 'Brightside', leafCount: 6, childCount: 2, Genre: [{ tag: 'Reality' }], thumb: art(202, 'thumb', 1700000001), art: art(202, 'art', 1700000001) },
    203: { ratingKey: '203', type: 'show', title: 'Old Show', year: 2010, addedAt: ago(900 * DAY), summary: 'Nothing new here.', leafCount: 10, childCount: 1, thumb: art(203, 'thumb', 1600000000) },
  };
  const episode = (rk, show, season, index, title, addedAt) => ({
    ratingKey: String(rk), type: 'episode', title, index, parentIndex: season, addedAt,
    grandparentRatingKey: show.ratingKey, grandparentTitle: show.title,
    grandparentThumb: show.thumb, grandparentArt: show.art, contentRating: show.contentRating,
    originallyAvailableAt: '2026-11-01', duration: 2_700_000,
  });
  const episodes = [
    episode(2101, shows[201], 3, 1, 'The Return', ago(4 * HOUR)),
    episode(2102, shows[201], 3, 2, 'Low Tide', ago(4 * HOUR)),
    episode(2103, shows[201], 3, 3, 'Fog Bank', ago(1 * DAY + 5 * HOUR)),
    ...[1, 2, 3].map((i) => episode(2200 + i, shows[202], 1, i, `Experiment ${i}`, ago(2 * DAY))),
    ...[1, 2, 3].map((i) => episode(2210 + i, shows[202], 2, i, `Reaction ${i}`, ago(2 * DAY))),
    episode(2301, shows[203], 1, 10, 'Finale', ago(60 * DAY)), // outside a 14 day window
  ];

  const albums = [
    { ratingKey: '301', type: 'album', title: 'Night Swim', parentTitle: 'The Velvet Tides', year: 2025, addedAt: ago(20 * HOUR), leafCount: 11, studio: 'Lantern Records', Genre: [{ tag: 'Indie' }], thumb: art(301, 'thumb', 1700000100) },
    { ratingKey: '302', type: 'album', title: 'Field Recordings', parentTitle: 'Mara Lind', year: 2024, addedAt: ago(8 * DAY), leafCount: 9, Genre: [{ tag: 'Ambient' }], thumb: art(302, 'thumb', 1700000200) },
  ];

  const photos = [{ ratingKey: '401', type: 'photo', title: 'Beach day', addedAt: ago(1 * HOUR), thumb: art(401, 'thumb', 1) }];

  return { sections, movies, shows, episodes, albums, photos };
}

/**
 * Starts the mock server. Resolves with { url, token, requests, close, fixtures }.
 * Set `ignoreFilters` to simulate a Plex that ignores addedAt filters (the app must still filter).
 */
export function startMockPlex({ token = 'mock-token', port = 0, nowSec, ignoreFilters = false } = {}) {
  const fixtures = buildFixtures(nowSec);
  const requests = [];
  const state = { down: false, failSection: null, failTranscode: false };

  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const container = (extra) => ({ MediaContainer: { size: 0, ...extra } });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://mock');
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers });
    if (state.down) {
      req.socket.destroy();
      return;
    }
    if (req.headers['x-plex-token'] !== token) return send(res, 401, { error: 'Unauthorized' });

    if (url.pathname === '/') {
      return send(res, 200, container({ friendlyName: 'Mock Plex', machineIdentifier: 'mock-machine-id', version: '1.41.0' }));
    }
    if (url.pathname === '/library/sections') {
      return send(res, 200, container({ Directory: fixtures.sections }));
    }

    let m = /^\/library\/sections\/(\d+)\/all$/.exec(url.pathname);
    if (m) {
      const id = m[1];
      if (state.failSection === id) return send(res, 500, {});
      const type = Number(url.searchParams.get('type'));
      const cutoff = Number(url.searchParams.get('addedAt>>'));
      const size = Number(url.searchParams.get('X-Plex-Container-Size') || 1000);
      let items = [];
      if (type === 1) items = fixtures.movies[id] || [];
      else if (type === 4 && id === '2') items = fixtures.episodes;
      else if (type === 9 && id === '3') items = fixtures.albums;
      else if (id === '4') items = fixtures.photos;
      if (!ignoreFilters && Number.isFinite(cutoff)) items = items.filter((i) => i.addedAt >= cutoff);
      items = [...items].sort((a, b) => b.addedAt - a.addedAt).slice(0, size);
      return send(res, 200, container({ size: items.length, Metadata: items }));
    }

    m = /^\/library\/metadata\/([\d,]+)$/.exec(url.pathname);
    if (m) {
      const items = m[1].split(',').map((k) => fixtures.shows[k]).filter(Boolean);
      return send(res, 200, container({ size: items.length, Metadata: items }));
    }

    if (url.pathname === '/photo/:/transcode') {
      if (state.failTranscode) return send(res, 500, {});
      const src = url.searchParams.get('url') || '';
      const w = Math.min(Number(url.searchParams.get('width')) || 300, 1920);
      const h = Math.min(Number(url.searchParams.get('height')) || 450, 1920);
      const square = /\/library\/metadata\/3\d\d\//.test(src); // albums
      const png = makePng(src, w, square ? w : h);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
      return res.end(png);
    }

    if (/^\/library\/metadata\/\d+\/(thumb|art)\/\d+$/.test(url.pathname)) {
      const png = makePng(url.pathname, 200, 300);
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(png);
    }

    return send(res, 404, {});
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address();
      resolve({
        url: `http://127.0.0.1:${actual}`,
        token,
        fixtures,
        requests,
        state,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
      });
    });
  });
}
