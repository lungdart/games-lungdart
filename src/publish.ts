import type { User } from "./auth";
import { error, json, readJson } from "./http";
import { encodeKeyPath, presign } from "./presign";
import { LIMITS, contentTypeFor, isValidSlug, validatePublish } from "./rules";

export const objectKey = (username: string, slug: string, path: string) => `games/${username}/${slug}/${path}`;

export function gameUrl(env: Env, username: string, slug: string): string {
  return `https://${username}.${env.ROOT_DOMAIN}/${slug}/`;
}

async function uploadLink(env: Env, key: string, size: number, contentType: string): Promise<string> {
  const host = `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  return presign({
    method: "PUT",
    host,
    path: `/${env.R2_BUCKET_NAME}/${encodeKeyPath(key)}`,
    headers: { "content-length": String(size), "content-type": contentType },
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    region: "auto",
    service: "s3",
    expires: LIMITS.uploadLinkSeconds,
  });
}

async function existingFiles(env: Env, username: string, slug: string): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT path FROM files WHERE username = ? AND slug = ?")
    .bind(username, slug)
    .all<{ path: string }>();
  return results.map((r) => r.path);
}

// PUT /api/games/:slug — declare the game's full file list; get one upload link per file.
// Files dropped from the list are deleted right away. The game goes live as files arrive;
// POST .../done afterwards clears the cache.
export async function publish(req: Request, env: Env, user: User, slug: string): Promise<Response> {
  if (user.banned) return error(403, "This account is banned.");
  if (!isValidSlug(slug))
    return error(400, "Game name must be 1-40 lowercase letters, digits or hyphens, starting and ending with a letter or digit.");

  const parsed = validatePublish(await readJson(req));
  if (typeof parsed === "string") return error(400, parsed);

  const now = Date.now();
  const [game, count, recent] = await Promise.all([
    env.DB.prepare("SELECT 1 FROM games WHERE username = ? AND slug = ?").bind(user.username, slug).first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM games WHERE username = ?").bind(user.username).first<{ n: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM publishes WHERE username = ? AND at > ?")
      .bind(user.username, now - 86400_000)
      .first<{ n: number }>(),
  ]);
  if (!game && (count?.n ?? 0) >= LIMITS.gamesPerUser)
    return error(403, `You already have ${LIMITS.gamesPerUser} games. Delete one first.`);
  if ((recent?.n ?? 0) >= LIMITS.publishesPerDay)
    return error(429, `Publish limit reached (${LIMITS.publishesPerDay} per 24 hours). Try again later.`);

  const keep = new Set(parsed.files.map((f) => f.path));
  const dropped = (await existingFiles(env, user.username, slug)).filter((p) => !keep.has(p));
  if (dropped.length) await env.BUCKET.delete(dropped.map((p) => objectKey(user.username, slug, p)));

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO games (username, slug, title, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (username, slug) DO UPDATE SET title = excluded.title, description = excluded.description,
       updated_at = excluded.updated_at`,
    ).bind(user.username, slug, parsed.title, parsed.description, now, now),
    env.DB.prepare("DELETE FROM files WHERE username = ? AND slug = ?").bind(user.username, slug),
    ...parsed.files.map((f) =>
      env.DB.prepare("INSERT INTO files (username, slug, path, size) VALUES (?, ?, ?, ?)").bind(
        user.username,
        slug,
        f.path,
        f.size,
      ),
    ),
    env.DB.prepare("DELETE FROM publishes WHERE at < ?").bind(now - 86400_000),
    env.DB.prepare("INSERT INTO publishes (username, at) VALUES (?, ?)").bind(user.username, now),
  ]);

  const uploads = await Promise.all(
    parsed.files.map(async (f) => {
      const contentType = contentTypeFor(f.path)!;
      return {
        path: f.path,
        method: "PUT",
        url: await uploadLink(env, objectKey(user.username, slug, f.path), f.size, contentType),
        headers: { "content-type": contentType, "content-length": String(f.size) },
      };
    }),
  );

  return json({
    url: gameUrl(env, user.username, slug),
    expires_in: LIMITS.uploadLinkSeconds,
    next: `Upload every file with its url and headers, then POST /api/games/${slug}/done.`,
    uploads,
  });
}

// POST /api/games/:slug/done — check uploads landed with the declared sizes, then bump the cache version.
export async function done(env: Env, user: User, slug: string): Promise<Response> {
  const { results: files } = await env.DB.prepare("SELECT path, size FROM files WHERE username = ? AND slug = ?")
    .bind(user.username, slug)
    .all<{ path: string; size: number }>();
  if (!files.length) return error(404, "No such game.");

  const missing: string[] = [];
  const wrongSize: string[] = [];
  await Promise.all(
    files.map(async (f) => {
      const head = await env.BUCKET.head(objectKey(user.username, slug, f.path));
      if (!head) missing.push(f.path);
      else if (head.size !== f.size) wrongSize.push(f.path);
    }),
  );
  // Backstop in case an upload ever lands with a size other than the one signed into its link.
  if (wrongSize.length) await env.BUCKET.delete(wrongSize.map((p) => objectKey(user.username, slug, p)));

  const hasPreview = files.some((f) => f.path === "preview.png") && ![...missing, ...wrongSize].includes("preview.png");
  const size = hasPreview ? await pngSize(env, objectKey(user.username, slug, "preview.png")) : null;
  await env.DB.prepare("UPDATE games SET updated_at = ?, preview_w = ?, preview_h = ? WHERE username = ? AND slug = ?")
    .bind(Date.now(), size?.w ?? null, size?.h ?? null, user.username, slug)
    .run();

  if (missing.length || wrongSize.length)
    return json(
      { status: "incomplete", missing, wrong_size_deleted: wrongSize, hint: "Publish again to get fresh links." },
      409,
    );
  return json({ status: "live", url: gameUrl(env, user.username, slug) });
}

// Width and height from a PNG's header, or null if the file isn't a PNG.
async function pngSize(env: Env, key: string): Promise<{ w: number; h: number } | null> {
  const obj = await env.BUCKET.get(key, { range: { offset: 0, length: 24 } });
  if (!obj) return null;
  const b = new DataView(await obj.arrayBuffer());
  if (b.byteLength < 24 || b.getUint32(0) !== 0x89504e47 || b.getUint32(12) !== 0x49484452) return null;
  return { w: b.getUint32(16), h: b.getUint32(20) };
}

// DELETE /api/games/:slug
export async function remove(env: Env, user: User, slug: string): Promise<Response> {
  const paths = await existingFiles(env, user.username, slug);
  const game = await env.DB.prepare("SELECT 1 FROM games WHERE username = ? AND slug = ?")
    .bind(user.username, slug)
    .first();
  if (!game) return error(404, "No such game.");
  if (paths.length) await env.BUCKET.delete(paths.map((p) => objectKey(user.username, slug, p)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM files WHERE username = ? AND slug = ?").bind(user.username, slug),
    env.DB.prepare("DELETE FROM favourites WHERE owner = ? AND slug = ?").bind(user.username, slug),
    env.DB.prepare("DELETE FROM games WHERE username = ? AND slug = ?").bind(user.username, slug),
  ]);
  return json({ status: "deleted" });
}
