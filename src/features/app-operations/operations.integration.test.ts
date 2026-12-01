// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { authorizeOwnerApp } from "./authorization";
import { claimAppMaintenance, finishAppMaintenance, assertMaintenanceClaim, maintenanceTargetFingerprint } from "./lease";
import { createEnvironmentLock } from "@/features/env-vars/lock";
import { maintenanceAvailableWhere } from "./state";
import { consumeDatabaseProbe, mintDatabaseProbe, probeTargetFingerprint } from "./probe-auth";

const url = process.env.CU_LAUNCH_PORTAL_TEST_DATABASE_URL;
describe.skipIf(!url)("durable operations against disposable PostgreSQL", () => {
  it("serializes environment/restart claims, fences old writers and consumes capabilities once", async () => {
    const target = new URL(url!);
    if (!["127.0.0.1", "localhost"].includes(target.hostname) || target.pathname !== "/cu_launch_probe_test" || target.searchParams.get("schema") !== "portal_p1_test") throw new Error("Use the isolated portal test schema.");
    const db = new PrismaClient({ datasourceUrl: url }); const id = randomUUID();
    try {
      const user = await db.user.create({ data: { entraOid: id, email: `${id}@example.test`, displayName: "P1 fixture" } });
      const template = await db.template.create({ data: { slug: id, name: "Fixture", description: "Test only", version: "1", status: "DISABLED", inputSchema: {}, hostingOptions: [] } });
      await db.appRequest.create({ data: { id, userId: user.id, templateId: template.id, templateVersion: "1", appName: id, submittedConfig: {}, generationStatus: "PENDING", supportReference: id,
        publishStatus: "SUCCEEDED", publishingSetupStatus: "READY", azureResourceGroup: "rg", azureWebAppName: "app-test", azureDefaultHostName: "app-test.azurewebsites.net" } });
      const authorize = (actor: string, appId: string) => authorizeOwnerApp(actor, appId, db);
      const app = await authorize(user.id, id);
      const input = { appId: id, actorUserId: user.id, ownerUserId: user.id, kind: "RESTART" as const, idempotencyKey: randomUUID(), targetFingerprint: maintenanceTargetFingerprint(app) };
      const lock = createEnvironmentLock(db);
      let unlock!: () => void, entered!: () => void;
      const hold = new Promise<void>(resolve => { unlock = resolve; });
      const locked = new Promise<void>(resolve => { entered = resolve; });
      const environment = lock(id, async () => { entered(); await hold; });
      await locked;
      try { await expect(claimAppMaintenance(input, db)).rejects.toMatchObject({ code: "CONFLICT" }); }
      finally { unlock(); await environment; }
      const claim = await claimAppMaintenance(input, db);
      await expect(lock(id, async () => "mutated")).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await db.appRequest.updateMany({ where: { id, ...maintenanceAvailableWhere() }, data: { publishStatus: "QUEUED" } })).toEqual({ count: 0 });
      await finishAppMaintenance(claim, id, { restartStatus: "RECOVERED" }, false, db);
      expect(await claimAppMaintenance(input, db)).toMatchObject({ replayed: true, record: { safeResult: { restartStatus: "RECOVERED" } } });
      const next = await claimAppMaintenance({ ...input, idempotencyKey: randomUUID() }, db);
      await expect(assertMaintenanceClaim(claim, id, db)).rejects.toMatchObject({ code: "CONFLICT" });
      await finishAppMaintenance(next, id, { restartStatus: "RECOVERED" }, false, db);
      const current = await authorize(user.id, id), probe = mintDatabaseProbe(id, "CONNECTIVITY");
      await db.appDatabaseVerification.create({ data: { id: probe.body.operationId, appRequestId: id, actorUserId: user.id, idempotencyKey: randomUUID(), mode: "CONNECTIVITY",
        capabilityDigest: probe.digest, targetFingerprint: probeTargetFingerprint(current), expiresAt: probe.expiresAt } });
      const results = await Promise.allSettled([consumeDatabaseProbe(probe.body, probe.capability, { db, authorize }), consumeDatabaseProbe(probe.body, probe.capability, { db, authorize })]);
      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
      await db.appRequest.delete({ where: { id } });
      expect(await db.appMaintenanceOperation.findUnique({ where: { id: claim.id } })).not.toBeNull();
    } finally {
      await db.appMaintenanceOperation.deleteMany({ where: { appRequestId: id } });
      await db.appDatabaseVerification.deleteMany({ where: { appRequestId: id } });
      await db.appRequest.deleteMany({ where: { id } }); await db.template.deleteMany({ where: { slug: id } }); await db.user.deleteMany({ where: { entraOid: id } });
      await db.$disconnect();
    }
  });
});
