// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { consumeDatabaseProbe, mintDatabaseProbe, probeTargetFingerprint } from "./probe-auth";
const app = { id: "app", userId: "owner", azureResourceGroup: "rg", azureWebAppName: "app-one", azureDefaultHostName: "app-one.azurewebsites.net", primaryPublishUrl: "https://app-one.azurewebsites.net", publishAttempts: [{ id: "attempt", githubWorkflowRunId: "123" }], lastPublishedAt: new Date(0), publishStatus: "SUCCEEDED", publishingSetupStatus: "READY" };
function fixture() {
  const request = mintDatabaseProbe("app", "CONNECTIVITY");
  const operation = { id: request.body.operationId, appRequestId: "app", actorUserId: "owner", targetFingerprint: probeTargetFingerprint(app as never),
    capabilityDigest: request.digest, expiresAt: new Date(Date.now() + 60_000), consumedAt: null, phase: "STARTED" };
  const db = { appDatabaseVerification: { findUnique: vi.fn().mockResolvedValue(operation), updateMany: vi.fn().mockResolvedValue({ count: 1 }) }, $queryRaw: vi.fn(async (sql: TemplateStringsArray) => sql.join("").includes('UPDATE "AppDatabaseVerification"') && operation.expiresAt > new Date() ? [{ id: operation.id }] : []), $transaction: vi.fn() };
  db.$transaction.mockImplementation(async fn => fn(db));
  return { request, operation, db, authorize: vi.fn().mockResolvedValue(app) };
}
describe("single-use database probe capability", () => {
  it("denies an expired capability after slow authorization", async () => {
    const f = fixture(); f.authorize.mockImplementation(async () => { f.operation.expiresAt = new Date(0); return app; });
    await expect(consumeDatabaseProbe(f.request.body, f.request.capability, { db: f.db, authorize: f.authorize } as never)).rejects.toThrow();
  });
  it("consumes only an exact current app-bound request", async () => {
    const f = fixture();
    expect(await consumeDatabaseProbe(f.request.body, f.request.capability, { db: f.db, authorize: f.authorize } as never)).toEqual(f.request.body);
    expect(f.db.$queryRaw.mock.calls.some(([sql]) => sql.join("").includes('"expiresAt" > clock_timestamp()'))).toBe(true);
  });
  it.each(["cross-app", "changed-mode", "expired", "replayed", "revoked", "target-drift", "bad-token"])("rejects %s before authorization to SQL", async reason => {
    const f = fixture(); const body = { ...f.request.body }; let token = f.request.capability;
    if (reason === "cross-app") body.appId = "foreign";
    if (reason === "changed-mode") body.mode = "SYNTHETIC_PERSISTENCE";
    if (reason === "expired") f.operation.expiresAt = new Date(0);
    if (reason === "replayed") f.db.$queryRaw.mockResolvedValue([]);
    if (reason === "revoked") f.authorize.mockRejectedValue(new Error("denied"));
    if (reason === "target-drift") f.authorize.mockResolvedValue({ ...app, azureWebAppName: "other" });
    if (reason === "bad-token") token = "x".repeat(43);
    await expect(consumeDatabaseProbe(body, token, { db: f.db, authorize: f.authorize } as never)).rejects.toThrow();
  });
});
