CREATE TABLE "DirectoryLookupEvent" (
  "id" TEXT NOT NULL,
  "appId" TEXT NOT NULL,
  "appReportedActorTenantId" UUID NOT NULL,
  "appReportedActorObjectId" UUID NOT NULL,
  "workloadObjectId" UUID NOT NULL,
  "kind" VARCHAR(8) NOT NULL,
  "outcome" VARCHAR(40) NOT NULL DEFAULT 'PENDING',
  "resultCount" INTEGER NOT NULL DEFAULT 0,
  "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMPTZ(3),
  CONSTRAINT "DirectoryLookupEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DirectoryLookupEvent_kind_check" CHECK ("kind" IN ('user', 'group')),
  CONSTRAINT "DirectoryLookupEvent_count_check" CHECK ("resultCount" BETWEEN 0 AND 25),
  CONSTRAINT "DirectoryLookupEvent_appId_fkey" FOREIGN KEY ("appId") REFERENCES "AppRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "DirectoryLookupEvent_appId_startedAt_idx" ON "DirectoryLookupEvent"("appId", "startedAt");
