ALTER TABLE "AppRequest" ADD COLUMN "maintenanceLeaseToken" TEXT,
  ADD COLUMN "maintenanceLeaseExpiresAt" TIMESTAMP(3);

CREATE TABLE "AppMaintenanceOperation" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "appRequestId" TEXT NOT NULL,
  "ownerUserId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "targetFingerprint" TEXT NOT NULL,
  "phase" TEXT NOT NULL DEFAULT 'CLAIMED',
  "leaseToken" TEXT NOT NULL,
  "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
  "dispatchStartedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "safeResult" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "AppMaintenanceOperation_actorUserId_kind_idempotencyKey_key" ON "AppMaintenanceOperation"("actorUserId", "kind", "idempotencyKey");
CREATE INDEX "AppMaintenanceOperation_appRequestId_createdAt_idx" ON "AppMaintenanceOperation"("appRequestId", "createdAt");
CREATE INDEX "AppMaintenanceOperation_phase_leaseExpiresAt_idx" ON "AppMaintenanceOperation"("phase", "leaseExpiresAt");
