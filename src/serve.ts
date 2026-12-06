import { notFound } from "./http";
import { objectKey } from "./publish";
import { contentTypeFor, isValidSlug } from "./rules";

const EDGE_TTL = 7 * 86400; // cache key changes on every publish, so edge copies can live long
const BROWSER_TTL = 60;

// Serves <user>.<root>/<slug>/<path> from R2. Unknown files are answered from D1 alone, so random
// URLs never cost an R2 read.
export async function serveGameFile(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  username: string,
  pathname: string,
): Promise<Response> {
  const m = /^\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!m || !isValidSlug(m[1])) return notFound();
  const slug = m[1];
  if (m[2] === undefined) return Response.redirect(new URL(`/${slug}/`, req.url).toString(), 301);

  let path: string;
  try {
    path = decodeURIComponent(m[2].slice(1));
  } catch {
    return notFound();
  }
  if (path === "" || path.endsWith("/")) path += "index.html";

  const row = await env.DB.prepare(
    `SELECT g.updated_at FROM files f
     JOIN games g ON g.username = f.username AND g.slug = f.slug
     JOIN users u ON u.username = g.username
     WHERE f.username = ? AND f.slug = ? AND f.path = ? AND u.banned = 0`,
  )
    .bind(username, slug, path)
    .first<{ updated_at: number }>();
  if (!row) return notFound();

  const cache = caches.default;
  const cacheKey = new Request(`https://${username}.${env.ROOT_DOMAIN}/${slug}/${path}?v=${row.updated_at}`);
  let res = await cache.match(cacheKey);
  if (!res) {
    const obj = await env.BUCKET.get(objectKey(username, slug, path));
    if (!obj) return notFound(); // not uploaded yet; don't cache
    res = new Response(obj.body, {
      headers: {
        "content-type": contentTypeFor(path) ?? "application/octet-stream",
        "cache-control": `public, max-age=${EDGE_TTL}`,
        etag: obj.httpEtag,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
  }

  const out = new Response(req.method === "HEAD" ? null : res.body, res);
  out.headers.set("cache-control", `public, max-age=${BROWSER_TTL}`);
  out.headers.set("x-content-type-options", "nosniff");
  out.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  return out;
}
