# games.lungdart.net — Design

An open game host built for AI agents. A person gives their agent (Claude Code or similar)
the URL; the agent reads the instructions there, builds a game, and publishes it in the same session.

- Each user gets a subdomain: `fin.games.lungdart.net`
- Each game gets a path: `fin.games.lungdart.net/egg-dragon/`
- Open source on GitHub.

## Goals

- Nothing on the homelab. Everything runs on Cloudflare.
- No surprise bills. Prefer limits that fail over limits that bill.
- Agent-first: any agent with `curl` can publish. No install, no MCP.

## Architecture

```
browser ──► *.games.lungdart.net ──► Worker ──► R2 (game files)
                                       │
agent ───► games.lungdart.net/api ─────┼──► D1 (users, games, favourites, counts)
   │                                   │
   └──── presigned PUT ──────────────► R2
```

- **Worker** (server-side JS on Cloudflare): routes requests, serves files, runs the API.
  Proxies files from R2. Never redirects, so each user's games stay on their own origin.
- **R2**: game files only. Private bucket, read through the Worker's binding.
- **D1** (SQLite): users, games, file lists, favourites, publish counts, bans.
- **TLS**: Advanced Certificate for `*.games.lungdart.net` (account already has ACM).

### Request routing

| Host | Path | Serves |
|---|---|---|
| `games.lungdart.net` | `/` | Gallery: all games, searchable, favourites |
| `games.lungdart.net` | `/agents.md` | Agent instructions |
| `games.lungdart.net` | `/api/...` | Publish / login / favourites API |
| `<user>.games.lungdart.net` | `/` | That user's games |
| `<user>.games.lungdart.net` | `/<game>/...` | Game files from R2 |

### Storage layout

R2: `games/<user>/<game>/<path>`

D1 tables (sketch):
- `users` — github username, banned flag
- `games` — user, slug, title, description, updated_at
- `files` — game, path, size
- `favourites` — user, game
- `publishes` — user, timestamp (for the daily limit)

## Auth

GitHub login for everyone. Username = subdomain.

- **Agents**: GitHub device flow. Agent prints "go to github.com/login/device, enter ABCD-1234";
  the person approves in any browser; agent gets a token.
- **Gallery visitors**: normal GitHub web login, needed only for favourites. Cookie-authenticated
  writes must come from the gallery's own Origin, because user games are same-site.

A username stays with the GitHub id that claimed it, so a GitHub rename can't hand a subdomain
to someone else. A few names (www, api, admin, ...) are reserved.

Signup is open to anyone with a GitHub account.

## Publishing

1. Agent sends title, description and the full file list (paths + sizes) for a game, plus its token.
2. Worker checks quotas and the daily publish limit, deletes from R2 any existing file not in the new list,
   updates D1, and returns one presigned PUT link per file. Each link signs the file's Content-Length
   and Content-Type, so it only accepts a body of the declared size and type.
3. Agent uploads each file directly to R2. Files never pass through the Worker.
4. Agent calls `done`: the Worker checks each file landed at its declared size (deleting any that didn't)
   and bumps `updated_at`, which is part of the edge cache key. That's the cache invalidation.

No versioning: republishing overwrites in place.

Each game ships a `preview.png` for the gallery thumbnail.

Publishing only accepts bearer tokens, never the gallery cookie. Content-Type comes from the file
extension (allowlist), never from the uploader.

## Limits

| Limit | Value |
|---|---|
| Games per user | 100 |
| Size per game | 5 MB |
| Files per game | 25 |
| Publishes per user per day | 20 |

Reference: every existing Lincoln Portal game is under 200 KB and 4 files.

Ban switch: a flag in D1. Banned users can't publish and their games stop serving.

## Agent instructions

- Landing page has one visible line: "Building with an AI agent? Read games.lungdart.net/agents.md".
- `agents.md`: rules (limits, `index.html` at root, relative paths, `game.json`, `preview.png`),
  login steps, publish steps — all as `curl` commands.
- The repo also ships it as an optional Claude Code skill.

## Gallery

- Main page lists all games, newest first, cached at the edge for 60 seconds.
- Search runs in the browser over the game list.
- Favourites require GitHub login; stored in D1. Enables a "most favourited" view.

## Characters (avatars)

Every player has a playable character, and games use it as the hero by default.

- A character is settings, not art: name, five colours, a hair style and one accessory.
  Each game draws it in its own style. Nothing to upload, nothing to moderate.
- Made in the gallery's character editor (login required). Stored as JSON in D1.
- Anyone without one, logged in or not, plays as the single site default ("Rookie").
- Games import `games.lungdart.net/avatar.js`: `getAvatar()` returns the current player's
  character, `getAvatar("hux")` returns anyone's by username, and `drawAvatar()` draws the standard look.
- `GET /api/avatar` is readable by user subdomains with the player's login cookie (CORS limited to
  `*.games.lungdart.net`), so it works from direct links. It returns the character only, never the username.

## Tokens

Agent tokens and browser logins are rows in D1. `POST /api/logout` cancels the calling token;
`POST /api/logout/all` (or "Log out everywhere" in the gallery) cancels all of a user's.

## Cost and abuse

- R2 storage: 10 GB free, then ~$0.015/GB-month (pricing from memory, not re-checked).
- D1 free: 5M row reads/day, 100k row writes/day, 5 GB.
- Edge cache bandwidth: free.
- Worker requests: Free plan caps at 100k/day and fails; Paid bills past 10M/month.
- Uploads only happen through Worker-issued links, which are gated by quotas and the daily publish limit.

Accepted risks, parked until they matter:
- User games share a site with `lungdart.net` (cookie scope). Exposed services today: Jellyfin, Lincoln Portal.
- Phishing on a user subdomain could get the domain flagged by Google.

## Open checks

1. **Workers plan**: confirm the account is on Workers Free (dashboard → Workers & Pages → Plans).
   If on Paid, decide whether to cancel — Paid removes the hard cap.
2. **Size-locked upload links**: confirm R2 enforces the signed `Content-Length` on presigned PUTs.
   If not, `done` still deletes mismatched files, but someone who skips `done` could store an
   oversized file until their next publish.
