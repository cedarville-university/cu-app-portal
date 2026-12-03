// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { authorizeOwnerApp } from "./authorization";
import { claimAppMaintenance, finishAppMaintenance, assertMaintenanceClaim, maintenanceTargetFingerprint } from "./lease";
import { createEnvironmentLock } from "@/features/env-vars/lock";
import { maintenanceAvailableWhere } from "./state";
import { consumeDatabaseProbe, mintDatabaseProbe, probeTargetFingerprint } from "./probe-auth";
import { withDeletionFence } from "@/features/app-deletion/fence";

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
      const worker = await db.publishAttempt.create({ data: { appRequestId: id, status: "RUNNING", stage: "DEPLOYING", workerLeaseExpiresAt: new Date(0) } });
      let allowWorker!: () => void, workerLocked!: () => void;
      const workerHold = new Promise<void>(resolve => { allowWorker = resolve; }), workerReady = new Promise<void>(resolve => { workerLocked = resolve; });
      const workerTx = db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "AppRequest" WHERE id = ${id} FOR UPDATE`;
        await tx.publishAttempt.update({ where: { id: worker.id }, data: { workerToken: "new-worker", workerLeaseExpiresAt: new Date(Date.now() + 60_000) } });
        workerLocked(); await workerHold;
      });
      await workerReady;
      const competing = claimAppMaintenance(input, db).then(() => "CLAIMED", error => error.code);
      await new Promise(resolve => setTimeout(resolve, 30)); allowWorker(); await workerTx;
      expect(await competing).toBe("CONFLICT");
      await db.publishAttempt.delete({ where: { id: worker.id } });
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
      await expect(withDeletionFence(claim, id, user.id, tx => tx.appRequest.delete({ where: { id } }), db)).rejects.toMatchObject({ code: "CONFLICT" });
      expect(await db.appRequest.findUnique({ where: { id } })).not.toBeNull();
      await finishAppMaintenance(next, id, { restartStatus: "RECOVERED" }, false, db);
      const current = await authorize(user.id, id), probe = mintDatabaseProbe(id, "CONNECTIVITY");
      await db.appDatabaseVerification.create({ data: { id: probe.body.operationId, appRequestId: id, actorUserId: user.id, idempotencyKey: randomUUID(), mode: "CONNECTIVITY",
        capabilityDigest: probe.digest, targetFingerprint: probeTargetFingerprint(current), expiresAt: probe.expiresAt } });
      const results = await Promise.allSettled([consumeDatabaseProbe(probe.body, probe.capability, { db, authorize }), consumeDatabaseProbe(probe.body, probe.capability, { db, authorize })]);
      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
      // The consume starts valid, waits on the shared row, and expires during the wait.
      const delayed = mintDatabaseProbe(id, "CONNECTIVITY");
      await db.appDatabaseVerification.create({ data: { id: delayed.body.operationId, appRequestId: id, actorUserId: user.id, idempotencyKey: randomUUID(), mode: "CONNECTIVITY",
        capabilityDigest: delayed.digest, targetFingerprint: probeTargetFingerprint(current), expiresAt: new Date(Date.now() + 100) } });
      let release!: () => void, enteredLock!: () => void;
      const holdLock = new Promise<void>(resolve => { release = resolve; }), acquired = new Promise<void>(resolve => { enteredLock = resolve; });
      const holder = db.$transaction(async tx => { await tx.$queryRaw`SELECT id FROM "AppRequest" WHERE id = ${id} FOR UPDATE`; enteredLock(); await holdLock; });
      await acquired;
      const pending = consumeDatabaseProbe(delayed.body, delayed.capability, { db, authorize }).then(() => true, () => false);
      await new Promise(resolve => setTimeout(resolve, 150)); release(); await holder;
      expect(await pending).toBe(false);
      const revoked = mintDatabaseProbe(id, "CONNECTIVITY");
      await db.appDatabaseVerification.create({ data: { id: revoked.body.operationId, appRequestId: id, actorUserId: user.id, idempotencyKey: randomUUID(), mode: "CONNECTIVITY",
        capabilityDigest: revoked.digest, targetFingerprint: probeTargetFingerprint(current), expiresAt: revoked.expiresAt } });
      // A revocation committed ahead of consumption must be observed after waiting for the row.
      let releaseChange!: () => void, changed!: () => void;
      const holdChange = new Promise<void>(resolve => { releaseChange = resolve; }), changeReady = new Promise<void>(resolve => { changed = resolve; });
      const change = db.$transaction(async tx => { await tx.appRequest.update({ where: { id }, data: { azureWebAppName: "replacement" } }); changed(); await holdChange; });
      await changeReady;
      const rejected = consumeDatabaseProbe(revoked.body, revoked.capability, { db, authorize }).then(() => false, () => true);
      await new Promise(resolve => setTimeout(resolve, 20)); releaseChange(); await change;
      expect(await rejected).toBe(true);
      const replacementOwner = await db.user.create({ data: { entraOid: `${id}-new-owner`, email: `${id}-new-owner@example.test`, displayName: "Replacement owner" } });
      const transferProbe = mintDatabaseProbe(id, "CONNECTIVITY"), beforeTransfer = await authorize(user.id, id);
      await db.appDatabaseVerification.create({ data: { id: transferProbe.body.operationId, appRequestId: id, actorUserId: user.id, idempotencyKey: randomUUID(), mode: "CONNECTIVITY",
        capabilityDigest: transferProbe.digest, targetFingerprint: probeTargetFingerprint(beforeTransfer), expiresAt: transferProbe.expiresAt } });
      let releaseOwner!: () => void, ownerChanged!: () => void;
      const holdOwner = new Promise<void>(resolve => { releaseOwner = resolve; }), ownerReady = new Promise<void>(resolve => { ownerChanged = resolve; });
      const transfer = db.$transaction(async tx => { await tx.appRequest.update({ where: { id }, data: { userId: replacementOwner.id } }); ownerChanged(); await holdOwner; });
      await ownerReady;
      const deniedOwner = consumeDatabaseProbe(transferProbe.body, transferProbe.capability, { db, authorize }).then(() => false, () => true);
      await new Promise(resolve => setTimeout(resolve, 20)); releaseOwner(); await transfer;
      expect(await deniedOwner).toBe(true);
      await db.appRequest.delete({ where: { id } });
      expect(await db.appMaintenanceOperation.findUnique({ where: { id: claim.id } })).not.toBeNull();
    } finally {
      await db.appMaintenanceOperation.deleteMany({ where: { appRequestId: id } });
      await db.appDatabaseVerification.deleteMany({ where: { appRequestId: id } });
      await db.publishAttempt.deleteMany({ where: { appRequestId: id } });
      await db.appRequest.deleteMany({ where: { id } }); await db.template.deleteMany({ where: { slug: id } }); await db.user.deleteMany({ where: { entraOid: { in: [id, `${id}-new-owner`] } } });
      await db.$disconnect();
    }
  });
});
