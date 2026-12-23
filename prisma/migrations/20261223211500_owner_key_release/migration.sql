CREATE TABLE "BackupKeyRelease" (
  "id" TEXT PRIMARY KEY,
  "browserHash" TEXT NOT NULL UNIQUE,
  "actorId" TEXT NOT NULL,
  "appId" TEXT NOT NULL,
  "backupId" TEXT NOT NULL,
  "digest" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "priorLogin" TEXT,
  "loginId" TEXT UNIQUE,
  "publicKey" TEXT,
  "wrapped" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING'
);
CREATE INDEX "BackupKeyRelease_status_expiresAt_idx" ON "BackupKeyRelease"("status","expiresAt");
CREATE INDEX "BackupKeyRelease_actorId_createdAt_idx" ON "BackupKeyRelease"("actorId","createdAt");
