import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { SettingsStore, ValidationError, loadSecrets, validateSettings } from './config.js';
import { PlexClient, PlexError } from './plex.js';
import { FeedService, SUPPORTED_LIBRARY_TYPES, selectLibraries } from './feed.js';
import { createImageHandler } from './images.js';
import { createAuth } from './auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, '..', 'public');
const { version: VERSION } = JSON.parse(fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'));

const CSP = [
  "default-src 'self'",
  "img-src 'self' data:",
  "style-src 'self'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeaders(req, res, next) {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex, nofollow',
  });
  next();
}

/** Rejects state-changing admin requests that aren't JSON, which browsers can't send cross-site without CORS. */
function requireJson(req, res, next) {
  if (!req.is('application/json')) return res.status(415).json({ error: 'Expected a JSON request.' });
  return next();
}

function publicSite(settings) {
  return {
    title: settings.siteTitle,
    welcomeMessage: settings.welcomeMessage,
    windowValue: settings.windowValue,
    windowUnit: settings.windowUnit,
  };
}

function adminSettingsView(store, feed) {
  const s = store.get();
  const { plexToken, ...rest } = s;
  return {
    settings: {
      ...rest,
      hasPlexToken: Boolean(plexToken),
      plexTokenHint: plexToken ? `••••${plexToken.slice(-4)}` : '',
    },
    locked: store.locked(),
    status: feed.status(),
  };
}

const describeLibrary = (s) => ({ ...s, supported: Boolean(SUPPORTED_LIBRARY_TYPES[s.type]) });

export function createApp(env) {
  fs.mkdirSync(env.dataDir, { recursive: true });
  const secrets = loadSecrets({ dataDir: env.dataDir, sessionSecret: env.sessionSecret });
  const store = new SettingsStore({ dataDir: env.dataDir, env });

  const createClient = (settings) => new PlexClient({
    baseUrl: settings.plexUrl,
    token: settings.plexToken,
    clientId: secrets.clientId,
    version: VERSION,
    verifyTls: env.plexVerifyTls,
  });

  const feed = new FeedService({ store, createClient });
  const auth = createAuth({ env, sessionSecret: secrets.sessionSecret });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxy);
  app.use(securityHeaders);

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));

  // ---- Public, no login -------------------------------------------------------------------

  app.get('/api/recent', async (req, res) => {
    const settings = store.get();
    const site = publicSite(settings);
    res.set('Cache-Control', 'no-store');
    if (!feed.isConfigured(settings)) {
      return res.json({ status: 'not_configured', site, libraries: [], items: [] });
    }
    try {
      const f = await feed.get();
      return res.json({
        status: 'ok',
        site,
        stale: Boolean(f.stale),
        partial: f.errors.length > 0,
        generatedAt: f.generatedAt,
        libraries: f.libraries,
        items: f.items,
        plex: settings.showPlexLinks ? { machineId: f.server.machineId } : null,
      });
    } catch (err) {
      console.warn(`[feed] ${err.message}`);
      return res.status(502).json({
        status: 'error',
        site,
        message: "The media server can't be reached right now. Please try again a bit later.",
        libraries: [],
        items: [],
      });
    }
  });

  app.get('/api/image/:ratingKey/:kind/:ts', createImageHandler({ feed, createClient, getSettings: () => store.get() }));

  // ---- Admin ------------------------------------------------------------------------------

  const admin = express.Router();
  admin.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  admin.use(express.json({ limit: '64kb' }));

  admin.get('/session', (req, res) => res.json({
    enabled: auth.enabled,
    problem: auth.problem,
    authenticated: auth.isAuthenticated(req),
    username: auth.isAuthenticated(req) ? auth.username : null,
  }));
  admin.post('/login', requireJson, auth.login);
  admin.post('/logout', requireJson, auth.logout);

  admin.get('/settings', auth.requireAdmin, (req, res) => res.json(adminSettingsView(store, feed)));

  admin.put('/settings', auth.requireAdmin, requireJson, (req, res) => {
    try {
      store.update(req.body);
    } catch (err) {
      if (err instanceof ValidationError) return res.status(400).json({ error: err.message, errors: err.errors });
      throw err;
    }
    feed.invalidate();
    return res.json(adminSettingsView(store, feed));
  });

  // Checks a Plex URL/token pair (typed in the form, or the saved one) and lists its libraries.
  admin.post('/test', auth.requireAdmin, requireJson, async (req, res) => {
    const saved = store.get();
    const locked = store.locked();
    const body = req.body || {};
    const candidate = { ...saved };
    try {
      const patch = {};
      if (!locked.plexUrl && 'plexUrl' in body) patch.plexUrl = body.plexUrl;
      if (!locked.plexToken && typeof body.plexToken === 'string' && body.plexToken.trim()) patch.plexToken = body.plexToken;
      Object.assign(candidate, validateSettings(patch, saved));
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
    if (!candidate.plexUrl) return res.json({ ok: false, error: 'Enter your Plex server URL first.' });
    if (!candidate.plexToken) return res.json({ ok: false, error: 'Enter your Plex token first.' });
    try {
      const plex = createClient(candidate);
      const server = await plex.identity();
      const sections = await plex.sections();
      return res.json({ ok: true, server, libraries: sections.map(describeLibrary) });
    } catch (err) {
      return res.json({ ok: false, error: err instanceof PlexError ? err.message : 'Unexpected error while contacting Plex.' });
    }
  });

  admin.get('/libraries', auth.requireAdmin, async (req, res) => {
    const settings = store.get();
    if (!feed.isConfigured(settings)) return res.json({ ok: false, error: 'Connect to Plex first.', libraries: [] });
    try {
      const sections = await createClient(settings).sections();
      const shown = new Set(selectLibraries(sections, settings.libraryIds).map((s) => s.id));
      return res.json({ ok: true, libraries: sections.map((s) => ({ ...describeLibrary(s), shown: shown.has(s.id) })) });
    } catch (err) {
      return res.json({ ok: false, error: err.message, libraries: [] });
    }
  });

  admin.post('/refresh', auth.requireAdmin, requireJson, async (req, res) => {
    try {
      const f = await feed.get({ force: true });
      if (!f) return res.json({ ok: false, error: 'Connect to Plex first.' });
      if (f.stale) return res.json({ ok: false, error: feed.status().lastError?.message || 'Plex could not be reached.' });
      return res.json({ ok: true, itemCount: f.items.length, generatedAt: f.generatedAt, errors: f.errors });
    } catch (err) {
      return res.json({ ok: false, error: err.message });
    }
  });

  app.use('/api/admin', admin);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // ---- Pages ------------------------------------------------------------------------------

  const sendPage = (file) => (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(PUBLIC_DIR, file));
  };
  app.get('/', sendPage('index.html'));
  app.get(['/admin', '/admin/'], sendPage('admin.html'));
  app.use(express.static(PUBLIC_DIR, { index: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  app.use((req, res) => res.status(404).type('text/plain').send('Not found'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request too large.' });
    console.error('[server]', err);
    return res.status(500).json({ error: 'Something went wrong.' });
  });

  return { app, feed, store, auth };
}
