// AWS SigV4 query-string presigning. Written by hand (instead of aws4fetch) so we control exactly
// which headers are signed: Content-Length and Content-Type are signed, so an upload link only
// accepts a body of the declared size and type.

const enc = new TextEncoder();

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(data: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

// RFC 3986 encoding as SigV4 requires: everything but A-Z a-z 0-9 - _ . ~
export function uriEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

export interface PresignInput {
  method: string;
  host: string;
  path: string; // already-encoded absolute path, e.g. /bucket/games/fin/x/index.html
  headers?: Record<string, string>; // signed in addition to host
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
  expires: number; // seconds
  date?: Date;
}

export async function presign(p: PresignInput): Promise<string> {
  const d = p.date ?? new Date();
  const amzDate = d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${p.region}/${p.service}/aws4_request`;

  const headers: Record<string, string> = { host: p.host };
  for (const [k, v] of Object.entries(p.headers ?? {})) headers[k.toLowerCase()] = String(v).trim();
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");

  const query: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${p.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(p.expires),
    "X-Amz-SignedHeaders": signedHeaders,
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(query[k])}`)
    .join("&");

  const canonicalRequest = [
    p.method,
    p.path,
    canonicalQuery,
    names.map((n) => `${n}:${headers[n]}\n`).join(""),
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");

  let key: ArrayBuffer = await hmac(enc.encode("AWS4" + p.secretAccessKey), day);
  key = await hmac(key, p.region);
  key = await hmac(key, p.service);
  key = await hmac(key, "aws4_request");
  const signature = hex(await hmac(key, stringToSign));

  return `https://${p.host}${p.path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function encodeKeyPath(key: string): string {
  return key.split("/").map(uriEncode).join("/");
}
