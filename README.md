# Plex Dash

A simple "what's new on the server?" page for your Plex family and friends.

Share one link. Visitors don't need an account; they see posters for everything added to your Plex server in the last *X* hours, days or weeks. There's a single admin account, defined in `.env`, which you use to connect Plex and choose what's shown.

## Features

- **No visitor accounts.** Anyone with the link can see what's new.
- **Grouped by when it arrived:** Today, Yesterday, This past week, and so on.
- **TV handled sensibly.** New episodes are grouped under their show ("3 new episodes", "S3 E1–3"), and brand-new shows are marked **New series**.
- **Movies, TV and music.** Each library gets a filter chip, and there's a search box.
- **Details view** with summary, cast, genres, rating, the list of new episodes, and an optional **Open in Plex** button.
- **Admin page** (`/admin`) to set the time window, choose libraries, and edit the page title and welcome message.
- **Private by design.** Your Plex address and token never reach the browser, and artwork is served through the app.
- Works on phones, follows the device's light or dark mode, and has no external fonts, trackers or CDNs.

## Quick start (Docker Compose)

```bash
git clone https://github.com/JohnFawkes/plex-dash.git
cd plex-dash
cp .env.example .env
# edit .env and set ADMIN_PASSWORD (at least 8 characters)
docker compose up -d
```

This uses the image that GitHub Actions publishes to `ghcr.io/johnfawkes/plex-dash`, for both `amd64` and `arm64` (Raspberry Pi 4/5 and most NAS boxes). To use a port other than 3000, set `PORT` in `.env`.

Then:

1. Open `http://<your-server>:3000/admin` and sign in with the username and password from `.env`.
2. Enter your **Plex server URL** and **Plex token**, click **Test connection**, then **Save changes**.
3. Share `http://<your-server>:3000/` with family and friends.

Settings you save in the admin page are kept in the `plex-dash-data` Docker volume, so they survive updates. To update, run `docker compose pull && docker compose up -d`.

To build the image yourself instead, run `docker build -t plex-dash .` and change `image:` in `compose.yaml` to `plex-dash`.

## Running without Docker

You need Node.js 22 or newer.

```bash
npm ci --omit=dev
cp .env.example .env   # set ADMIN_PASSWORD
npm start              # http://localhost:3000
```

Settings are stored in `./data` (change this with `DATA_DIR`).

## Connecting to Plex

**Server URL.** This is the address *this app* uses to reach Plex. It's usually your Plex machine's LAN address, for example `http://192.168.1.10:32400`.
- In Docker, `localhost` means the container itself, not your computer. Use the machine's LAN IP instead.
- If Plex's *Secure connections* setting is **Required**, plain `http://` is refused. Use your server's `https://…plex.direct:32400` address, or `https://<ip>:32400` with `PLEX_VERIFY_TLS=false`.

**Token.** Plex's guide is [Finding an authentication token / X-Plex-Token](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/). In short: in Plex Web, open any movie, choose **⋯ → Get Info → View XML**, and copy the `X-Plex-Token=` value from the address bar. Use the server owner's token so every library is visible to the app. You still choose which libraries visitors see.

You can also put `PLEX_URL` and `PLEX_TOKEN` in `.env` instead of using the admin page. Values in `.env` take priority and show as read-only in the admin page.

## Configuration

### `.env`

| Variable | Default | Description |
| --- | --- | --- |
| `ADMIN_USERNAME` | `admin` | Admin username. |
| `ADMIN_PASSWORD` | *(none)* | Admin password, at least 8 characters. The admin page is disabled until this is set. Changing it signs out existing admin sessions. |
| `PLEX_URL` | *(none)* | Optional. Plex server URL; if set, it can't be changed in the admin page. |
| `PLEX_TOKEN` | *(none)* | Optional. Plex token; if set, it can't be changed in the admin page. |
| `PORT` | `3000` | Port the dashboard is served on. Docker Compose publishes the same port. |
| `TRUST_PROXY` | `false` | Set to `true` (or the proxy's IP or subnet) when running behind a reverse proxy. |
| `PLEX_VERIFY_TLS` | `true` | Set to `false` to accept a self-signed certificate on an `https://` Plex URL. |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where settings and the session key are stored. |
| `SESSION_SECRET` | *(generated)* | Key for signing admin sessions. Generated and stored in `DATA_DIR` if not set. |

### Admin page

| Setting | Default | |
| --- | --- | --- |
| Show items added in the last… | 14 days | Any number of hours, days or weeks, up to a year. |
| Libraries | All movie, TV and music libraries | Untick "Show every…" to choose specific libraries. Photo libraries are never shown. |
| Maximum titles per library | 100 | For TV, each show counts once. |
| Title / welcome message | "Recently Added" / empty | Shown at the top of the page. |
| "Open in Plex" button | On | Links to the title in Plex Web, for people who have access to your server. |
| Check Plex every… | 5 minutes | How long results are cached. **Refresh now** updates immediately. |

## Sharing outside your home

The dashboard is a normal web app on port 3000. To share it over the internet, put it behind a reverse proxy with HTTPS and set `TRUST_PROXY=true` in `.env`. Example `Caddyfile`:

```
whatsnew.example.com {
    reverse_proxy localhost:3000
}
```

A few things to know:

- **Anyone with the link can see the dashboard.** That's the point, but if you want a gate, add one at the proxy (for example Caddy's `basic_auth`), or keep the app on your home network or a VPN such as Tailscale.
- Visitors only see titles, artwork and descriptions from the libraries you choose, within the time window. They never see your Plex address or token, file paths, or anything outside that list. The image endpoint only serves artwork for titles currently on the dashboard.
- Search engines are asked not to index the site (`robots.txt` and `X-Robots-Tag`).
- The admin page uses an HttpOnly, SameSite=Strict cookie, and failed logins are rate-limited (10 attempts per 15 minutes per IP).

## Docker image and automatic updates

The workflow in `.github/workflows/docker.yml`:

- **On every pull request:** runs the tests on Node 22 and 24, builds the image, and smoke-tests it. Nothing is published.
- **On every push to `main`:** does the same, then publishes `ghcr.io/johnfawkes/plex-dash:latest`, plus `:main` and `:sha-<commit>`.
- **On a version tag** like `v1.2.0`: publishes `:1.2.0`, `:1.2` and `:1`.
- You can also run it by hand from the **Actions** tab (**Docker → Run workflow**).

[Renovate](https://docs.renovatebot.com/) (`renovate.json`) keeps dependencies up to date:

- **npm packages, the Node.js base image and the GitHub Actions** all get update PRs. The base image is pinned by digest, so upstream security rebuilds come through too. Renovate also refreshes `package-lock.json` every Monday ("lock file maintenance").
- **Minor and patch updates, digest updates and lock file maintenance merge automatically**, but only after every CI check on the PR passes: the tests on Node 22 and 24, the image build and the smoke test. Merging to `main` then publishes a new image. Expect a merge within a few hours of the PR opening, because Renovate merges on its next run.
- **Major updates are never merged automatically.** They open a PR for you to review. For the Node.js base image, a new major is only offered once it's an LTS release.
- **New npm releases wait 3 days** before Renovate updates to them, in case a broken or malicious version gets pulled.
- Renovate keeps a **Dependency Dashboard** issue listing pending updates. Tick a box there to request an update immediately.

Renovate runs as a GitHub App. Install it from [github.com/apps/renovate](https://github.com/apps/renovate) and give it access to this repository. It picks up `renovate.json` automatically.

## Development

```bash
npm install
npm test                 # runs the test suite against a fake Plex server
```

To try the UI without a real Plex server, run a fake one in one terminal:

```bash
npm run mock-plex        # fake Plex on http://127.0.0.1:32499, token "mock-token"
```

and the app in another:

```bash
PLEX_URL=http://127.0.0.1:32499 PLEX_TOKEN=mock-token ADMIN_PASSWORD=devpassword npm run dev
```

### Project layout

```
server/
  index.js    entry point (loads .env, starts the server)
  app.js      routes: public feed, image proxy, admin API, pages
  feed.js     builds the "recently added" list from Plex and caches it
  plex.js     minimal Plex Media Server API client
  images.js   artwork proxy with an in-memory cache
  auth.js     the single admin account (signed cookie sessions, rate limiting)
  config.js   .env parsing, settings validation and storage
public/       dashboard (index.html, app.js) and admin page (admin.html, admin.js)
test/         tests and the fake Plex server
.github/      Docker build workflow
renovate.json dependency update rules (Renovate)
```

No build step: the front end is plain HTML, CSS and JavaScript, and the server's only dependency is Express.
