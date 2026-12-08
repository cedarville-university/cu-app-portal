CREATE TABLE "PortalAccessPolicy" (
  "id" TEXT PRIMARY KEY, "enabled" BOOLEAN NOT NULL DEFAULT false,
  "firstActivatedAt" TIMESTAMP(3), "revision" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "PortalAllowedUser" (
  "entraOid" TEXT PRIMARY KEY, "email" TEXT NOT NULL, "displayName" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'manual', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "PortalAllowedGroup" (
  "groupId" TEXT PRIMARY KEY, "displayName" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "PortalAccessPolicy" ("id") VALUES ('portal');
