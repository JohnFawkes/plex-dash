import http from 'node:http';
import https from 'node:https';

const PRODUCT = 'Plex Dash';
const JSON_BODY_LIMIT = 64 * 1024 * 1024;

export class PlexError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'PlexError';
    this.status = status;
    this.code = code;
  }
}

const TLS_ERROR_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function describeNetworkError(err, url) {
  const where = url.host;
  if (err instanceof PlexError) return err;
  switch (err.code) {
    case 'ECONNREFUSED':
      return new PlexError(`Connection refused by ${where}. Is Plex running, and is the port right?`, { code: err.code });
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return new PlexError(`Could not find a server called ${url.hostname}. Check the Plex URL.`, { code: err.code });
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return new PlexError(`${where} is unreachable from this server.`, { code: err.code });
    case 'ECONNRESET':
      return new PlexError(`${where} closed the connection. If Plex only accepts secure connections, use https://.`, { code: err.code });
    case 'EPROTO':
    case 'ERR_SSL_WRONG_VERSION_NUMBER':
      return new PlexError(`Secure connection to ${where} failed. If the server doesn't use https, use http:// instead.`, { code: err.code });
    default:
      if (TLS_ERROR_CODES.has(err.code)) {
        return new PlexError(
          `The TLS certificate of ${where} could not be verified. Use the plex.direct address, an http:// URL on your network, or set PLEX_VERIFY_TLS=false.`,
          { code: err.code },
        );
      }
      return new PlexError(`Could not connect to ${where}: ${err.message}`, { code: err.code || 'NETWORK' });
  }
}

function readBody(res, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        res.destroy(new PlexError('Plex sent a response that was too large.', { code: 'TOO_LARGE' }));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', reject);
    res.on('aborted', () => reject(new PlexError('Plex closed the connection early.', { code: 'ABORTED' })));
  });
}

/** Minimal Plex Media Server API client. The token is always sent as a header, never in a URL. */
export class PlexClient {
  constructor({ baseUrl, token, clientId, version = '1.0.0', verifyTls = true, timeoutMs = 20000 }) {
    if (!baseUrl) throw new PlexError('No Plex server URL is configured.', { code: 'NOT_CONFIGURED' });
    if (!token) throw new PlexError('No Plex token is configured.', { code: 'NOT_CONFIGURED' });
    this.base = new URL(baseUrl);
    this.token = token;
    this.clientId = clientId || 'plex-dash';
    this.version = version;
    this.verifyTls = verifyTls;
    this.timeoutMs = timeoutMs;
  }

  buildUrl(pathname, query = {}) {
    const url = new URL(this.base.href);
    url.pathname = this.base.pathname.replace(/\/+$/, '') + pathname;
    url.search = '';
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    return url;
  }

  /** Resolves with the raw http.IncomingMessage. Callers must consume or destroy it. */
  request(pathname, { query, accept = 'application/json' } = {}) {
    const url = this.buildUrl(pathname, query);
    const transport = url.protocol === 'https:' ? https : http;
    return new Promise((resolve, reject) => {
      const req = transport.request(url, {
        method: 'GET',
        headers: {
          Accept: accept,
          'X-Plex-Token': this.token,
          'X-Plex-Client-Identifier': this.clientId,
          'X-Plex-Product': PRODUCT,
          'X-Plex-Version': this.version,
        },
        timeout: this.timeoutMs,
        rejectUnauthorized: this.verifyTls,
      }, resolve);
      req.on('timeout', () => {
        req.destroy(new PlexError(`${url.host} took too long to respond.`, { code: 'TIMEOUT' }));
      });
      req.on('error', (err) => reject(describeNetworkError(err, url)));
      req.end();
    });
  }

  async getJson(pathname, query) {
    const res = await this.request(pathname, { query });
    const body = await readBody(res, JSON_BODY_LIMIT);
    if (res.statusCode === 401) {
      throw new PlexError('Plex rejected the token (401 Unauthorized). Check the Plex token.', { status: 401 });
    }
    if (res.statusCode >= 400) {
      throw new PlexError(`Plex responded with HTTP ${res.statusCode} for ${pathname}.`, { status: res.statusCode });
    }
    let parsed;
    try {
      parsed = JSON.parse(body.toString('utf8'));
    } catch {
      throw new PlexError('Plex sent a response that was not JSON. Is this URL really a Plex Media Server?', { code: 'BAD_JSON' });
    }
    return parsed?.MediaContainer ?? {};
  }

  /** Server name, version and machine identifier. */
  async identity() {
    const mc = await this.getJson('/');
    if (!mc.machineIdentifier) {
      throw new PlexError('That URL answered, but it does not look like a Plex Media Server.', { code: 'NOT_PLEX' });
    }
    return {
      name: mc.friendlyName || 'Plex Media Server',
      version: mc.version || null,
      machineId: mc.machineIdentifier,
    };
  }

  async sections() {
    const mc = await this.getJson('/library/sections');
    return (mc.Directory || []).map((d) => ({
      id: String(d.key),
      title: d.title || `Library ${d.key}`,
      type: d.type,
    }));
  }
}
