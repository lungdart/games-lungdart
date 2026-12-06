import { error, getCookie, json, readJson } from "./http";
import { LIMITS, RESERVED_USERNAMES, usernameFromLogin } from "./rules";

const SESSION_COOKIE = "__Host-session";
const STATE_COOKIE = "__Host-oauth-state";
const GH = "https://github.com";
const UA = "games-lungdart";

export interface User {
  username: string;
  banned: boolean;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(env: Env, username: string): Promise<string> {
  const token = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, username, expires_at) VALUES (?, ?, ?)").bind(
      await sha256Hex(token),
      username,
      now + LIMITS.sessionDays * 86400_000,
    ),
  ]);
  return token;
}

async function userForToken(env: Env, token: string): Promise<User | null> {
  const row = await env.DB.prepare(
    `SELECT u.username, u.banned FROM sessions s JOIN users u ON u.username = s.username
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(await sha256Hex(token), Date.now())
    .first<{ username: string; banned: number }>();
  return row ? { username: row.username, banned: row.banned === 1 } : null;
}

function bearerToken(req: Request): string | null {
  return /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
}

// Agents authenticate with a bearer token.
export async function bearerUser(req: Request, env: Env): Promise<User | null> {
  const token = bearerToken(req);
  return token ? userForToken(env, token) : null;
}

const CLEAR_SESSION = `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;

async function revokeAll(env: Env, username: string): Promise<void> {
  await env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(username).run();
}

// POST /api/logout — revoke the token this request was made with.
export async function apiLogout(req: Request, env: Env): Promise<Response> {
  const token = bearerToken(req);
  if (!token) return error(401, "Send Authorization: Bearer <token>.");
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return json({ status: "logged_out" });
}

// POST /api/logout/all — revoke every token and browser login this user has.
export async function apiLogoutAll(req: Request, env: Env): Promise<Response> {
  const user = await bearerUser(req, env);
  if (!user) return error(401, "Send Authorization: Bearer <token>.");
  await revokeAll(env, user.username);
  return json({ status: "logged_out_everywhere" });
}

// POST /logout/all — the same, from the gallery.
export async function webLogoutAll(req: Request, env: Env): Promise<Response> {
  const user = await cookieUser(req, env); // enforces the gallery Origin on POST
  if (!user) return error(403, "Not logged in.");
  await revokeAll(env, user.username);
  return new Response(null, { status: 303, headers: { location: "/", "set-cookie": CLEAR_SESSION } });
}

// The gallery authenticates with a cookie. Games run on sibling subdomains of the same site, so
// SameSite alone doesn't stop them sending requests with this cookie: state-changing requests must
// also carry an Origin header from the gallery itself.
export async function cookieUser(req: Request, env: Env): Promise<User | null> {
  const token = getCookie(req, SESSION_COOKIE);
  if (!token) return null;
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (req.headers.get("origin") !== `https://${env.ROOT_DOMAIN}`) return null;
  }
  return userForToken(env, token);
}

export async function anyUser(req: Request, env: Env): Promise<User | null> {
  return (await bearerUser(req, env)) ?? (await cookieUser(req, env));
}

interface GithubUser {
  id: number;
  login: string;
}

async function githubUser(accessToken: string): Promise<GithubUser | null> {
  const res = await fetch("https://api.github.com/user", {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/vnd.github+json", "user-agent": UA },
  });
  if (!res.ok) return null;
  const u = (await res.json()) as GithubUser;
  return typeof u.id === "number" && typeof u.login === "string" ? u : null;
}

// Finds or creates the user for a GitHub account. A username, once claimed, stays with that GitHub id.
async function claimUser(env: Env, gh: GithubUser): Promise<{ username: string } | { error: string }> {
  const existing = await env.DB.prepare("SELECT username FROM users WHERE github_id = ?")
    .bind(gh.id)
    .first<{ username: string }>();
  if (existing) return existing;

  const username = usernameFromLogin(gh.login);
  if (!username) return { error: `The GitHub name "${gh.login}" can't be used as a subdomain.` };
  if (RESERVED_USERNAMES.has(username)) return { error: `The name "${username}" is reserved.` };
  const taken = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first();
  if (taken) return { error: `The name "${username}" is already claimed by another GitHub account.` };

  await env.DB.prepare("INSERT INTO users (github_id, username, created_at) VALUES (?, ?, ?)")
    .bind(gh.id, username, Date.now())
    .run();
  return { username };
}

// --- Device flow (agents) ---

export async function deviceStart(env: Env): Promise<Response> {
  const res = await fetch(`${GH}/login/device/code`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": UA },
    body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID }),
  });
  if (!res.ok) return error(502, "GitHub didn't respond. Try again shortly.");
  const d = (await res.json()) as Record<string, unknown>;
  if (typeof d.device_code !== "string") return error(502, `GitHub error: ${d.error ?? "unknown"}`);
  return json({
    message: `Ask the user to open ${d.verification_uri} and enter the code ${d.user_code}. Then poll POST /api/login/poll.`,
    verification_uri: d.verification_uri,
    user_code: d.user_code,
    device_code: d.device_code,
    interval: d.interval,
    expires_in: d.expires_in,
  });
}

export async function devicePoll(req: Request, env: Env): Promise<Response> {
  const body = (await readJson(req)) as { device_code?: unknown } | undefined;
  if (typeof body?.device_code !== "string") return error(400, "Send {\"device_code\": \"...\"}.");

  const res = await fetch(`${GH}/login/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": UA },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      device_code: body.device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }),
  });
  if (!res.ok) return error(502, "GitHub didn't respond. Try again shortly.");
  const d = (await res.json()) as Record<string, unknown>;

  if (d.error === "authorization_pending") return json({ status: "pending", interval: d.interval }, 202);
  if (d.error === "slow_down") return json({ status: "slow_down", interval: d.interval }, 202);
  if (d.error) return error(400, `Login failed: ${d.error}. Start again with POST /api/login.`);
  if (typeof d.access_token !== "string") return error(502, "GitHub returned no token.");

  return finishLogin(env, d.access_token, (username, token) =>
    json({ status: "ok", username, token, your_site: `https://${username}.${env.ROOT_DOMAIN}/` }),
  );
}

async function finishLogin(
  env: Env,
  accessToken: string,
  respond: (username: string, token: string) => Response,
): Promise<Response> {
  // The GitHub token is used once to learn who this is, then dropped. We only keep our own session.
  const gh = await githubUser(accessToken);
  if (!gh) return error(502, "Couldn't read your GitHub profile.");
  const claim = await claimUser(env, gh);
  if ("error" in claim) return error(403, claim.error);
  return respond(claim.username, await createSession(env, claim.username));
}

// --- Web flow (gallery visitors) ---

export function webLogin(env: Env): Response {
  const state = randomToken();
  const url = new URL(`${GH}/login/oauth/authorize`);
  url.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  url.searchParams.set("redirect_uri", `https://${env.ROOT_DOMAIN}/auth/callback`);
  url.searchParams.set("state", state);
  return new Response(null, {
    status: 302,
    headers: {
      location: url.toString(),
      "set-cookie": `${STATE_COOKIE}=${state}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600`,
    },
  });
}

export async function webCallback(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!state || !code || state !== getCookie(req, STATE_COOKIE)) return error(400, "Login expired. Try again.");

  const res = await fetch(`${GH}/login/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": UA },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: `https://${env.ROOT_DOMAIN}/auth/callback`,
    }),
  });
  const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof d.access_token !== "string") return error(400, "GitHub login failed. Try again.");

  return finishLogin(env, d.access_token, (_username, token) => {
    const headers = new Headers({ location: "/" });
    headers.append(
      "set-cookie",
      `${SESSION_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${LIMITS.sessionDays * 86400}`,
    );
    headers.append("set-cookie", `${STATE_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
    return new Response(null, { status: 302, headers });
  });
}

export async function webLogout(req: Request, env: Env): Promise<Response> {
  if (req.headers.get("origin") !== `https://${env.ROOT_DOMAIN}`) return error(403, "Bad origin.");
  const token = getCookie(req, SESSION_COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  return new Response(null, {
    status: 303,
    headers: { location: "/", "set-cookie": `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0` },
  });
}
