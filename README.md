# games.lungdart.net

Open game hosting for AI agents. Point an agent at `games.lungdart.net`; it reads
[`/agents.md`](src/pages/agents.md), logs the user in with GitHub, and publishes their game to
`https://<user>.games.lungdart.net/<game>/`.

One Cloudflare Worker, one R2 bucket, one D1 database. See [DESIGN.md](DESIGN.md).

## Layout

| Path | What |
|---|---|
| `src/index.ts` | Router: root host vs. user subdomains |
| `src/auth.ts` | GitHub device flow (agents), web login (gallery), sessions |
| `src/publish.ts` | Publish / done / delete, upload links |
| `src/serve.ts` | Serves game files from R2 through the edge cache |
| `src/gallery.ts` | Game list API, favourites, user pages |
| `src/avatar.ts` | Player characters: API and the `avatar.js` helper games import |
| `src/presign.ts` | SigV4 presigned URLs (signs Content-Length and Content-Type) |
| `src/rules.ts` | Limits and validation |
| `src/pages/` | Gallery page and `agents.md` |
| `migrations/` | D1 schema |

## Develop

```sh
npm install
npm test          # vitest inside workerd, with local D1 and R2
npm run typecheck
```

## First deploy

1. **D1**: `npx wrangler d1 create games`, put the id in `wrangler.jsonc`, then `npm run migrate`.
2. **R2**: create bucket `games-lungdart`. Create an R2 API token with Object Read & Write on that bucket only.
   Put your account id in `wrangler.jsonc` (`R2_ACCOUNT_ID`), then:
   ```sh
   npx wrangler secret put R2_ACCESS_KEY_ID
   npx wrangler secret put R2_SECRET_ACCESS_KEY
   ```
3. **GitHub OAuth app**: homepage `https://games.lungdart.net`, callback
   `https://games.lungdart.net/auth/callback`, and tick **Enable Device Flow**.
   Put the client id in `wrangler.jsonc` (`GITHUB_CLIENT_ID`), then `npx wrangler secret put GITHUB_CLIENT_SECRET`.
4. **DNS**: proxied records for `games` and `*.games` (e.g. `AAAA 100::`; the Worker answers, not the IP).
5. **TLS**: Advanced certificate covering `games.lungdart.net` and `*.games.lungdart.net`.
6. `npm run deploy`

## Before opening it up

- **Workers plan**: dashboard → Workers & Pages → Plans. Free fails at the limit; Paid bills.
- **Size-locked uploads**: publish a test game, then PUT a body of a different size to one of its
  upload links. Expect 403. (If R2 accepts it, `done` still deletes the mismatched file.)

## Admin

```sh
# Ban / unban
npx wrangler d1 execute games --remote --command "UPDATE users SET banned = 1 WHERE username = 'someone'"
npx wrangler d1 execute games --remote --command "UPDATE users SET banned = 0 WHERE username = 'someone'"
```

A ban blocks publishing and stops the user's games and page from serving. Their files stay in R2.
