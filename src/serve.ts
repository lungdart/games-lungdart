import { escapeHtml, notFound } from "./http";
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
    `SELECT g.updated_at, g.title, g.description, g.preview_w, g.preview_h,
       EXISTS (SELECT 1 FROM files x WHERE x.username = f.username AND x.slug = f.slug AND x.path = 'preview.png') AS has_preview
     FROM files f
     JOIN games g ON g.username = f.username AND g.slug = f.slug
     JOIN users u ON u.username = g.username
     WHERE f.username = ? AND f.slug = ? AND f.path = ? AND u.banned = 0`,
  )
    .bind(username, slug, path)
    .first<{ updated_at: number; title: string; description: string; has_preview: number; preview_w: number | null; preview_h: number | null }>();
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

  // The game's front page gets social preview tags, built from what the gallery already knows.
  if (path === "index.html" && req.method === "GET") {
    const url = `https://${username}.${env.ROOT_DOMAIN}/${slug}/`;
    const image = row.has_preview ? `${url}preview.png?v=${row.updated_at}` : "";
    res = withCard(res, {
      "og:type": "website",
      "og:site_name": env.ROOT_DOMAIN,
      "og:title": row.title,
      "og:description": row.description,
      "og:url": url,
      "og:image": image,
      "og:image:type": image && "image/png",
      "og:image:width": image && String(row.preview_w ?? ""),
      "og:image:height": image && String(row.preview_h ?? ""),
      "og:image:alt": image && row.title,
      "twitter:card": image ? "summary_large_image" : "summary",
      "twitter:title": row.title,
      "twitter:description": row.description,
      "twitter:image": image,
    });
    res.headers.delete("etag"); // the body is no longer the stored file
    res.headers.delete("content-length");
  }

  const out = new Response(req.method === "HEAD" ? null : res.body, res);
  out.headers.set("cache-control", `public, max-age=${BROWSER_TTL}`);
  out.headers.set("x-content-type-options", "nosniff");
  out.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  return out;
}

// Adds the tags to the page's <head>, skipping any the game already sets itself.
function withCard(res: Response, tags: Record<string, string>): Response {
  const seen = new Set<string>();
  const missing = () =>
    Object.entries(tags)
      .filter(([key, value]) => value && !seen.has(key))
      .map(([key, value]) => {
        const attr = key.startsWith("og:") ? "property" : "name";
        return `<meta ${attr}="${key}" content="${escapeHtml(value)}">`;
      })
      .join("");
  // A page may never close its <head>, so <body> is the fallback place to add them.
  let added = false;
  const add = (at: { before(content: string, options: { html: boolean }): unknown }) => {
    if (!added) at.before(missing(), { html: true });
    added = true;
  };
  return new HTMLRewriter()
    .on("head meta", {
      element(el) {
        const key = el.getAttribute("property") ?? el.getAttribute("name");
        if (key) seen.add(key.toLowerCase());
      },
    })
    .on("head", { element: (el) => el.onEndTag(add) })
    .on("body", { element: add })
    .transform(res);
}
