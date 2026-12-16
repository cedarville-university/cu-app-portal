import { defineConfig } from "@playwright/test";

const databaseUrl = process.env.DATABASE_URL ?? "postgresql://portal:portal@localhost:5432/portal?schema=public";
const target = new URL(databaseUrl);
if (!["postgres:", "postgresql:"].includes(target.protocol) ||
    !["localhost", "127.0.0.1"].includes(target.hostname) ||
    target.searchParams.has("host") || target.searchParams.has("hostaddr")) {
  throw new Error("Use a loopback PostgreSQL database for browser fixtures.");
}
process.env.DATABASE_URL = databaseUrl;

export default defineConfig({
  testDir: "./e2e",
  testIgnore: "**/portal-access.spec.ts",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: "on-first-retry",
  },
  webServer: {
    command: "npm run dev -- --hostname 127.0.0.1 --port 3000",
    env: {
      DATABASE_URL: databaseUrl,
      AUTH_SECRET: "e2e-secret", E2E_AUTH_BYPASS: "true",
      AUTH_URL: "http://127.0.0.1:3000", PORTAL_APP_URL: "http://127.0.0.1:3000",
      LAUNCH_SHARE_BASE_URL: "", GITHUB_APP_ID: "", GITHUB_APP_PRIVATE_KEY: "",
      GITHUB_APP_INSTALLATION_ID: "", GITHUB_APP_INSTALLATIONS_JSON: "",
    },
    port: 3000,
    reuseExistingServer: false,
  },
});
