// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { POST } from "./route";
const mocks = vi.hoisted(() => ({
  claim: vi.fn(),
  token: vi.fn(),
  complete: vi.fn(),
}));
vi.mock("@/features/app-directory/config", () => ({
  loadAppDirectoryConfig: () => ({}),
}));
vi.mock("@/features/app-directory/auth", () => ({
  validateAppDirectoryToken: mocks.token,
}));
vi.mock("@/features/database-backups/key-release", () => ({
  claimRelease: mocks.claim,
  completeRelease: mocks.complete,
}));
const request = (payload: object) =>
  POST(
    new Request("https://example.com/api/internal/backup-key", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  );
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
it("requires both identifiers of the configured job and rejects arbitrary fields", async () => {
  vi.stubEnv("BACKUP_KEY_JOB_IDENTITY", "object/app");
  mocks.token
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce({ objectId: "object", clientId: "other" })
    .mockResolvedValueOnce({ objectId: "other", clientId: "app" })
    .mockResolvedValue({ objectId: "object", clientId: "app" });
  for (let i = 0; i < 3; i++)
    expect((await request({ action: "claim" })).status).toBe(403);
  expect((await request({ action: "claim", recipient: "other" })).status).toBe(
    409,
  );
  expect(
    (
      await request({
        action: "complete",
        id: "cm00000000000000000000000",
        wrapped: "plain",
      })
    ).status,
  ).toBe(409);
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(mocks.complete).not.toHaveBeenCalled();
  expect((await request({ action: "claim" })).status).toBe(204);
  expect(mocks.claim).toHaveBeenCalledOnce();
  vi.stubEnv("BACKUP_KEY_JOB_IDENTITY", "");
  expect((await request({ action: "claim" })).status).toBe(403);
});
