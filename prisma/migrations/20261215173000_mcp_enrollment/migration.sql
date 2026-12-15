ALTER TABLE "AppMcpConfiguration"
  ADD COLUMN "enrollmentRequest" TEXT,
  ADD COLUMN "enrollmentOperation" TEXT,
  ADD COLUMN "enrollmentOwner" TEXT,
  ADD COLUMN "enrollmentResult" TEXT,
  ADD COLUMN "chatGptCallback" TEXT,
  ADD COLUMN "callbackManaged" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "callbackRegisteredAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "AppMcpConfiguration_chatGptCallback_key" ON "AppMcpConfiguration"("chatGptCallback");

-- The isolated worker can see only active enrollment requests. Its database
-- role gets SELECT on this view and column-level access to publish receipts.
CREATE VIEW "PendingMcpEnrollment" AS
SELECT m."appRequestId", m."tenantId", m."endpointUrl", m."applicationObjectId",
       m."applicationClientId", m."servicePrincipalId", m."scopeId", m."chatGptCallback", m."callbackManaged",
       m."enrollmentOperation", m."enrollmentRequest", u."entraOid"
FROM "AppMcpConfiguration" m JOIN "AppRequest" a ON a.id=m."appRequestId"
JOIN "User" u ON u.id=a."userId" JOIN "Template" t ON t.id=a."templateId"
WHERE t.slug='mcp-server' AND a."sourceOfTruth"='PORTAL_MANAGED_REPO'
  AND m."leaseToken"=m."enrollmentRequest" AND m."enrollmentResult" IS NULL
  AND m."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '10 seconds'
  AND a."userId"=m."enrollmentOwner"
  AND m."setupStatus" <> 'REMOVED'
  AND (m."enrollmentOperation" IN ('ASSIGN','REMOVE') OR
    (m."enrollmentOperation"='REGISTER' AND a."publishStatus"='SUCCEEDED'
     AND m."setupStatus"='READY' AND m."probeStatus"='PASSED'
     AND a."publishingSetupStatus"='READY'));
