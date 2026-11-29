// Runs the fake Plex server for trying the dashboard without a real Plex:
//   npm run mock-plex
//   PLEX_URL=http://127.0.0.1:32499 PLEX_TOKEN=mock-token ADMIN_PASSWORD=... npm start
import { startMockPlex } from './mock-plex.js';

const port = Number(process.env.MOCK_PLEX_PORT) || 32499;
const mock = await startMockPlex({ port });
console.log(`Mock Plex listening on ${mock.url} (token: ${mock.token})`);
