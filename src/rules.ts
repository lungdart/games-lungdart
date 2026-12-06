export const LIMITS = {
  gamesPerUser: 100,
  bytesPerGame: 5 * 1024 * 1024,
  filesPerGame: 25,
  publishesPerDay: 20,
  titleMax: 80,
  descriptionMax: 500,
  pathMax: 200,
  uploadLinkSeconds: 15 * 60,
  sessionDays: 30,
};

// Subdomains that can never belong to a user.
export const RESERVED_USERNAMES = new Set([
  "www", "api", "admin", "root", "mail", "static", "assets", "cdn", "auth", "login", "status", "help", "support",
]);

// Only these file types can be published. Content-Type comes from this table, never from the uploader.
export const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  wasm: "application/wasm",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
};

export function contentTypeFor(path: string): string | undefined {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return undefined;
  return CONTENT_TYPES[path.slice(dot + 1).toLowerCase()];
}

// A username is one DNS label. GitHub logins already fit, except company-managed accounts, which
// contain underscores; those become hyphens.
const USER_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/;

export function isValidUsername(s: string): boolean {
  return USER_LABEL.test(s);
}

export function usernameFromLogin(login: string): string | null {
  const name = login.toLowerCase().replace(/_/g, "-");
  return USER_LABEL.test(name) ? name : null;
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/; // no leading dot: no "..", no hidden files

export function isValidSlug(s: string): boolean {
  return SLUG.test(s);
}

export interface FileEntry {
  path: string;
  size: number;
}

export interface PublishRequest {
  title: string;
  description: string;
  files: FileEntry[];
}

// Returns the cleaned request, or an error message an agent can act on.
export function validatePublish(body: unknown): PublishRequest | string {
  if (!body || typeof body !== "object") return "Body must be a JSON object.";
  const b = body as Record<string, unknown>;

  const title = typeof b.title === "string" ? b.title.trim() : "";
  if (!title || title.length > LIMITS.titleMax) return `title is required, max ${LIMITS.titleMax} characters.`;

  const description = b.description === undefined ? "" : b.description;
  if (typeof description !== "string" || description.length > LIMITS.descriptionMax)
    return `description must be a string, max ${LIMITS.descriptionMax} characters.`;

  if (!Array.isArray(b.files) || b.files.length === 0) return "files must be a non-empty array of {path, size}.";
  if (b.files.length > LIMITS.filesPerGame) return `Too many files: ${b.files.length} (max ${LIMITS.filesPerGame}).`;

  const seen = new Set<string>();
  const files: FileEntry[] = [];
  let total = 0;
  for (const f of b.files as unknown[]) {
    if (!f || typeof f !== "object") return "Each file must be {path, size}.";
    const { path, size } = f as Record<string, unknown>;
    if (typeof path !== "string" || path.length === 0 || path.length > LIMITS.pathMax)
      return `Invalid path: ${JSON.stringify(path)}.`;
    if (!path.split("/").every((seg) => SEGMENT.test(seg)))
      return `Invalid path "${path}": use letters, digits, ".", "_", "-" and "/" only; no leading dots or empty segments.`;
    if (!contentTypeFor(path))
      return `File type not allowed: "${path}". Allowed: ${Object.keys(CONTENT_TYPES).join(", ")}.`;
    if (seen.has(path)) return `Duplicate path: "${path}".`;
    seen.add(path);
    if (typeof size !== "number" || !Number.isInteger(size) || size < 0)
      return `Invalid size for "${path}": must be a whole number of bytes.`;
    total += size;
    files.push({ path, size });
  }
  if (total > LIMITS.bytesPerGame)
    return `Game is ${total} bytes; the limit is ${LIMITS.bytesPerGame} bytes (5 MB).`;
  if (!seen.has("index.html")) return "files must include index.html at the root.";

  return { title, description, files };
}
