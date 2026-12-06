// Secrets set with `wrangler secret put`; wrangler types doesn't see them.
interface Secrets {
  GITHUB_CLIENT_SECRET: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
}
interface Env extends Secrets {}
declare namespace Cloudflare {
  interface Env extends Secrets {}
}
