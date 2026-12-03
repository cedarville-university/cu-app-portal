import { createHash, randomUUID } from "node:crypto";
import type { Prisma, PrismaClient, AppMaintenanceOperation } from "@prisma/client";
import { prisma } from "@/lib/db";
import { PortalApiError } from "@/features/portal-api/errors";
import { stableJsonValue } from "@/features/portal-api/stable-json";
import { hasActiveMaintenance, maintenanceAvailableWhere } from "./state";
export { hasActiveMaintenance, maintenanceAvailableWhere } from "./state";

export const APP_MAINTENANCE_LEASE_MS = 180_000;
type MaintenanceDb = Pick<PrismaClient, "$transaction" | "appRequest" | "appMaintenanceOperation">;
export type MaintenanceClaim = { id: string; token: string; expiresAt: Date; replayed: boolean; record: AppMaintenanceOperation };

export function maintenanceTargetFingerprint(app: { id: string; userId: string; azureResourceGroup: string | null; azureWebAppName: string | null; azureDefaultHostName: string | null; primaryPublishUrl: string | null;
  repositoryOwner?: string | null; repositoryName?: string | null; repositoryDefaultBranch?: string | null; azureDatabaseName?: string | null;
  azurePostgresServer?: string | null; azureKeyVaultName?: string | null; azureManagedIdentityName?: string | null }) {
  return createHash("sha256").update(JSON.stringify([app.id, app.userId, app.azureResourceGroup,
    app.azureWebAppName, app.azureDefaultHostName, app.primaryPublishUrl, app.repositoryOwner, app.repositoryName, app.repositoryDefaultBranch,
    app.azureDatabaseName, app.azurePostgresServer, app.azureKeyVaultName, app.azureManagedIdentityName])).digest("hex");
}

export async function claimAppMaintenance(input: { appId: string; actorUserId: string; ownerUserId: string;
  kind: "RESTART" | "DELETE"; idempotencyKey: string; targetFingerprint: string }, db: MaintenanceDb = prisma): Promise<MaintenanceClaim> {
  return db.$transaction(async tx => {
    const existing = await tx.appMaintenanceOperation.findUnique({ where: { actorUserId_kind_idempotencyKey: {
      actorUserId: input.actorUserId, kind: input.kind, idempotencyKey: input.idempotencyKey } } });
    if (existing) {
      if (existing.appRequestId !== input.appId) throw new PortalApiError("CONFLICT", "This operation key belongs to another app.");
      return { id: existing.id, token: existing.leaseToken, expiresAt: existing.leaseExpiresAt, replayed: true, record: existing };
    }
    const lock = await tx.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`app-environment:${input.appId}`}, 0)) AS acquired`;
    if (!lock[0]?.acquired) throw new PortalApiError("CONFLICT", "An environment change is in progress. Check the app before trying again.");
    await tx.$queryRaw`SELECT id FROM "AppRequest" WHERE id = ${input.appId} FOR UPDATE`;
    const app = await tx.appRequest.findUnique({ where: { id: input.appId }, include: { mcpConfiguration: true } });
    if (!app) throw new PortalApiError("NOT_FOUND", "App not found.");
    const now = new Date();
    const liveWorker = await tx.publishAttempt.findFirst({ where: { appRequestId: input.appId, status: { in: ["QUEUED", "RUNNING"] },
      OR: [{ status: "QUEUED" }, { workerLeaseExpiresAt: { gt: now } }] }, select: { id: true } });
    if (liveWorker) throw new PortalApiError("CONFLICT", "A publishing worker is active. Inspect publishing status before maintenance.");
    if (input.kind === "RESTART") {
      const since = new Date(now.getTime() - 3_600_000);
      // The app row serializes per-app claims; this lock also covers the actor's other apps.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`app-restart-actor:${input.actorUserId}`}, 0))`;
      const [appCount, actorCount] = await Promise.all([
        tx.appMaintenanceOperation.count({ where: { appRequestId: app.id, kind: "RESTART", createdAt: { gte: since } } }),
        tx.appMaintenanceOperation.count({ where: { actorUserId: input.actorUserId, kind: "RESTART", createdAt: { gte: since } } }),
      ]);
      if (appCount >= 3 || actorCount >= 3) throw new PortalApiError("RATE_LIMITED", "Three restarts per app and actor per hour are allowed. Inspect diagnostics before trying later.", 3600);
    }
    if (app.userId !== input.ownerUserId || maintenanceTargetFingerprint(app) !== input.targetFingerprint)
      throw new PortalApiError("CONFLICT", "The app target changed. Read current app state before a new operation.");
    if (hasActiveMaintenance(app, now) || ["QUEUED", "PROVISIONING", "DEPLOYING"].includes(app.publishStatus)
      || ["CHECKING", "REPAIRING"].includes(app.publishingSetupStatus)
      || app.mcpConfiguration?.leaseExpiresAt && app.mcpConfiguration.leaseExpiresAt > now)
      throw new PortalApiError("CONFLICT", "App publishing, setup or maintenance is active. Inspect current status first.");
    const token = randomUUID(), expiresAt = new Date(now.getTime() + APP_MAINTENANCE_LEASE_MS);
    const changed = await tx.appRequest.updateMany({ where: { id: app.id, userId: app.userId, updatedAt: app.updatedAt,
      publishStatus: app.publishStatus, publishingSetupStatus: app.publishingSetupStatus, ...maintenanceAvailableWhere(now) },
      data: { maintenanceLeaseToken: token, maintenanceLeaseExpiresAt: expiresAt } });
    if (changed.count !== 1) throw new PortalApiError("CONFLICT", "The app changed while claiming maintenance.");
    const record = await tx.appMaintenanceOperation.create({ data: { appRequestId: app.id, actorUserId: input.actorUserId,
      ownerUserId: app.userId, kind: input.kind, idempotencyKey: input.idempotencyKey,
      targetFingerprint: input.targetFingerprint, phase: "CLAIMED", leaseToken: token, leaseExpiresAt: expiresAt } });
    return { id: record.id, token, expiresAt, replayed: false, record };
  // The shared row/advisory locks provide serialization. READ COMMITTED makes
  // worker/actor reads after a lock wait see the operation that just completed.
  }, { maxWait: 5_000, timeout: 10_000, isolationLevel: "ReadCommitted" });
}

export async function assertMaintenanceClaim(claim: MaintenanceClaim, appId: string, db: Pick<PrismaClient, "appRequest" | "appMaintenanceOperation"> = prisma) {
  const now = new Date();
  const [operation, app] = await Promise.all([
    db.appMaintenanceOperation.findFirst({ where: { id: claim.id, leaseToken: claim.token, leaseExpiresAt: { gt: now }, phase: { in: ["CLAIMED", "DISPATCHING", "ACCEPTED"] } } }),
    db.appRequest.findFirst({ where: { id: appId, maintenanceLeaseToken: claim.token, maintenanceLeaseExpiresAt: { gt: now } } }),
  ]);
  if (!operation || !app || maintenanceTargetFingerprint(app) !== operation.targetFingerprint)
    throw new PortalApiError("CONFLICT", "This maintenance operation no longer owns the app target.");
}

export async function markMaintenanceDispatch(claim: MaintenanceClaim, db: MaintenanceDb = prisma) {
  const changed = await db.appMaintenanceOperation.updateMany({ where: { id: claim.id, leaseToken: claim.token, phase: "CLAIMED", leaseExpiresAt: { gt: new Date() } },
    data: { phase: "DISPATCHING", dispatchStartedAt: new Date() } });
  if (changed.count !== 1) throw new PortalApiError("CONFLICT", "The maintenance dispatch is no longer current.");
}

export async function finishAppMaintenance(claim: MaintenanceClaim, appId: string, safeResult: Record<string, unknown>, retainLease = false, db: MaintenanceDb = prisma) {
  const result = stableJsonValue(safeResult) as Prisma.InputJsonValue;
  await db.$transaction(async tx => {
    const saved = await tx.appMaintenanceOperation.updateMany({ where: { id: claim.id, leaseToken: claim.token, phase: { in: ["CLAIMED", "DISPATCHING", "ACCEPTED"] } },
      data: { phase: retainLease ? "UNKNOWN" : "COMPLETED", safeResult: result, finishedAt: new Date() } });
    if (saved.count !== 1) throw new PortalApiError("CONFLICT", "The maintenance result is no longer current.");
    if (!retainLease) await tx.appRequest.updateMany({ where: { id: appId, maintenanceLeaseToken: claim.token },
      data: { maintenanceLeaseToken: null, maintenanceLeaseExpiresAt: null } });
  });
}
