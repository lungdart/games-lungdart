import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, "migrations")),
          R2_ACCOUNT_ID: "acct",
          GITHUB_CLIENT_ID: "client",
          GITHUB_CLIENT_SECRET: "secret",
          R2_ACCESS_KEY_ID: "AKID",
          R2_SECRET_ACCESS_KEY: "SECRET",
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/apply-migrations.ts"] },
});
