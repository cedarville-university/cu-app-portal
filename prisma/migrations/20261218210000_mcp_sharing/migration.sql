CREATE TABLE "McpShare" (
  "appRequestId" TEXT NOT NULL REFERENCES "AppMcpConfiguration"("appRequestId") ON DELETE CASCADE,
  "principalId" TEXT NOT NULL,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('User','Group')),
  "label" TEXT NOT NULL,
  "state" TEXT NOT NULL CHECK ("state" IN ('GRANTING','ACTIVE','REVOKING','REVOKED')),
  "request" TEXT NOT NULL UNIQUE,
  "resourceGrant" TEXT,
  "clientGrant" TEXT,
  PRIMARY KEY ("appRequestId","principalId")
);
CREATE INDEX "McpShare_principalId_idx" ON "McpShare"("principalId");

-- Retain the original view's permissions. Only expose recipients of the leased app.
CREATE OR REPLACE VIEW "PendingMcpEnrollment" AS
SELECT m."appRequestId", m."tenantId", m."endpointUrl", m."applicationObjectId",
       m."applicationClientId", m."servicePrincipalId", m."scopeId", m."chatGptCallback", m."callbackManaged",
       m."enrollmentOperation", m."enrollmentRequest", u."entraOid",
       COALESCE((SELECT jsonb_agg(jsonb_build_object('principalId', s."principalId",'kind',s.kind,
         'state',s.state,'resourceGrant',s."resourceGrant") ORDER BY s."principalId")
         FROM "McpShare" s WHERE s."appRequestId"=a.id AND s.state <> 'REVOKED'),'[]'::jsonb) AS shares,
       target."principalId" AS "targetId",
       (SELECT s."clientGrant" FROM "McpShare" s WHERE s."principalId"=target."principalId"
         AND s."clientGrant" IS NOT NULL AND s.state <> 'REVOKED' LIMIT 1) AS "clientGrant",
       (EXISTS (SELECT 1 FROM "McpShare" s WHERE s."principalId"=target."principalId"
           AND s."appRequestId"<>a.id AND s.state <> 'REVOKED')
        OR EXISTS (SELECT 1 FROM "AppMcpConfiguration" c JOIN "AppRequest" r ON r.id=c."appRequestId"
          JOIN "User" owner ON owner.id=r."userId" WHERE owner."entraOid"=target."principalId"
          AND c."setupStatus" <> 'REMOVED')) AS "clientInUse"
FROM "AppMcpConfiguration" m JOIN "AppRequest" a ON a.id=m."appRequestId"
JOIN "User" u ON u.id=a."userId" JOIN "Template" t ON t.id=a."templateId"
LEFT JOIN "McpShare" target ON target."appRequestId"=a.id AND target.request=m."enrollmentRequest"
WHERE t.slug='mcp-server' AND a."sourceOfTruth"='PORTAL_MANAGED_REPO'
  AND m."leaseToken"=m."enrollmentRequest" AND m."enrollmentResult" IS NULL
  AND m."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') + interval '10 seconds'
  AND a."userId"=m."enrollmentOwner"
  AND m."setupStatus" <> 'REMOVED'
  AND (m."enrollmentOperation" IN ('ASSIGN','REMOVE') OR
    (m."enrollmentOperation"='REVOKE' AND target.state='REVOKING') OR
    ((m."enrollmentOperation"='REGISTER' OR (m."enrollmentOperation"='SHARE' AND target.state='GRANTING'))
     AND a."publishStatus"='SUCCEEDED' AND m."setupStatus"='READY' AND m."probeStatus"='PASSED'
     AND a."publishingSetupStatus"='READY'));

DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='cu_mcp_enrollment') THEN
    GRANT SELECT ("appRequestId",request), UPDATE ("resourceGrant","clientGrant",state)
      ON "McpShare" TO cu_mcp_enrollment;
  END IF;
END $$;
