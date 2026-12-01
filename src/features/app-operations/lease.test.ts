// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimAppMaintenance, maintenanceAvailableWhere, maintenanceTargetFingerprint } from "./lease";

const app = { id: "app", userId: "owner", updatedAt: new Date(0), publishStatus: "SUCCEEDED", publishingSetupStatus: "READY", repositoryStatus: "READY",
  azureResourceGroup: "rg-apps", azureWebAppName: "app-one", azureDefaultHostName: "app-one.azurewebsites.net",
  primaryPublishUrl: "https://app-one.azurewebsites.net", maintenanceLeaseToken: null, maintenanceLeaseExpiresAt: null, mcpConfiguration: null };
const input = { appId: "app", actorUserId: "owner", ownerUserId: "owner", kind: "RESTART" as const,
  idempotencyKey: "00000000-0000-4000-8000-000000000001", targetFingerprint: maintenanceTargetFingerprint(app) };
function fixture(overrides = {}) {
  const record = { ...app, ...overrides };
  const db = { appRequest: { findUnique: vi.fn().mockResolvedValue(record), findFirst: vi.fn().mockResolvedValue(record), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    appMaintenanceOperation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn(async ({ data }) => ({ ...data, id: "operation", createdAt: new Date(), updatedAt: new Date() })), updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    publishAttempt: { findFirst: vi.fn().mockResolvedValue(null) },
    $queryRaw: vi.fn().mockResolvedValue([{ acquired: true }]), $executeRaw: vi.fn(), $transaction: vi.fn(), };
  Object.assign(db.appMaintenanceOperation, { count: vi.fn().mockResolvedValue(0) });
  db.$transaction.mockImplementation(async callback => callback(db));
  return db;
}

describe("durable maintenance exclusion", () => {
  it("blocks an actual live publishing worker even when the app summary says FAILED", async () => {
    const db = fixture({ publishStatus: "FAILED" }); db.publishAttempt.findFirst.mockResolvedValue({ id: "live-worker" } as never);
    await expect(claimAppMaintenance(input, db as never)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.appRequest.updateMany).not.toHaveBeenCalled();
  });
  it("limits restarts across actors and across an actor's apps", async () => {
    const db = fixture();
    (db.appMaintenanceOperation as unknown as { count: ReturnType<typeof vi.fn> }).count.mockResolvedValue(3);
    await expect(claimAppMaintenance(input, db as never)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(db.appMaintenanceOperation.create).not.toHaveBeenCalled();
  });
  it("claims a durable app operation while holding the existing environment lock", async () => {
    const db = fixture();
    const claim = await claimAppMaintenance(input, db as never);
    expect(claim).toMatchObject({ id: "operation", replayed: false, token: expect.any(String) });
    expect(db.$queryRaw.mock.calls[0][1]).toBe("app-environment:app");
    expect(db.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      id: "app", updatedAt: app.updatedAt, ...maintenanceAvailableWhere(expect.any(Date) as never),
    }), data: expect.objectContaining({ maintenanceLeaseToken: expect.any(String), maintenanceLeaseExpiresAt: expect.any(Date) }) }));
  });
  it.each([
    { publishStatus: "DEPLOYING" }, { publishingSetupStatus: "REPAIRING" },
    { maintenanceLeaseToken: "other", maintenanceLeaseExpiresAt: new Date(Date.now() + 60_000) },
  ])("blocks conflicting active work %j", async overrides => {
    const db = fixture(overrides);
    await expect(claimAppMaintenance(input, db as never)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.appMaintenanceOperation.create).not.toHaveBeenCalled();
  });
  it("does not wait behind an environment mutation", async () => {
    const db = fixture(); db.$queryRaw.mockResolvedValue([{ acquired: false }]);
    await expect(claimAppMaintenance(input, db as never)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.appRequest.updateMany).not.toHaveBeenCalled();
  });
  it("rejects changed targets and atomic claim loss", async () => {
    const db = fixture({ azureWebAppName: "different" });
    await expect(claimAppMaintenance(input, db as never)).rejects.toMatchObject({ code: "CONFLICT" });
    const raced = fixture(); raced.appRequest.updateMany.mockResolvedValue({ count: 0 });
    await expect(claimAppMaintenance(input, raced as never)).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("fences repository identity changes as well as Azure target changes", async () => {
    const db = fixture({ repositoryName: "replacement" });
    await expect(claimAppMaintenance(input, db as never)).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("replays an existing operation without another claim or provider dispatch", async () => {
    const db = fixture(); db.appMaintenanceOperation.findUnique.mockResolvedValue({ id: "old", appRequestId: "app", kind: "RESTART", phase: "UNKNOWN", safeResult: { restartStatus: "UNKNOWN" } } as never);
    expect(await claimAppMaintenance(input, db as never)).toMatchObject({ id: "old", replayed: true });
    expect(db.appRequest.updateMany).not.toHaveBeenCalled();
    expect(db.appMaintenanceOperation.create).not.toHaveBeenCalled();
  });
});
