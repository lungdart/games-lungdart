import agentsMd from "./pages/agents.md";
import galleryHtml from "./pages/index.html";
import {
  anyUser, apiLogout, apiLogoutAll, bearerUser, deviceStart, devicePoll, webCallback, webLogin, webLogout, webLogoutAll,
} from "./auth";
import { avatarScript, playerAvatar, publicAvatar, saveAvatar } from "./avatar";
import { apiGames, apiMe, favourite, userPage } from "./gallery";
import { error, html, notFound } from "./http";
import { done, publish, remove } from "./publish";
import { isValidUsername } from "./rules";
import { serveGameFile } from "./serve";

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    const host = url.hostname.toLowerCase();

    if (host === env.ROOT_DOMAIN) return root(req, env, ctx, url);

    const suffix = "." + env.ROOT_DOMAIN;
    if (host.endsWith(suffix)) {
      const username = host.slice(0, -suffix.length);
      if (!isValidUsername(username)) return notFound();
      if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
      if (url.pathname === "/") return userPage(env, username);
      return serveGameFile(req, env, ctx, username, url.pathname);
    }
    return notFound();
  },
} satisfies ExportedHandler<Env>;

async function root(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const { pathname: p } = url;
  const m = req.method;

  if (m === "GET" && p === "/") return html(galleryHtml);
  if (m === "GET" && p === "/agents.md")
    return new Response(agentsMd, { headers: { "content-type": "text/markdown; charset=utf-8" } });
  if (m === "GET" && p === "/avatar.js") return avatarScript(env);
  if (m === "GET" && p === "/login") return webLogin(env);
  if (m === "GET" && p === "/auth/callback") return webCallback(req, env);
  if (m === "POST" && p === "/logout") return webLogout(req, env);
  if (m === "POST" && p === "/logout/all") return webLogoutAll(req, env);

  if (!p.startsWith("/api/")) return notFound();

  if (m === "POST" && p === "/api/login") return deviceStart(env);
  if (m === "POST" && p === "/api/login/poll") return devicePoll(req, env);
  if (m === "POST" && p === "/api/logout") return apiLogout(req, env);
  if (m === "POST" && p === "/api/logout/all") return apiLogoutAll(req, env);
  if (m === "GET" && p === "/api/games") return apiGames(env, ctx, await anyUser(req, env));

  if (p === "/api/me" && m === "GET") {
    const user = await anyUser(req, env);
    return user ? apiMe(env, user) : error(401, "Log in first: POST /api/login.");
  }

  if (p === "/api/avatar" && m === "GET") return playerAvatar(req, env, await anyUser(req, env));
  if (p === "/api/avatar" && m === "PUT") {
    const user = await anyUser(req, env);
    return user ? saveAvatar(req, env, user) : error(401, "Log in to make a character.");
  }
  const av = /^\/api\/avatars\/([a-z0-9-]+)$/.exec(p);
  if (av && m === "GET") return publicAvatar(env, av[1]);

  let r = /^\/api\/favourites\/([a-z0-9-]+)\/([a-z0-9-]+)$/.exec(p);
  if (r && (m === "PUT" || m === "DELETE")) {
    const user = await anyUser(req, env);
    if (!user) return error(401, "Log in to favourite games.");
    return favourite(env, user, r[1], r[2], m === "PUT");
  }

  // Publishing is bearer-token only: a game page can't drive it with a visitor's cookie.
  r = /^\/api\/games\/([^/]+)(\/done)?$/.exec(p);
  if (r) {
    const user = await bearerUser(req, env);
    if (!user) return error(401, "Send Authorization: Bearer <token>. Get a token with POST /api/login.");
    const slug = r[1];
    if (!r[2] && m === "PUT") return publish(req, env, user, slug);
    if (!r[2] && m === "DELETE") return remove(env, user, slug);
    if (r[2] && m === "POST") return done(env, user, slug);
    return error(405, "Method not allowed.");
  }

  return error(404, "Unknown API route. See /agents.md.");
}
