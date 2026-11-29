import path from 'node:path';
import { readEnv } from './config.js';
import { createApp } from './app.js';

// Load .env from the working directory when present (Docker passes variables in directly).
try {
  process.loadEnvFile(path.resolve('.env'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}

const env = readEnv();
const { app, store, auth } = createApp(env);

const server = app.listen(env.port, env.host, () => {
  console.log(`Plex Dash is running on http://localhost:${env.port}`);
  console.log(`  Dashboard: http://localhost:${env.port}/`);
  console.log(`  Admin:     http://localhost:${env.port}/admin`);
  if (!auth.enabled) console.warn(`[auth] ${auth.problem}`);
  const settings = store.get();
  if (!settings.plexUrl || !settings.plexToken) {
    console.log('[plex] Not connected to Plex yet. Set PLEX_URL and PLEX_TOKEN in .env, or sign in to the admin page.');
  }
});

function shutdown(signal) {
  console.log(`Received ${signal}, shutting down.`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
