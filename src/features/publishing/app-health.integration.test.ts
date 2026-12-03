// @vitest-environment node
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkAppHealth } from "./app-health";
import { updatePublishingStateAction } from "@/features/admin/publishing-actions";

const context = vi.hoisted(() => ({ actorUserId: "" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/admin/roles", () => ({ requireAdminUserId: async () => context.actorUserId }));
vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { prisma: new PrismaClient({ datasourceUrl: process.env.CU_LAUNCH_HEALTH_REPAIR_TEST_DATABASE_URL }) };
});
import { prisma } from "@/lib/db";

const url = process.env.CU_LAUNCH_HEALTH_REPAIR_TEST_DATABASE_URL;
describe.skipIf(!url)("health observations and repair recovery against PostgreSQL", () => {
  let db: PrismaClient;
  let appId: string;
  let userId: string;
  let templateId: string;
  const reason = "Confirmed the interrupted repair and deployment have stopped.";

  beforeEach(async () => {
    const target = new URL(url!);
    if (!["127.0.0.1", "localhost"].includes(target.hostname)
      || target.pathname !== "/cu_launch_health_repair_test"
      || target.searchParams.get("schema") !== "health_repair_regression") {
      throw new Error("Use the isolated local health/repair regression database.");
    }
    db = prisma;
    appId = randomUUID();
    userId = context.actorUserId = randomUUID();
    templateId = randomUUID();
    await db.user.create({ data: { id: userId, entraOid: appId, email: `${appId}@example.test`, displayName: "Repair regression" } });
    await db.template.create({ data: { id: templateId, slug: appId, name: "Fixture", description: "Test only", version: "1", status: "DISABLED", inputSchema: {}, hostingOptions: [] } });
    await db.appRequest.create({ data: { id: appId, userId, templateId, templateVersion: "1", appName: appId,
      submittedConfig: {}, generationStatus: "SUCCEEDED", supportReference: appId, repositoryStatus: "READY",
      publishStatus: "FAILED", publishingSetupStatus: "REPAIRING", azureWebAppName: "repair-fixture",
      azureDefaultHostName: "repair-fixture.azurewebsites.net", updatedAt: new Date(Date.now() - 31 * 60_000) } });
    await db.publishAttempt.create({ data: { appRequestId: appId, status: "FAILED", stage: "FAILED", githubWorkflowRunId: "123", finishedAt: new Date(0) } });
  });

  afterEach(async () => {
    if (!db) return;
    await db.auditLog.deleteMany({ where: { OR: [{ details: { path: ["appRequestId"], equals: appId } }, { details: { path: ["requestId"], equals: appId } }] } });
    await db.publishAttempt.deleteMany({ where: { appRequestId: appId } });
    await db.appRequest.deleteMany({ where: { id: appId } });
    await db.template.deleteMany({ where: { id: templateId } });
    await db.user.deleteMany({ where: { id: userId } });
  });
  afterAll(async () => { await db?.$disconnect(); });

  function reset() {
    const form = new FormData();
    form.set("operation", "reset-setup");
    form.set("reason", reason);
    form.set("confirmStopped", "on");
    return updatePublishingStateAction(appId, { message: "" }, form);
  }

  it("allows recovery of a stale repair after repeated failed health checks", async () => {
    const before = await db.appRequest.findUniqueOrThrow({ where: { id: appId } });
    const evidence = { health: async () => { throw new Error("App unavailable"); }, workflow: async () => ({ status: "completed", conclusion: "failure" }) };
    expect(await checkAppHealth(appId, userId, evidence)).toBe("checked");
    expect(await checkAppHealth(appId, userId, evidence)).toBe("checked");
    const observed = await db.appRequest.findUniqueOrThrow({ where: { id: appId } });
    expect(observed.healthStatus).toBe("UNHEALTHY");
    expect(observed.healthCheckVersion).toBe(2);
    expect(observed.healthCheckedAt!.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    expect((await reset()).error).not.toBe(true);
    expect((await db.appRequest.findUniqueOrThrow({ where: { id: appId } })).publishingSetupStatus).toBe("NEEDS_REPAIR");
  });

  it.each(["CHECKING", "REPAIRING"] as const)("keeps a recent %s operation protected after a health check", async publishingSetupStatus => {
    await db.appRequest.update({ where: { id: appId }, data: { publishingSetupStatus } });
    await checkAppHealth(appId, userId, { health: async () => { throw new Error("App unavailable"); }, workflow: async () => ({ status: "completed", conclusion: "failure" }) });
    expect((await reset()).error).toBe(true);
    expect((await db.appRequest.findUniqueOrThrow({ where: { id: appId } })).publishingSetupStatus).toBe(publishingSetupStatus);
  });

  it.each(["CHECKING", "REPAIRING"] as const)("preserves the %s claim when an older deployment becomes healthy", async publishingSetupStatus => {
    const claim = await db.appRequest.update({ where: { id: appId }, data: { publishingSetupStatus } });
    const outcome = await checkAppHealth(appId, userId, { health: async () => ({ verifiedAt: new Date() }), workflow: async () => ({ status: "completed", conclusion: "success" }) });
    expect(outcome).toBe("checked");
    expect(await db.appRequest.updateMany({ where: { id: appId, publishingSetupStatus, updatedAt: claim.updatedAt }, data: { publishingSetupStatus: "READY" } })).toEqual({ count: 1 });
    const saved = await db.appRequest.findUniqueOrThrow({ where: { id: appId } });
    expect(saved.healthStatus).toBe("HEALTHY");
    expect(saved.publishStatus).toBe("FAILED");
  });

  it("advances the app version when health verification reconciles a finished deployment", async () => {
    const before = await db.appRequest.update({ where: { id: appId }, data: { publishingSetupStatus: "READY", updatedAt: new Date(0) } });
    expect(await checkAppHealth(appId, userId, { health: async () => ({ verifiedAt: new Date() }), workflow: async () => ({ status: "completed", conclusion: "success" }) })).toBe("recovered");
    const saved = await db.appRequest.findUniqueOrThrow({ where: { id: appId } });
    expect(saved.publishStatus).toBe("SUCCEEDED");
    expect(saved.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
  });

  it("discards a health result collected before a newer setup claim", async () => {
    let claimedAt: Date;
    const result = await checkAppHealth(appId, userId, {
      health: async () => {
        const claim = await db.appRequest.update({ where: { id: appId }, data: { publishingSetupStatus: "CHECKING" } });
        claimedAt = claim.updatedAt;
        return { verifiedAt: new Date() };
      },
      workflow: async () => ({ status: "completed", conclusion: "failure" }),
    });
    expect(result).toBe("superseded");
    const saved = await db.appRequest.findUniqueOrThrow({ where: { id: appId } });
    expect(saved.publishingSetupStatus).toBe("CHECKING");
    expect(saved.updatedAt).toEqual(claimedAt!);
    expect(saved.healthCheckVersion).toBe(0);
  });

  it("uses the health version to discard an older observation while the app timestamp stays fixed", async () => {
    let release!: () => void;
    let started!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { started = resolve; });
    const older = checkAppHealth(appId, userId, {
      health: async () => { started(); await hold; throw new Error("Older failed probe"); },
      workflow: async () => ({ status: "completed", conclusion: "failure" }),
    });
    await ready;
    try {
      expect(await checkAppHealth(appId, userId, { health: async () => ({ verifiedAt: new Date() }), workflow: async () => ({ status: "completed", conclusion: "failure" }) })).toBe("checked");
    } finally { release(); }
    expect(await older).toBe("superseded");
    const saved = await db.appRequest.findUniqueOrThrow({ where: { id: appId } });
    expect(saved.healthStatus).toBe("HEALTHY");
    expect(saved.healthCheckVersion).toBe(1);
  });
});
