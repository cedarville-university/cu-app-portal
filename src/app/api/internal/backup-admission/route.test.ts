// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "./route";
const fixture = vi.hoisted(() => ({
  verify: vi.fn(),
  findFirst: vi.fn(),
  decision: vi.fn(),
}));
vi.mock("@/features/app-directory/config", () => ({
  loadAppDirectoryConfig: () => ({}),
}));
vi.mock("@/features/app-directory/auth", () => ({
  validateAppDirectoryToken: fixture.verify,
}));
vi.mock("@/lib/db", () => ({
  prisma: { appRequest: { findFirst: fixture.findFirst } },
}));
vi.mock("@/features/portal-access/service", () => ({
  checkPortalAccess: fixture.decision,
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
const check = () =>
  POST(
    new Request("https://portal.invalid/api/internal/backup-admission", {
      method: "POST",
      body: JSON.stringify({ appId: "app", actorId: "actor" }),
    }),
  );
it("rejects unauthenticated, non-worker and mismatched identities before database lookup", async () => {
  vi.stubEnv("BACKUP_JOB_IDENTITIES", "worker/client");
  fixture.verify
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce({ objectId: "worker", clientId: "other" })
    .mockResolvedValueOnce({ objectId: "other", clientId: "client" });
  for (let i = 0; i < 3; i++) expect((await check()).status).toBe(403);
  expect(fixture.findFirst).not.toHaveBeenCalled();
});
it("checks the current owner and admission without returning directory information", async () => {
  vi.stubEnv("BACKUP_JOB_IDENTITIES", "worker/client");
  fixture.verify.mockResolvedValue({ objectId: "worker", clientId: "client" });
  fixture.findFirst.mockResolvedValueOnce(null).mockResolvedValue({ user: {} });
  fixture.decision
    .mockResolvedValueOnce({ allowed: false, reason: "denied" })
    .mockResolvedValueOnce({ allowed: false, reason: "unavailable" })
    .mockResolvedValueOnce({ allowed: true });
  for (const status of [404, 404, 503, 204])
    expect((await check()).status).toBe(status);
  expect(fixture.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: "app", userId: "actor", publishStatus: { not: "DELETED" } },
    }),
  );
});
