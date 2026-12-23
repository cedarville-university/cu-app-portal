// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "./route";
const mock = vi.hoisted(() => ({
  session: vi.fn(),
  confirm: vi.fn(),
  collect: vi.fn(),
  lookup: vi.fn(),
  audit: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/auth/session", () => ({ getServerSession: mock.session }));
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { create: mock.audit } } }));
vi.mock("@/features/database-backups/key-release", () => ({
  browserRelease: mock.lookup,
  confirmRelease: mock.confirm,
  collectRelease: mock.collect,
  releaseCookie: "cookie",
}));
afterEach(() => vi.unstubAllEnvs());
it("requires exact origin, active owner, a bound request and explicit consent", async () => {
  const portal = "https://launch.cedarville.edu";
  vi.stubEnv("PORTAL_APP_URL", portal);
  vi.stubEnv("BACKUP_KEY_JOB_IDENTITY", "object/app");
  const body = { action: "confirm", publicKey: "public", confirmed: true };
  const post = (data: object, origin = portal) =>
    POST(
      new NextRequest(portal + "/download/app/backups/backup/key/release", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(data),
      }),
      { params: Promise.resolve({ requestId: "app", backupId: "backup" }) },
    );
  expect((await post(body, "https://evil.invalid")).status).toBe(404);
  expect(mock.session).not.toHaveBeenCalled();
  expect((await post(body)).status).toBe(404);
  mock.session.mockResolvedValue({ user: { id: "owner", entraOid: "oid" } });
  expect((await post(body)).status).toBe(404);
  mock.lookup.mockResolvedValue({ id: "challenge" });
  expect((await post({ ...body, confirmed: false })).status).toBe(404);
  expect((await post({ ...body, key: "unexpected" })).status).toBe(404);
  expect(mock.confirm).not.toHaveBeenCalled();
  expect((await post(body)).status).toBe(202);
  expect(mock.confirm).toHaveBeenCalledOnce();
  const response = await post({ action: "collect" });
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.status).toBe(202);
});
