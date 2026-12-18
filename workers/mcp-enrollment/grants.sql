-- Run as database owner. Grant this group to a dedicated login with no other roles.
CREATE ROLE cu_mcp_enrollment NOLOGIN;
GRANT USAGE ON SCHEMA public TO cu_mcp_enrollment;
GRANT SELECT ON "PendingMcpEnrollment" TO cu_mcp_enrollment;
GRANT SELECT ("appRequestId","enrollmentRequest","leaseToken","callbackManaged"),
      UPDATE ("callbackManaged","callbackRegisteredAt","chatGptCallback","enrollmentResult")
ON "AppMcpConfiguration" TO cu_mcp_enrollment;
GRANT SELECT ("appRequestId",request), UPDATE ("resourceGrant","clientGrant",state)
ON "McpShare" TO cu_mcp_enrollment;
