import type { User } from "./auth";
import { error, escapeHtml, html, json } from "./http";
import { gameUrl } from "./publish";
import { isValidSlug } from "./rules";

interface GameRow {
  username: string;
  slug: string;
  title: string;
  description: string;
  updated_at: number;
  favourites: number;
  has_preview: number;
  mine: number;
}

async function listGames(env: Env, viewer: string | null, owner?: string): Promise<GameRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT g.username, g.slug, g.title, g.description, g.updated_at,
       (SELECT COUNT(*) FROM favourites f WHERE f.owner = g.username AND f.slug = g.slug) AS favourites,
       EXISTS (SELECT 1 FROM files x WHERE x.username = g.username AND x.slug = g.slug AND x.path = 'preview.png') AS has_preview,
       EXISTS (SELECT 1 FROM favourites f WHERE f.owner = g.username AND f.slug = g.slug AND f.username = ?) AS mine
     FROM games g JOIN users u ON u.username = g.username
     WHERE u.banned = 0 AND (? IS NULL OR g.username = ?)
     ORDER BY g.updated_at DESC LIMIT 2000`,
  )
    .bind(viewer, owner ?? null, owner ?? null)
    .all<GameRow>();
  return results;
}

function present(env: Env, g: GameRow) {
  const url = gameUrl(env, g.username, g.slug);
  return {
    user: g.username,
    slug: g.slug,
    title: g.title,
    description: g.description,
    url,
    preview: g.has_preview ? `${url}preview.png?v=${g.updated_at}` : null,
    updated_at: new Date(g.updated_at).toISOString(),
    favourites: g.favourites,
    favourited: g.mine === 1,
  };
}

const LIST_TTL = 60;
export const listCacheKey = (env: Env) => new Request(`https://${env.ROOT_DOMAIN}/__cache/games`);

// GET /api/games — everything the gallery needs in one request. The list itself is the same for
// everyone and cached at the edge for a minute, so hammering this URL doesn't hammer the database.
// New games and favourite counts can lag by up to that long.
export async function apiGames(env: Env, ctx: ExecutionContext, viewer: User | null): Promise<Response> {
  const cache = caches.default;
  const key = listCacheKey(env);
  let games: ReturnType<typeof present>[];
  const hit = await cache.match(key);
  if (hit) {
    games = await hit.json();
  } else {
    games = (await listGames(env, null)).map((g) => present(env, g));
    ctx.waitUntil(
      cache.put(key, new Response(JSON.stringify(games), { headers: { "cache-control": `public, max-age=${LIST_TTL}` } })),
    );
  }

  if (viewer) {
    const { results } = await env.DB.prepare("SELECT owner, slug FROM favourites WHERE username = ?")
      .bind(viewer.username)
      .all<{ owner: string; slug: string }>();
    const mine = new Set(results.map((r) => `${r.owner}/${r.slug}`));
    for (const g of games) g.favourited = mine.has(`${g.user}/${g.slug}`);
  }
  return json({ me: viewer?.username ?? null, games });
}

// GET /api/me — the caller's own games.
export async function apiMe(env: Env, user: User): Promise<Response> {
  const games = await listGames(env, user.username, user.username);
  return json({
    username: user.username,
    banned: user.banned,
    site: `https://${user.username}.${env.ROOT_DOMAIN}/`,
    games: games.map((g) => present(env, g)),
  });
}

// PUT / DELETE /api/favourites/:owner/:slug
export async function favourite(env: Env, user: User, owner: string, slug: string, on: boolean): Promise<Response> {
  if (!isValidSlug(slug)) return error(404, "No such game.");
  if (on) {
    const game = await env.DB.prepare("SELECT 1 FROM games WHERE username = ? AND slug = ?").bind(owner, slug).first();
    if (!game) return error(404, "No such game.");
    await env.DB.prepare(
      "INSERT OR IGNORE INTO favourites (username, owner, slug, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind(user.username, owner, slug, Date.now())
      .run();
  } else {
    await env.DB.prepare("DELETE FROM favourites WHERE username = ? AND owner = ? AND slug = ?")
      .bind(user.username, owner, slug)
      .run();
  }
  return json({ favourited: on });
}

// <user>.<root>/ — a plain list of that user's games.
export async function userPage(env: Env, username: string): Promise<Response> {
  const user = await env.DB.prepare("SELECT banned FROM users WHERE username = ?")
    .bind(username)
    .first<{ banned: number }>();
  if (!user || user.banned) return html("<!doctype html><title>Not found</title><p>No such user.</p>", 404);

  const games = (await listGames(env, null, username)).map((g) => present(env, g));
  const items = games.length
    ? games
        .map(
          (g) => `<li><a href="/${g.slug}/">${g.preview ? `<img src="${escapeHtml(g.preview)}" alt="">` : ""}
            <strong>${escapeHtml(g.title)}</strong></a><p>${escapeHtml(g.description)}</p></li>`,
        )
        .join("\n")
    : "<li>No games yet.</li>";

  return html(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(username)}'s games</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 900px; margin: 2rem auto; padding: 0 1rem; color: #222; }
  ul { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 1rem; }
  li { border: 1px solid #ddd; border-radius: 8px; padding: .75rem; }
  img { width: 100%; aspect-ratio: 16/9; object-fit: cover; border-radius: 4px; display: block; margin-bottom: .5rem; }
  a { color: inherit; text-decoration: none; } p { margin: .25rem 0 0; color: #555; font-size: .9rem; }
</style></head><body>
<h1>${escapeHtml(username)}'s games</h1>
<p><a href="https://${env.ROOT_DOMAIN}/">← All games</a></p>
<ul>${items}</ul>
</body></html>`);
}
