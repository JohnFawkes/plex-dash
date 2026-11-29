import crypto from 'node:crypto';

const COOKIE_NAME = 'plexdash_admin';
const COOKIE_PATH = '/api/admin';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (value) => crypto.createHash('sha256').update(value).digest();

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (name) {
      try { out[name] = decodeURIComponent(value); } catch { out[name] = value; }
    }
  }
  return out;
}

/**
 * Single admin account taken from ADMIN_USERNAME / ADMIN_PASSWORD in .env.
 * Sessions are stateless HMAC-signed cookies. The signing key includes the password, so changing
 * the password in .env signs every existing session out.
 */
export function createAuth({ env, sessionSecret, now = () => Date.now() }) {
  const enabled = !env.adminProblem;
  const key = sha256(`${sessionSecret}\0${env.adminUsername}\0${env.adminPassword}`);
  const failures = new Map();

  const sign = (payload) => crypto.createHmac('sha256', key).update(payload).digest();

  function issueToken() {
    const payload = b64url(JSON.stringify({ u: env.adminUsername, exp: now() + SESSION_TTL_MS }));
    return `${payload}.${b64url(sign(payload))}`;
  }

  function verifyToken(token) {
    if (!enabled || typeof token !== 'string') return false;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return false;
    const expected = sign(payload);
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return data.u === env.adminUsername && Number.isFinite(data.exp) && data.exp > now();
    } catch {
      return false;
    }
  }

  function useSecureCookie(req) {
    if (env.cookieSecure === 'true') return true;
    if (env.cookieSecure === 'false') return false;
    return req.secure;
  }

  function cookie(req, value, maxAgeSeconds) {
    const parts = [
      `${COOKIE_NAME}=${value}`,
      `Path=${COOKIE_PATH}`,
      'HttpOnly',
      'SameSite=Strict',
      `Max-Age=${maxAgeSeconds}`,
    ];
    if (useSecureCookie(req)) parts.push('Secure');
    return parts.join('; ');
  }

  function checkCredentials(username, password) {
    if (!enabled || typeof username !== 'string' || typeof password !== 'string') return false;
    // Hash first so the comparison is constant-time regardless of input length.
    const userOk = crypto.timingSafeEqual(sha256(username.trim()), sha256(env.adminUsername));
    const passOk = crypto.timingSafeEqual(sha256(password), sha256(env.adminPassword));
    return userOk && passOk;
  }

  function rateLimited(ip) {
    const entry = failures.get(ip);
    if (!entry) return 0;
    if (now() > entry.resetAt) {
      failures.delete(ip);
      return 0;
    }
    return entry.count >= MAX_FAILURES ? Math.ceil((entry.resetAt - now()) / 1000) : 0;
  }

  function recordFailure(ip) {
    const entry = failures.get(ip);
    if (!entry || now() > entry.resetAt) failures.set(ip, { count: 1, resetAt: now() + FAILURE_WINDOW_MS });
    else entry.count += 1;
    // Keep the map from growing without bound.
    if (failures.size > 10_000) {
      for (const [k, v] of failures) if (now() > v.resetAt) failures.delete(k);
    }
  }

  return {
    enabled,
    problem: env.adminProblem,
    username: env.adminUsername,

    isAuthenticated(req) {
      return verifyToken(parseCookies(req.headers.cookie)[COOKIE_NAME]);
    },

    requireAdmin: (req, res, next) => {
      if (!verifyToken(parseCookies(req.headers.cookie)[COOKIE_NAME])) {
        return res.status(401).json({ error: 'Please sign in again.' });
      }
      return next();
    },

    login(req, res) {
      const ip = req.ip || 'unknown';
      if (!enabled) return res.status(503).json({ error: env.adminProblem });
      const wait = rateLimited(ip);
      if (wait) {
        res.set('Retry-After', String(wait));
        return res.status(429).json({ error: `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minute(s).` });
      }
      const { username, password } = req.body || {};
      if (!checkCredentials(username, password)) {
        recordFailure(ip);
        console.warn(`[auth] Failed admin login from ${ip}`);
        return res.status(401).json({ error: 'Wrong username or password.' });
      }
      failures.delete(ip);
      console.log(`[auth] Admin signed in from ${ip}`);
      res.set('Set-Cookie', cookie(req, issueToken(), Math.floor(SESSION_TTL_MS / 1000)));
      return res.json({ ok: true, username: env.adminUsername });
    },

    logout(req, res) {
      res.set('Set-Cookie', cookie(req, '', 0));
      return res.json({ ok: true });
    },
  };
}
