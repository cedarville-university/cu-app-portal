CREATE TABLE "AppDatabaseVerification" (
  "id" TEXT NOT NULL,
  "appRequestId" TEXT NOT NULL,
  "actorUserId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "targetFingerprint" TEXT NOT NULL,
  "deploymentIdentity" TEXT,
  "capabilityDigest" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "phase" TEXT NOT NULL DEFAULT 'STARTED',
  "safeResult" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "AppDatabaseVerification_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AppDatabaseVerification_actorUserId_idempotencyKey_key" ON "AppDatabaseVerification"("actorUserId", "idempotencyKey");
CREATE INDEX "AppDatabaseVerification_appRequestId_createdAt_idx" ON "AppDatabaseVerification"("appRequestId", "createdAt");
