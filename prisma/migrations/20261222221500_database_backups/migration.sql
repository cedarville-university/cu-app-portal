-- CreateTable
CREATE TABLE "BackupScheduleChange" (
    "appId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "utcTime" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BackupScheduleChange_pkey" PRIMARY KEY ("appId","key")
);

-- CreateTable
CREATE TABLE "DatabaseBackupSchedule" (
    "configuredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "binding" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "utcTime" TEXT NOT NULL,
    "nextAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DatabaseBackupSchedule_pkey" PRIMARY KEY ("appId")
);

-- CreateTable
CREATE TABLE "DatabaseBackup" (
    "id" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "binding" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "lease" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "failure" TEXT,

    CONSTRAINT "DatabaseBackup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DatabaseArchive" (
    "etag" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "backupId" TEXT NOT NULL,
    "blob" TEXT NOT NULL,
    "snapshotAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "digest" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "postgresVersion" TEXT NOT NULL,
    "extensions" TEXT[],
    "schemaDigest" TEXT NOT NULL,

    CONSTRAINT "DatabaseArchive_pkey" PRIMARY KEY ("backupId")
);

-- CreateIndex
CREATE INDEX "DatabaseBackupSchedule_enabled_nextAt_idx" ON "DatabaseBackupSchedule"("enabled", "nextAt");

-- CreateIndex
CREATE INDEX "DatabaseBackup_status_leaseUntil_idx" ON "DatabaseBackup"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "DatabaseBackup_appId_createdAt_idx" ON "DatabaseBackup"("appId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DatabaseBackup_appId_requestKey_key" ON "DatabaseBackup"("appId", "requestKey");

-- CreateIndex
CREATE UNIQUE INDEX "DatabaseArchive_blob_key" ON "DatabaseArchive"("blob");

-- AddForeignKey
ALTER TABLE "DatabaseArchive" ADD CONSTRAINT "DatabaseArchive_backupId_fkey" FOREIGN KEY ("backupId") REFERENCES "DatabaseBackup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "DatabaseBackup_active" ON "DatabaseBackup" ("appId") WHERE status IN ('QUEUED','RUNNING');
