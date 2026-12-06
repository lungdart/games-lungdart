import type { User } from "./auth";
import { error, json, readJson } from "./http";
import { isValidUsername } from "./rules";
import clientJs from "./pages/avatar.js.txt";

// An avatar is settings, not art: each game draws it in its own style.
export const HAIR_STYLES = ["short", "long", "spiky", "curly", "ponytail", "bald"] as const;
export const ACCESSORIES = ["none", "cap", "glasses", "cape", "crown", "headband"] as const;
const COLOURS = ["skin", "hair", "shirt", "pants", "shoes"] as const;

export interface Avatar {
  name: string;
  skin: string;
  hair: string;
  hairStyle: (typeof HAIR_STYLES)[number];
  shirt: string;
  pants: string;
  shoes: string;
  accessory: (typeof ACCESSORIES)[number];
}

// Everyone without their own character plays as this one.
export const DEFAULT_AVATAR: Avatar = {
  name: "Rookie",
  skin: "#f2c9a0",
  hair: "#8a5a2b",
  hairStyle: "spiky",
  shirt: "#3b82c4",
  pants: "#3d4a5c",
  shoes: "#2a2a2a",
  accessory: "none",
};

const HEX = /^#[0-9a-f]{6}$/;
// Names end up drawn inside other people's games, so keep them to harmless characters.
const NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,19}$/;

export function validateAvatar(body: unknown): Avatar | string {
  if (!body || typeof body !== "object") return "Body must be a JSON object.";
  const b = body as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!NAME.test(name)) return "name must be 1-20 letters, digits, spaces, hyphens or underscores.";
  const out: Record<string, string> = { name };
  for (const k of COLOURS) {
    const v = typeof b[k] === "string" ? (b[k] as string).toLowerCase() : "";
    if (!HEX.test(v)) return `${k} must be a colour like #3b82c4.`;
    out[k] = v;
  }
  if (!HAIR_STYLES.includes(b.hairStyle as never)) return `hairStyle must be one of: ${HAIR_STYLES.join(", ")}.`;
  if (!ACCESSORIES.includes(b.accessory as never)) return `accessory must be one of: ${ACCESSORIES.join(", ")}.`;
  return { ...out, hairStyle: b.hairStyle, accessory: b.accessory } as unknown as Avatar;
}

async function avatarFor(env: Env, username: string | null) {
  const row = username
    ? await env.DB.prepare("SELECT data FROM avatars WHERE username = ?").bind(username).first<{ data: string }>()
    : null;
  return row ? { ...(JSON.parse(row.data) as Avatar), is_default: false } : { ...DEFAULT_AVATAR, is_default: true };
}

// GET /api/avatar — the current player's character. Games on user subdomains may read this with the
// player's login cookie, so they get the right character even from a direct link. It returns only
// the character: never the username.
export async function playerAvatar(req: Request, env: Env, viewer: User | null): Promise<Response> {
  const headers: Record<string, string> = { vary: "Origin" };
  const origin = req.headers.get("origin");
  const suffix = "." + env.ROOT_DOMAIN;
  if (origin?.startsWith("https://") && origin.endsWith(suffix) && isValidUsername(origin.slice(8, -suffix.length))) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-credentials"] = "true";
  }
  return json(await avatarFor(env, viewer?.username ?? null), 200, headers);
}

// GET /api/avatars/:username — anyone's character, so games can feature other people.
export async function publicAvatar(env: Env, username: string): Promise<Response> {
  return json(await avatarFor(env, username), 200, {
    "access-control-allow-origin": "*",
    "cache-control": "public, max-age=60",
  });
}

// PUT /api/avatar
export async function saveAvatar(req: Request, env: Env, user: User): Promise<Response> {
  if (user.banned) return error(403, "This account is banned.");
  const avatar = validateAvatar(await readJson(req));
  if (typeof avatar === "string") return error(400, avatar);
  await env.DB.prepare(
    `INSERT INTO avatars (username, data, updated_at) VALUES (?, ?, ?)
     ON CONFLICT (username) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
  )
    .bind(user.username, JSON.stringify(avatar), Date.now())
    .run();
  return json({ ...avatar, is_default: false });
}

// GET /avatar.js — the helper games import. The default character and option lists are filled in
// from this file, so there's one source of truth.
export function avatarScript(env: Env): Response {
  const body = clientJs
    .replace("__ROOT__", `https://${env.ROOT_DOMAIN}`)
    .replace("__DEFAULT__", JSON.stringify(DEFAULT_AVATAR))
    .replace("__HAIR_STYLES__", JSON.stringify(HAIR_STYLES))
    .replace("__ACCESSORIES__", JSON.stringify(ACCESSORIES));
  return new Response(body, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}
