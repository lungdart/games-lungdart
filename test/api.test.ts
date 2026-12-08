import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../src/auth";
import { listCacheKey } from "../src/gallery";
import "../src/index";

const ROOT = "https://games.lungdart.net";
let nextId = 1;

async function newUser(name: string, banned = false) {
  await env.DB.prepare("INSERT INTO users (github_id, username, banned, created_at) VALUES (?, ?, ?, 0)")
    .bind(nextId++, name, banned ? 1 : 0)
    .run();
  return createSession(env, name);
}

const fresh = () => caches.default.delete(listCacheKey(env));
const call = (url: string, init: RequestInit = {}) => exports.default.fetch(new Request(url, init));
const bearer = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...extra });

const files = { "index.html": "<h1>Egg</h1>", "game.js": "console.log(1)" } as Record<string, string>;
const manifest = (f: Record<string, string>) =>
  Object.entries(f).map(([path, body]) => ({ path, size: new TextEncoder().encode(body).length }));

async function publish(token: string, slug: string, f = files, title = "Egg Dragon") {
  return call(`${ROOT}/api/games/${slug}`, {
    method: "PUT",
    headers: bearer(token, { "content-type": "application/json" }),
    body: JSON.stringify({ title, description: "Throw eggs", files: manifest(f) }),
  });
}

// Stands in for the agent's direct PUTs to R2.
async function upload(user: string, slug: string, f = files) {
  for (const [path, body] of Object.entries(f)) await env.BUCKET.put(`games/${user}/${slug}/${path}`, body);
}

const done = (token: string, slug: string) =>
  call(`${ROOT}/api/games/${slug}/done`, { method: "POST", headers: bearer(token) });

describe("publishing", () => {
  it("publishes, serves, updates and deletes a game", async () => {
    const t = await newUser("alice");

    const res = await publish(t, "egg");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.url).toBe("https://alice.games.lungdart.net/egg/");
    expect(body.uploads).toHaveLength(2);
    const link = new URL(body.uploads.find((u: any) => u.path === "index.html").url);
    expect(link.host).toBe("acct.r2.cloudflarestorage.com");
    expect(link.pathname).toBe("/games-lungdart/games/alice/egg/index.html");
    expect(link.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    expect(body.uploads[0].headers["content-type"]).toBe("text/html; charset=utf-8");

    await upload("alice", "egg");
    expect(await (await done(t, "egg")).json()).toMatchObject({ status: "live" });

    const page = await call("https://alice.games.lungdart.net/egg/");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await page.text()).toBe("<h1>Egg</h1>");

    const js = await call("https://alice.games.lungdart.net/egg/game.js");
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");

    expect((await call("https://alice.games.lungdart.net/egg", { redirect: "manual" })).status).toBe(301);
    expect((await call("https://alice.games.lungdart.net/egg/nope.js")).status).toBe(404);
    expect((await call("https://alice.games.lungdart.net/")).status).toBe(200);

    // Republish without game.js: it's deleted from R2 and stops serving; new content shows after done.
    const v2 = { "index.html": "<h1>Egg 2</h1>" };
    expect((await publish(t, "egg", v2)).status).toBe(200);
    expect(await env.BUCKET.head("games/alice/egg/game.js")).toBeNull();
    await upload("alice", "egg", v2);
    await done(t, "egg");
    expect(await (await call("https://alice.games.lungdart.net/egg/")).text()).toBe("<h1>Egg 2</h1>");
    expect((await call("https://alice.games.lungdart.net/egg/game.js")).status).toBe(404);

    const del = await call(`${ROOT}/api/games/egg`, { method: "DELETE", headers: bearer(t) });
    expect(del.status).toBe(200);
    expect(await env.BUCKET.head("games/alice/egg/index.html")).toBeNull();
    expect((await call("https://alice.games.lungdart.net/egg/")).status).toBe(404);
  });

  it("adds social preview tags to a game's front page", async () => {
    const t = await newUser("carla");
    const withHead = (extra = "") => `<!doctype html><html><head><title>x</title>${extra}</head><body>hi</body></html>`;
    const f = { "index.html": withHead(), "preview.png": "x".repeat(24), "about.html": withHead() };
    await publish(t, "egg", f, `Egg "Dragon" <3`);
    await upload("carla", "egg", f);
    const png = new Uint8Array(24); // a PNG header saying 640×360
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 128, 0, 0, 1, 104]);
    await env.BUCKET.put("games/carla/egg/preview.png", png);
    await done(t, "egg");

    const page = await (await call("https://carla.games.lungdart.net/egg/")).text();
    expect(page).toContain(`<meta property="og:title" content="Egg &quot;Dragon&quot; &lt;3">`);
    expect(page).toContain(`<meta property="og:url" content="https://carla.games.lungdart.net/egg/">`);
    expect(page).toMatch(/<meta property="og:image" content="https:\/\/carla\.games\.lungdart\.net\/egg\/preview\.png\?v=\d+">/);
    expect(page).toContain(`<meta property="og:image:width" content="640"><meta property="og:image:height" content="360">`);
    expect(page).toContain(`<meta name="twitter:card" content="summary_large_image">`);
    expect(page).toMatch(/<meta name="twitter:image" content="[^"]+"><\/head>/);
    expect(await (await call("https://carla.games.lungdart.net/egg/about.html")).text()).toBe(withHead());

    // No preview image: a small card. A tag the game sets itself is left alone. An unclosed head still works.
    const g = { "index.html": `<head><meta property="og:title" content="Mine"><body>hi` };
    await publish(t, "plain", g);
    await upload("carla", "plain", g);
    await done(t, "plain");
    const plain = await (await call("https://carla.games.lungdart.net/plain/")).text();
    expect(plain.match(/og:title/g)).toHaveLength(1);
    expect(plain).not.toContain("og:image");
    expect(plain).toContain(`<meta name="twitter:card" content="summary">`);
  });

  it("done reports missing files and deletes wrong-sized ones", async () => {
    const t = await newUser("bob");
    await publish(t, "egg");
    await env.BUCKET.put("games/bob/egg/index.html", "this is not the declared size");
    const res = await done(t, "egg");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ missing: ["game.js"], wrong_size_deleted: ["index.html"] });
    expect(await env.BUCKET.head("games/bob/egg/index.html")).toBeNull();
  });

  it("requires a bearer token; a cookie isn't enough", async () => {
    const t = await newUser("carol");
    expect((await publish("nope", "egg")).status).toBe(401);
    const res = await call(`${ROOT}/api/games/egg`, {
      method: "PUT",
      headers: { cookie: `__Host-session=${t}`, origin: ROOT, "content-type": "application/json" },
      body: JSON.stringify({ title: "x", files: manifest(files) }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects bad game names and bad manifests", async () => {
    const t = await newUser("dave");
    expect((await publish(t, "Bad_Name")).status).toBe(400);
    expect((await publish(t, "ok", { "main.html": "x" })).status).toBe(400);
  });

  it("limits publishes to 20 a day", async () => {
    const t = await newUser("erin");
    for (let i = 0; i < 20; i++) expect((await publish(t, "egg")).status).toBe(200);
    expect((await publish(t, "egg")).status).toBe(429);
  });

  it("limits users to 100 games", async () => {
    const t = await newUser("frank");
    await env.DB.batch(
      Array.from({ length: 100 }, (_, i) =>
        env.DB.prepare("INSERT INTO games (username, slug, title, created_at, updated_at) VALUES ('frank', ?, 't', 0, 0)").bind(`g${i}`),
      ),
    );
    expect((await publish(t, "one-more")).status).toBe(403);
    expect((await publish(t, "g5")).status).toBe(200); // updating an existing game is fine
  });

  it("blocks banned users from publishing and hides their games", async () => {
    const t = await newUser("mallory");
    await publish(t, "egg");
    await upload("mallory", "egg");
    expect((await call("https://mallory.games.lungdart.net/egg/")).status).toBe(200);
    await env.DB.prepare("UPDATE users SET banned = 1 WHERE username = 'mallory'").run();
    expect((await publish(t, "egg")).status).toBe(403);
    expect((await call("https://mallory.games.lungdart.net/egg/")).status).toBe(404);
    await fresh();
    const list = (await (await call(`${ROOT}/api/games`)).json()) as any;
    expect(list.games.some((g: any) => g.user === "mallory")).toBe(false);
  });
});

describe("favourites", () => {
  it("works from the gallery and is refused from game pages", async () => {
    const owner = await newUser("grace");
    await publish(owner, "egg");
    const fan = await newUser("heidi");
    const cookie = `__Host-session=${fan}`;

    const fromGame = await call(`${ROOT}/api/favourites/grace/egg`, {
      method: "PUT",
      headers: { cookie, origin: "https://evil.games.lungdart.net" },
    });
    expect(fromGame.status).toBe(401);

    const ok = await call(`${ROOT}/api/favourites/grace/egg`, { method: "PUT", headers: { cookie, origin: ROOT } });
    expect(ok.status).toBe(200);

    await fresh();
    const list = (await (await call(`${ROOT}/api/games`, { headers: { cookie } })).json()) as any;
    expect(list.me).toBe("heidi");
    expect(list.games.find((g: any) => g.user === "grace")).toMatchObject({ favourites: 1, favourited: true });

    await call(`${ROOT}/api/favourites/grace/egg`, { method: "DELETE", headers: { cookie, origin: ROOT } });
    // Within the cache window the count is stale, but the viewer's own flag is live.
    const stale = (await (await call(`${ROOT}/api/games`, { headers: { cookie } })).json()) as any;
    expect(stale.games.find((g: any) => g.user === "grace")).toMatchObject({ favourites: 1, favourited: false });
    await fresh();
    const after = (await (await call(`${ROOT}/api/games`, { headers: { cookie } })).json()) as any;
    expect(after.games.find((g: any) => g.user === "grace")).toMatchObject({ favourites: 0, favourited: false });
  });
});

describe("device login", () => {
  afterEach(() => vi.restoreAllMocks());

  function mockGithub(id: number, login: string) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/login/oauth/access_token")) return Response.json({ access_token: "gho_x" });
      if (url === "https://api.github.com/user") return Response.json({ id, login });
      throw new Error(`unexpected fetch ${url}`);
    });
  }
  const poll = () =>
    call(`${ROOT}/api/login/poll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: "d" }),
    });

  it("creates the user and returns a working token", async () => {
    mockGithub(9001, "Ivan");
    const body = (await (await poll()).json()) as any;
    expect(body).toMatchObject({ status: "ok", username: "ivan", your_site: "https://ivan.games.lungdart.net/" });
    const me = await call(`${ROOT}/api/me`, { headers: bearer(body.token) });
    expect(await me.json()).toMatchObject({ username: "ivan" });
  });

  it("refuses reserved names and names claimed by another account", async () => {
    mockGithub(9002, "www");
    expect((await poll()).status).toBe(403);
    await newUser("judy");
    mockGithub(9003, "Judy");
    expect((await poll()).status).toBe(403);
  });

  it("turns underscores into hyphens and errors on a collision", async () => {
    mockGithub(9004, "Kim_Corp");
    expect(await (await poll()).json()).toMatchObject({ username: "kim-corp" });
    mockGithub(9005, "kim-corp");
    expect((await poll()).status).toBe(403);
  });

  it("passes through pending", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ error: "authorization_pending", interval: 5 }));
    const res = await poll();
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: "pending" });
  });
});

describe("revoking tokens", () => {
  const me = (t: string) => call(`${ROOT}/api/me`, { headers: bearer(t) });
  const post = (path: string, headers: Record<string, string>) => call(`${ROOT}${path}`, { method: "POST", headers, redirect: "manual" });

  it("an agent can cancel its own token, or all of them", async () => {
    await newUser("nina");
    const [a, b, c] = [await createSession(env, "nina"), await createSession(env, "nina"), await createSession(env, "nina")];
    expect((await post("/api/logout", bearer(a))).status).toBe(200);
    expect((await me(a)).status).toBe(401);
    expect((await me(b)).status).toBe(200);
    expect((await post("/api/logout/all", bearer(b))).status).toBe(200);
    expect((await me(b)).status).toBe(401);
    expect((await me(c)).status).toBe(401);
  });

  it("a user can log out everywhere from the gallery, but a game page can't do it to them", async () => {
    const web = await newUser("olga");
    const agent = await createSession(env, "olga");
    const cookie = `__Host-session=${web}`;
    expect((await post("/logout/all", { cookie, origin: "https://evil.games.lungdart.net" })).status).toBe(403);
    expect((await me(agent)).status).toBe(200);
    expect((await post("/logout/all", { cookie, origin: ROOT })).status).toBe(303);
    expect((await me(agent)).status).toBe(401);
  });
});

describe("avatars", () => {
  const look = { name: "Zap", skin: "#AABBCC", hair: "#112233", hairStyle: "curly", shirt: "#ff0000", pants: "#00ff00", shoes: "#0000ff", accessory: "crown" };
  const put = (headers: Record<string, string>, body: unknown = look) =>
    call(`${ROOT}/api/avatar`, { method: "PUT", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  it("gives everyone without a character the default", async () => {
    const anon = (await (await call(`${ROOT}/api/avatar`)).json()) as any;
    expect(anon).toMatchObject({ name: "Rookie", is_default: true });
    const t = await newUser("pat");
    expect(await (await call(`${ROOT}/api/avatar`, { headers: bearer(t) })).json()).toMatchObject({ is_default: true });
    expect(await (await call(`${ROOT}/api/avatars/nobody-here`)).json()).toMatchObject({ is_default: true });
  });

  it("saves a character and hands it to games, without the username", async () => {
    const t = await newUser("quinn");
    const cookie = `__Host-session=${t}`;
    expect((await put({ cookie, origin: ROOT })).status).toBe(200);

    // A game on a user subdomain reads the player's character with their cookie.
    const game = "https://someone.games.lungdart.net";
    const res = await call(`${ROOT}/api/avatar`, { headers: { cookie, origin: game } });
    expect(res.headers.get("access-control-allow-origin")).toBe(game);
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    const body = await res.text();
    expect(JSON.parse(body)).toMatchObject({ name: "Zap", skin: "#aabbcc", accessory: "crown", is_default: false });
    expect(body).not.toContain("quinn");

    // Other sites get no CORS grant.
    for (const origin of ["https://evil.com", "https://games.lungdart.net.evil.com", "https://a.b.games.lungdart.net", "http://x.games.lungdart.net"])
      expect((await call(`${ROOT}/api/avatar`, { headers: { cookie, origin } })).headers.get("access-control-allow-origin")).toBeNull();

    // Anyone can look a character up by username.
    const pub = await call(`${ROOT}/api/avatars/quinn`);
    expect(pub.headers.get("access-control-allow-origin")).toBe("*");
    expect(await pub.json()).toMatchObject({ name: "Zap" });
  });

  it("can't be changed from a game page, or by the logged out", async () => {
    const t = await newUser("rosa");
    expect((await put({ cookie: `__Host-session=${t}`, origin: "https://evil.games.lungdart.net" })).status).toBe(401);
    expect((await put({})).status).toBe(401);
  });

  it("rejects bad characters", async () => {
    const h = bearer(await newUser("sam"));
    for (const bad of [{ name: "<script>" }, { name: "" }, { skin: "red" }, { shirt: "#12345" }, { hairStyle: "mohawk" }, { accessory: "sword" }])
      expect((await put(h, { ...look, ...bad })).status).toBe(400);
    expect((await put(h)).status).toBe(200);
  });

  it("serves the helper script with the default baked in", async () => {
    const res = await call(`${ROOT}/avatar.js`);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const js = await res.text();
    expect(js).toContain('"name":"Rookie"');
    expect(js).toContain('const ROOT = "https://games.lungdart.net"');
    expect(js).not.toContain("__");
  });
});

describe("site", () => {
  it("serves the gallery and agents.md", async () => {
    const page = await call(`${ROOT}/`);
    expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(await page.text()).toContain("/agents.md");
    const md = await call(`${ROOT}/agents.md`);
    expect(md.headers.get("content-type")).toContain("text/markdown");
    const text = await md.text();
    expect(text).toContain("api/login");
    expect(text).not.toContain("GET /api/games"); // agents aren't pointed at strangers' text
  });

  it("ignores other hosts and bad subdomains", async () => {
    expect((await call("https://example.com/")).status).toBe(404);
    expect((await call("https://a.b.games.lungdart.net/")).status).toBe(404);
    expect((await call("https://nobody.games.lungdart.net/")).status).toBe(404);
  });
});
