import { defineConfig } from "@playwright/test";
const databaseUrl = process.env.PORTAL_ACCESS_TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error(
    "Set PORTAL_ACCESS_TEST_DATABASE_URL to the disposable local portal_access_test database.",
  );
const url = new URL(databaseUrl);
if (
  !["localhost", "127.0.0.1"].includes(url.hostname) ||
  url.pathname !== "/portal_access_test"
)
  throw new Error(
    "Only the disposable local portal_access_test database is allowed.",
  );
process.env.PORTAL_ACCESS_E2E_ISOLATED = "true";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "portal-access.spec.ts",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3018",
    viewport: { width: 1280, height: 900 },
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev -- --port 3018 --hostname 127.0.0.1",
    port: 3018,
    reuseExistingServer: false,
    env: {
      DATABASE_URL: databaseUrl,
      AUTH_SECRET: "disposable-access-test-secret",
      E2E_AUTH_BYPASS: "true",
      PORTAL_MCP_ENABLED: "false",
    },
  },
});
