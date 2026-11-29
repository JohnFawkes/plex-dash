import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockPlex } from './mock-plex.js';
import { readEnv } from '../server/config.js';
import { createApp } from '../server/app.js';

const PASSWORD = 'correct horse battery';

async function startApp(envOverrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plex-dash-test-'));
  const env = readEnv({ DATA_DIR: dataDir, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: PASSWORD, ...envOverrides });
  const ctx = createApp(env);
  const server = await new Promise((resolve) => {
    const s = ctx.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    ...ctx,
    base,
    dataDir,
    get: (p, opts) => fetch(base + p, opts),
    json: async (p, opts) => {
      const res = await fetch(base + p, opts);
      return { res, body: await res.json() };
    },
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

async function login(app, password = PASSWORD) {
  const res = await app.get('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  });
  const cookie = res.headers.get('set-cookie');
  return { res, cookie: cookie ? cookie.split(';')[0] : null };
}

const sendJson = (method, body, cookie) => ({
  method,
  headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
  body: JSON.stringify(body),
});

describe('dashboard without Plex configured', () => {
  let app;
  before(async () => { app = await startApp(); });
  after(() => app.close());

  test('reports not_configured with the site defaults', async () => {
    const { res, body } = await app.json('/api/recent');
    assert.equal(res.status, 200);
    assert.equal(body.status, 'not_configured');
    assert.equal(body.site.title, 'Recently Added');
    assert.deepEqual(body.items, []);
  });

  test('serves the pages with security headers', async () => {
    const res = await app.get('/');
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<title>/);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal((await app.get('/admin')).status, 200);
    assert.equal((await app.get('/api/nope')).status, 404);
  });
});

describe('recently added feed', () => {
  let plex;
  let app;
  before(async () => {
    plex = await startMockPlex();
    app = await startApp({ PLEX_URL: plex.url, PLEX_TOKEN: plex.token });
  });
  after(async () => { await app.close(); await plex.close(); });

  test('lists movies, grouped TV shows and albums from the last 14 days, newest first', async () => {
    const { res, body } = await app.json('/api/recent');
    assert.equal(res.status, 200);
    assert.equal(body.status, 'ok');
    const ids = body.items.map((i) => i.id);
    for (const id of ['101', '102', '103', '104', '105', '106', '501', '502', '201', '202', '301', '302']) {
      assert.ok(ids.includes(id), `expected item ${id}`);
    }
    for (const id of ['107', '203', '401']) assert.ok(!ids.includes(id), `item ${id} should be excluded`);
    const added = body.items.map((i) => i.addedAt);
    assert.deepEqual(added, [...added].sort((a, b) => b - a));

    assert.deepEqual(body.libraries.map((l) => l.title), ['Movies', 'TV Shows', 'Music', 'Kids Movies']);
    assert.equal(body.plex.machineId, 'mock-machine-id');
  });

  test('groups new episodes under their show', async () => {
    const { body } = await app.json('/api/recent');
    const harbor = body.items.find((i) => i.id === '201');
    assert.equal(harbor.kind, 'show');
    assert.equal(harbor.title, 'Harbor Lights');
    assert.equal(harbor.isNewShow, false);
    assert.equal(harbor.newEpisodeCount, 3);
    assert.deepEqual(harbor.seasons.map((s) => s.season), [3]);
    assert.deepEqual(harbor.seasons[0].episodes.map((e) => e.episode), [1, 2, 3]);
    assert.equal(harbor.summary, 'A small coastal town keeps a big secret.');

    const kitchen = body.items.find((i) => i.id === '202');
    assert.equal(kitchen.isNewShow, true);
    assert.equal(kitchen.newEpisodeCount, 6);
    assert.deepEqual(kitchen.seasons.map((s) => s.season), [1, 2]);
  });

  test('never exposes the Plex token or Plex URL to visitors', async () => {
    const text = await (await app.get('/api/recent')).text();
    assert.ok(!text.includes(plex.token));
    assert.ok(!text.includes(plex.url));
    assert.ok(!text.includes('X-Plex-Token'));
  });

  test('sends the token to Plex as a header, never in the URL', () => {
    assert.ok(plex.requests.length > 0);
    for (const r of plex.requests) {
      assert.equal(r.headers['x-plex-token'], plex.token);
      assert.ok(!('X-Plex-Token' in r.query));
    }
  });

  test('caches the feed instead of asking Plex on every page view', async () => {
    const before = plex.requests.filter((r) => r.path === '/library/sections').length;
    await app.json('/api/recent');
    await app.json('/api/recent');
    const afterCount = plex.requests.filter((r) => r.path === '/library/sections').length;
    assert.equal(afterCount, before);
  });

  test('an expired list is served instantly and refreshed in the background', async () => {
    const sectionCalls = () => plex.requests.filter((r) => r.path === '/library/sections').length;
    await app.json('/api/recent');
    const before = sectionCalls();
    app.feed.cache.generatedAt = 0; // pretend the cache is old
    const { body } = await app.json('/api/recent');
    assert.equal(body.status, 'ok');
    assert.equal(body.stale, false);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(sectionCalls(), before + 1, 'a background refresh ran');
    assert.ok(app.feed.cache.generatedAt > 0, 'the cache was replaced');
  });

  test('proxies artwork for items on the dashboard only', async () => {
    const { body } = await app.json('/api/recent');
    const movie = body.items.find((i) => i.id === '101');
    assert.match(movie.thumb, /^\/api\/image\/101\/thumb\/\d+$/);

    const img = await app.get(`${movie.thumb}?w=300`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.match(img.headers.get('cache-control'), /max-age=/);
    const bytes = Buffer.from(await img.arrayBuffer());
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    const transcode = plex.requests.findLast((r) => r.path === '/photo/:/transcode');
    assert.equal(transcode.query.url, `/library/metadata/101/thumb/${movie.thumb.split('/').pop()}`);
    assert.equal(transcode.query.width, '360'); // snapped to an allowed size

    // An old movie (not on the dashboard), a photo, and junk paths are refused.
    const old = plex.fixtures.movies[1].find((m) => m.ratingKey === '107');
    assert.equal((await app.get(`/api/image/107/thumb/${old.addedAt}`)).status, 404);
    assert.equal((await app.get('/api/image/401/thumb/1')).status, 404);
    assert.equal((await app.get('/api/image/101/clearLogo/1')).status, 404);
    assert.equal((await app.get('/api/image/..%2F..%2Fstatus/thumb/1')).status, 404);
  });

  test('robots are told to stay away', async () => {
    const res = await app.get('/robots.txt');
    assert.match(await res.text(), /Disallow: \//);
  });
});

describe('Plex servers that ignore the addedAt filter', () => {
  test('old items are still filtered out', async () => {
    const plex = await startMockPlex({ ignoreFilters: true });
    const app = await startApp({ PLEX_URL: plex.url, PLEX_TOKEN: plex.token });
    try {
      const { body } = await app.json('/api/recent');
      const ids = body.items.map((i) => i.id);
      assert.ok(ids.includes('101'));
      assert.ok(!ids.includes('107'));
      assert.ok(!ids.includes('203'));
    } finally {
      await app.close();
      await plex.close();
    }
  });
});

describe('when Plex has problems', () => {
  test('a wrong token gives visitors a friendly error and the admin the real reason', async () => {
    const plex = await startMockPlex();
    const app = await startApp({ PLEX_URL: plex.url, PLEX_TOKEN: 'wrong' });
    try {
      const { res, body } = await app.json('/api/recent');
      assert.equal(res.status, 502);
      assert.equal(body.status, 'error');
      assert.doesNotMatch(body.message, /401|token/i);
      const { cookie } = await login(app);
      const { body: view } = await app.json('/api/admin/settings', { headers: { Cookie: cookie } });
      assert.match(view.status.lastError.message, /rejected the token/);
    } finally {
      await app.close();
      await plex.close();
    }
  });

  test('serves the last good list when Plex goes down', async () => {
    const plex = await startMockPlex();
    const app = await startApp({ PLEX_URL: plex.url, PLEX_TOKEN: plex.token });
    try {
      const first = await app.json('/api/recent');
      assert.equal(first.body.stale, false);
      plex.state.down = true;
      const res = await app.json('/api/admin/refresh', sendJson('POST', {})); // unauthenticated, must not work
      assert.equal(res.res.status, 401);
      const { cookie } = await login(app);
      const refresh = await app.json('/api/admin/refresh', sendJson('POST', {}, cookie));
      assert.equal(refresh.body.ok, false);
      app.feed.cache.generatedAt = 0; // expire the cache
      const second = await app.json('/api/recent');
      assert.equal(second.res.status, 200);
      assert.equal(second.body.stale, true);
      assert.equal(second.body.items.length, first.body.items.length);
    } finally {
      await app.close();
      await plex.close();
    }
  });

  test('one broken library does not hide the others', async () => {
    const plex = await startMockPlex();
    plex.state.failSection = '1';
    const app = await startApp({ PLEX_URL: plex.url, PLEX_TOKEN: plex.token });
    try {
      const { body } = await app.json('/api/recent');
      assert.equal(body.status, 'ok');
      assert.equal(body.partial, true);
      assert.ok(body.items.some((i) => i.id === '201'));
      assert.ok(!body.items.some((i) => i.libraryId === '1'));
    } finally {
      await app.close();
      await plex.close();
    }
  });

  test('falls back to the original image when Plex will not transcode', async () => {
    const plex = await startMockPlex();
    plex.state.failTranscode = true;
    const app = await startApp({ PLEX_URL: plex.url, PLEX_TOKEN: plex.token });
    try {
      const { body } = await app.json('/api/recent');
      const img = await app.get(body.items[0].thumb);
      assert.equal(img.status, 200);
      assert.equal(img.headers.get('content-type'), 'image/png');
    } finally {
      await app.close();
      await plex.close();
    }
  });
});

describe('admin', () => {
  let plex;
  let app;
  before(async () => {
    plex = await startMockPlex();
    app = await startApp();
  });
  after(async () => { await app.close(); await plex.close(); });

  test('settings need a signed-in admin', async () => {
    assert.equal((await app.get('/api/admin/settings')).status, 401);
    assert.equal((await app.get('/api/admin/settings', sendJson('PUT', { siteTitle: 'x' }))).status, 401);
    assert.equal((await app.get('/api/admin/settings', { headers: { Cookie: 'plexdash_admin=forged.value' } })).status, 401);
    const session = await app.json('/api/admin/session');
    assert.deepEqual(session.body, { enabled: true, problem: null, authenticated: false, username: null });
  });

  test('wrong password is refused', async () => {
    const { res, cookie } = await login(app, 'nope');
    assert.equal(res.status, 401);
    assert.equal(cookie, null);
  });

  test('admin can sign in, connect Plex, and pick libraries', async () => {
    const { res, cookie } = await login(app);
    assert.equal(res.status, 200);
    const setCookie = res.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Path=\/api\/admin/);

    const test1 = await app.json('/api/admin/test', sendJson('POST', { plexUrl: plex.url, plexToken: 'bad' }, cookie));
    assert.equal(test1.body.ok, false);
    assert.match(test1.body.error, /token/);

    const test2 = await app.json('/api/admin/test', sendJson('POST', { plexUrl: plex.url, plexToken: plex.token }, cookie));
    assert.equal(test2.body.ok, true);
    assert.equal(test2.body.server.name, 'Mock Plex');
    assert.deepEqual(test2.body.libraries.find((l) => l.type === 'photo').supported, false);

    const saved = await app.json('/api/admin/settings', sendJson('PUT', {
      plexUrl: `${plex.url}/`,
      plexToken: plex.token,
      siteTitle: 'Movie Night HQ',
      welcomeMessage: 'Hello family!',
      windowValue: 3,
      windowUnit: 'days',
      libraryIds: ['1', '2'],
    }, cookie));
    assert.equal(saved.res.status, 200);
    assert.equal(saved.body.settings.plexUrl, plex.url); // trailing slash removed
    assert.equal(saved.body.settings.hasPlexToken, true);
    assert.equal(saved.body.settings.plexToken, undefined);
    assert.ok(!JSON.stringify(saved.body).includes(plex.token));

    const { body } = await app.json('/api/recent');
    assert.equal(body.site.title, 'Movie Night HQ');
    assert.equal(body.site.welcomeMessage, 'Hello family!');
    assert.ok(body.items.length > 0);
    assert.ok(body.items.every((i) => ['1', '2'].includes(i.libraryId)), 'only chosen libraries are shown');
    const cutoff = Date.now() / 1000 - 3 * 86400 - 5;
    assert.ok(body.items.every((i) => i.addedAt >= cutoff), 'only the last 3 days are shown');

    const libs = await app.json('/api/admin/libraries', { headers: { Cookie: cookie } });
    assert.deepEqual(libs.body.libraries.filter((l) => l.shown).map((l) => l.id), ['1', '2']);

    // Settings survive a restart.
    const file = JSON.parse(fs.readFileSync(path.join(app.dataDir, 'settings.json'), 'utf8'));
    assert.equal(file.siteTitle, 'Movie Night HQ');
    assert.deepEqual(file.libraryIds, ['1', '2']);

    // Saving again with an empty token keeps the saved token.
    const again = await app.json('/api/admin/settings', sendJson('PUT', { plexToken: '', libraryIds: null }, cookie));
    assert.equal(again.body.settings.hasPlexToken, true);
    assert.equal(again.body.settings.libraryIds, null);
  });

  test('bad settings are rejected with a reason', async () => {
    const { cookie } = await login(app);
    for (const bad of [
      { plexUrl: 'ftp://example.com' },
      { windowValue: 0 },
      { windowValue: 400, windowUnit: 'days' },
      { windowUnit: 'months' },
      { libraryIds: ['abc'] },
      { maxItemsPerLibrary: 10_000 },
      { siteTitle: 'x'.repeat(81) },
      { showPlexLinks: 'yes' },
    ]) {
      const { res, body } = await app.json('/api/admin/settings', sendJson('PUT', bad, cookie));
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.ok(body.error);
    }
  });

  test('state-changing requests must be JSON', async () => {
    const { cookie } = await login(app);
    const res = await app.get('/api/admin/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: 'siteTitle=hacked',
    });
    assert.equal(res.status, 415);
  });

  test('sign out clears the cookie', async () => {
    const { cookie } = await login(app);
    const res = await app.get('/api/admin/logout', sendJson('POST', {}, cookie));
    assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
  });
});

describe('admin protections', () => {
  test('too many wrong passwords are rate limited', async () => {
    const app = await startApp();
    try {
      for (let i = 0; i < 10; i++) assert.equal((await login(app, `wrong-${i}`)).res.status, 401);
      assert.equal((await login(app, 'wrong-again')).res.status, 429);
      assert.equal((await login(app)).res.status, 429, 'even the right password waits out the lockout');
    } finally {
      await app.close();
    }
  });

  test('admin is disabled when the password is missing, weak or the example value', async () => {
    for (const ADMIN_PASSWORD of ['', 'change-me', 'short']) {
      const app = await startApp({ ADMIN_PASSWORD });
      try {
        const { body } = await app.json('/api/admin/session');
        assert.equal(body.enabled, false);
        assert.ok(body.problem);
        const { res } = await login(app, ADMIN_PASSWORD);
        assert.equal(res.status, 503);
      } finally {
        await app.close();
      }
    }
  });

  test('Plex URL and token set in .env cannot be changed from the admin page', async () => {
    const plex = await startMockPlex();
    const app = await startApp({ PLEX_URL: plex.url, PLEX_TOKEN: plex.token });
    try {
      const { cookie } = await login(app);
      const { body } = await app.json('/api/admin/settings', sendJson('PUT', { plexUrl: 'http://evil.example', plexToken: 'other' }, cookie));
      assert.equal(body.settings.plexUrl, plex.url);
      assert.deepEqual(body.locked, { plexUrl: true, plexToken: true });
      assert.equal((await app.json('/api/recent')).body.status, 'ok');
    } finally {
      await app.close();
      await plex.close();
    }
  });

  test('changing ADMIN_PASSWORD signs existing sessions out', async () => {
    const app1 = await startApp();
    const { cookie } = await login(app1);
    await app1.close();
    const env = readEnv({ DATA_DIR: app1.dataDir, ADMIN_PASSWORD: 'a different password' });
    const { auth } = createApp(env);
    assert.equal(auth.isAuthenticated({ headers: { cookie } }), false);
    const sameEnv = readEnv({ DATA_DIR: app1.dataDir, ADMIN_PASSWORD: PASSWORD });
    assert.equal(createApp(sameEnv).auth.isAuthenticated({ headers: { cookie } }), true, 'sessions survive a restart');
  });
});
