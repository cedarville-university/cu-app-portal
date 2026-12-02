// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { checkNightlySecurity, workerScanProvider } from "./worker";
import { loadGitHubAppConfig } from "../repositories/config";
import { scanDueRepositories } from "./nightly";

vi.mock("../repositories/github-app", () => ({
  createGitHubAppClient: () => ({ createSourceReadToken: async () => "test-token" }),
}));
vi.mock("../repositories/config", () => ({
  loadGitHubAppConfig: vi.fn(() => ({ allowedOrgs: ["example"] })),
}));
vi.mock("./nightly", async (original) => ({
  ...await original<typeof import("./nightly")>(),
  scanDueRepositories: vi.fn(async () => ({ scanned: 1, unchanged: 0, failed: 0 })),
}));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.clearAllMocks(); });

it("starts scanning at the configured first nightly boundary", async () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NIGHTLY_SECURITY_START_AT", "2026-11-25T07:00:00Z");
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-25T06:59:59Z"));
  expect(await checkNightlySecurity()).toEqual({ scanned: 0, unchanged: 0, failed: 0, partial: 0, empty: 0 });
  expect(loadGitHubAppConfig).not.toHaveBeenCalled();
  expect(scanDueRepositories).not.toHaveBeenCalled();
  vi.setSystemTime(new Date("2026-11-25T07:00:00Z"));
  expect((await checkNightlySecurity()).scanned).toBe(1);
});

it("rejects an invalid first scan time before accessing repositories", async () => {
  vi.stubEnv("NIGHTLY_SECURITY_START_AT", "invalid");
  await expect(checkNightlySecurity()).rejects.toThrow("07:00 UTC");
  expect(scanDueRepositories).not.toHaveBeenCalled();
});

it("recognizes a confirmed empty repository while retaining errors for missing main or denied access", async () => {
  const config = { appId: "1", privateKey: "test", allowedOrgs: ["example"], defaultOrg: "example",
    defaultRepoVisibility: "private" as const, installationIdsByOrg: { example: "1" } };
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ message: "Git Repository is empty." }), { status: 409 }))
    .mockResolvedValueOnce(new Response("{}", { status: 404 }))
    .mockResolvedValueOnce(new Response("{}", { status: 403 }))
    .mockResolvedValueOnce(new Response("{}", { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  const provider = workerScanProvider(config);
  expect(await provider.head("https://github.com/example/empty")).toBeNull();
  for (const name of ["missing", "denied", "other-conflict"]) {
    await expect(provider.head("https://github.com/example/" + name)).rejects.toThrow("Could not read main");
  }
});
