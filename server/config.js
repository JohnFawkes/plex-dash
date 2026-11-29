import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const WINDOW_UNITS = Object.freeze({ hours: 3600, days: 86400, weeks: 604800 });
const MAX_WINDOW_SECONDS = 366 * 86400;

/** The example password from .env.example, refused so nobody ships it by accident. */
const PLACEHOLDER_PASSWORDS = new Set(['change-me', 'changeme', 'password', 'admin']);
export const MIN_ADMIN_PASSWORD_LENGTH = 8;

export const DEFAULT_SETTINGS = Object.freeze({
  plexUrl: '',
  plexToken: '',
  siteTitle: 'Recently Added',
  welcomeMessage: '',
  windowValue: 14,
  windowUnit: 'days',
  // null means "every movie, TV and music library, including ones added later".
  libraryIds: null,
  maxItemsPerLibrary: 100,
  showPlexLinks: true,
  cacheMinutes: 5,
});

function parseBool(value, fallback) {
  if (value == null || String(value).trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function parseTrustProxy(value) {
  if (value == null || String(value).trim() === '') return false;
  const v = String(value).trim();
  if (/^(true|yes|on)$/i.test(v)) return true;
  if (/^(false|no|off)$/i.test(v)) return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v; // IP address, subnet or comma separated list, passed to Express as-is
}

export function readEnv(env = process.env) {
  const adminPassword = env.ADMIN_PASSWORD ?? '';
  let adminProblem = null;
  if (!adminPassword) {
    adminProblem = 'ADMIN_PASSWORD is not set in .env, so the admin page is disabled.';
  } else if (PLACEHOLDER_PASSWORDS.has(adminPassword.toLowerCase())) {
    adminProblem = 'ADMIN_PASSWORD is still set to the example value. Choose your own password in .env and restart.';
  } else if (adminPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
    adminProblem = `ADMIN_PASSWORD must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters long.`;
  }

  return {
    port: Number(env.PORT) || 3000,
    host: env.HOST || '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR || 'data'),
    adminUsername: (env.ADMIN_USERNAME || 'admin').trim(),
    adminPassword,
    adminProblem,
    sessionSecret: env.SESSION_SECRET || '',
    plexUrl: normalizePlexUrl(env.PLEX_URL || ''),
    plexToken: (env.PLEX_TOKEN || '').trim(),
    plexVerifyTls: parseBool(env.PLEX_VERIFY_TLS, true),
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    cookieSecure: (env.COOKIE_SECURE || 'auto').trim().toLowerCase(),
  };
}

export function normalizePlexUrl(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

export class ValidationError extends Error {
  constructor(errors) {
    super(errors.join(' '));
    this.name = 'ValidationError';
    this.errors = errors;
  }
}

/**
 * Validates a partial settings object coming from the admin page.
 * Returns only the recognised, cleaned keys. Throws ValidationError on bad input.
 */
export function validateSettings(patch, current = DEFAULT_SETTINGS) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ValidationError(['Settings must be an object.']);
  }
  const errors = [];
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k);

  if (has('plexUrl')) {
    const url = normalizePlexUrl(patch.plexUrl);
    if (url) {
      let parsed;
      try { parsed = new URL(url); } catch { /* handled below */ }
      if (!parsed || !/^https?:$/.test(parsed.protocol)) {
        errors.push('Plex URL must start with http:// or https:// (for example http://192.168.1.10:32400).');
      } else if (parsed.username || parsed.password) {
        errors.push('Plex URL must not contain a username or password.');
      } else if (parsed.search || parsed.hash) {
        errors.push('Plex URL must not contain a query string or #fragment.');
      } else {
        out.plexUrl = url;
      }
    } else {
      out.plexUrl = '';
    }
  }

  if (has('plexToken')) {
    const token = typeof patch.plexToken === 'string' ? patch.plexToken.trim() : '';
    // An empty token field means "keep the one already saved".
    if (token) {
      if (token.length > 200 || /\s/.test(token)) errors.push('Plex token looks invalid.');
      else out.plexToken = token;
    }
  }

  if (has('siteTitle')) {
    const title = typeof patch.siteTitle === 'string' ? patch.siteTitle.trim() : '';
    if (title.length > 80) errors.push('Site title must be 80 characters or fewer.');
    else out.siteTitle = title || DEFAULT_SETTINGS.siteTitle;
  }

  if (has('welcomeMessage')) {
    const msg = typeof patch.welcomeMessage === 'string' ? patch.welcomeMessage.replace(/\r\n/g, '\n').trim() : '';
    if (msg.length > 500) errors.push('Welcome message must be 500 characters or fewer.');
    else out.welcomeMessage = msg;
  }

  const unit = has('windowUnit') ? patch.windowUnit : current.windowUnit;
  if (has('windowUnit')) {
    if (!Object.prototype.hasOwnProperty.call(WINDOW_UNITS, unit)) errors.push('Time window unit must be hours, days or weeks.');
    else out.windowUnit = unit;
  }
  if (has('windowValue')) {
    const n = Number(patch.windowValue);
    if (!Number.isInteger(n) || n < 1) {
      errors.push('Time window must be a whole number of 1 or more.');
    } else if (WINDOW_UNITS[unit] && n * WINDOW_UNITS[unit] > MAX_WINDOW_SECONDS) {
      errors.push('Time window can be at most one year.');
    } else {
      out.windowValue = n;
    }
  }

  if (has('libraryIds')) {
    const ids = patch.libraryIds;
    if (ids === null) {
      out.libraryIds = null;
    } else if (!Array.isArray(ids) || ids.length > 500 || !ids.every((id) => /^\d{1,10}$/.test(String(id)))) {
      errors.push('Library selection is invalid.');
    } else {
      out.libraryIds = [...new Set(ids.map(String))];
    }
  }

  if (has('maxItemsPerLibrary')) {
    const n = Number(patch.maxItemsPerLibrary);
    if (!Number.isInteger(n) || n < 1 || n > 500) errors.push('Items per library must be between 1 and 500.');
    else out.maxItemsPerLibrary = n;
  }

  if (has('showPlexLinks')) {
    if (typeof patch.showPlexLinks !== 'boolean') errors.push('"Open in Plex" links setting must be true or false.');
    else out.showPlexLinks = patch.showPlexLinks;
  }

  if (has('cacheMinutes')) {
    const n = Number(patch.cacheMinutes);
    if (!Number.isInteger(n) || n < 1 || n > 1440) errors.push('Refresh interval must be between 1 and 1440 minutes.');
    else out.cacheMinutes = n;
  }

  if (errors.length) throw new ValidationError(errors);
  return out;
}

function writeJsonAtomic(file, data, mode = 0o600) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`Could not read ${file}: ${err.message}`);
  }
}

/** Settings edited from the admin page, persisted to DATA_DIR/settings.json. */
export class SettingsStore {
  constructor({ dataDir, env }) {
    this.file = path.join(dataDir, 'settings.json');
    this.env = env;
    const saved = readJson(this.file) || {};
    // Re-validate what is on disk so a hand-edited file can't smuggle in bad values.
    let clean = {};
    try {
      clean = validateSettings(saved, { ...DEFAULT_SETTINGS, ...saved });
    } catch (err) {
      console.warn(`[settings] Ignoring invalid values in ${this.file}: ${err.message}`);
      for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (!(key in saved)) continue;
        try { Object.assign(clean, validateSettings({ [key]: saved[key] }, { ...DEFAULT_SETTINGS, ...saved })); } catch { /* skip */ }
      }
    }
    this.saved = clean;
  }

  /** Which settings come from .env and therefore can't be changed in the admin page. */
  locked() {
    return { plexUrl: Boolean(this.env.plexUrl), plexToken: Boolean(this.env.plexToken) };
  }

  get() {
    const merged = { ...DEFAULT_SETTINGS, ...this.saved };
    if (this.env.plexUrl) merged.plexUrl = this.env.plexUrl;
    if (this.env.plexToken) merged.plexToken = this.env.plexToken;
    return merged;
  }

  update(patch) {
    const locked = this.locked();
    const input = { ...patch };
    if (locked.plexUrl) delete input.plexUrl;
    if (locked.plexToken) delete input.plexToken;
    const clean = validateSettings(input, this.get());
    const next = { ...this.saved, ...clean };
    // Re-check the window as a whole, since value and unit can change independently.
    if (next.windowValue && next.windowUnit && next.windowValue * WINDOW_UNITS[next.windowUnit] > MAX_WINDOW_SECONDS) {
      throw new ValidationError(['Time window can be at most one year.']);
    }
    writeJsonAtomic(this.file, next);
    this.saved = next;
    return this.get();
  }
}

/** Secrets generated on first run and kept in DATA_DIR so sessions survive restarts. */
export function loadSecrets({ dataDir, sessionSecret }) {
  const file = path.join(dataDir, 'secrets.json');
  let stored = readJson(file) || {};
  let changed = false;
  if (typeof stored.sessionSecret !== 'string' || stored.sessionSecret.length < 32) {
    stored.sessionSecret = crypto.randomBytes(32).toString('hex');
    changed = true;
  }
  if (typeof stored.clientId !== 'string' || !stored.clientId) {
    stored.clientId = `plex-dash-${crypto.randomUUID()}`;
    changed = true;
  }
  if (changed) writeJsonAtomic(file, stored);
  return {
    sessionSecret: sessionSecret || stored.sessionSecret,
    clientId: stored.clientId,
  };
}

export function windowSeconds(settings) {
  return settings.windowValue * WINDOW_UNITS[settings.windowUnit];
}
