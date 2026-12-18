import type { PrismaClient } from "@prisma/client";
import { enroll, type Job } from "./graph";

export async function tick(db: PrismaClient, token: () => Promise<string>, fetchImpl?: typeof fetch) {
  return db.$transaction(
    async (tx) => {
      // Serialize read/modify/write of the approved client's redirect collection
      // across replicas. Reservation is committed independently before Graph I/O.
      const [lock] = await tx.$queryRaw<
        { locked: boolean }[]
      >`SELECT pg_try_advisory_xact_lock(621481711) AS locked`;
      if (!lock?.locked) return false;
      const [job] = await tx.$queryRaw<
        Job[]
      >`SELECT * FROM "PendingMcpEnrollment" ORDER BY "appRequestId" LIMIT 1`;
      if (!job) return false;
      const id = job.appRequestId,
        nonce = job.enrollmentRequest;
      const current = async () => {
        const [now] = await tx.$queryRaw<
          Job[]
        >`SELECT * FROM "PendingMcpEnrollment" WHERE "appRequestId"=${id} AND "enrollmentRequest"=${nonce}`;
        if (
          !now ||
          now.entraOid !== job.entraOid ||
          now.targetId !== job.targetId ||
          now.applicationClientId !== job.applicationClientId ||
          now.applicationObjectId !== job.applicationObjectId ||
          now.scopeId !== job.scopeId || now.endpointUrl !== job.endpointUrl ||
          now.tenantId !== job.tenantId ||
          now.enrollmentOperation !== job.enrollmentOperation ||
          now.chatGptCallback !== job.chatGptCallback ||
          now.servicePrincipalId !== job.servicePrincipalId
        )
          throw new Error("Expired enrollment");
      };
      let verified = false;
      try {
        await enroll(job, {
          current,
          token,
          fetchImpl,
          // Persist provider IDs independently so retries never take ownership of manual grants.
          remember: async (side, grant) => {
            const n = side === "client"
              ? await db.$executeRaw`UPDATE "McpShare" SET "clientGrant"=${grant}
                  WHERE "appRequestId"=${id} AND request=${nonce}`
              : await db.$executeRaw`UPDATE "McpShare" SET "resourceGrant"=${grant}
                  WHERE "appRequestId"=${id} AND request=${nonce}`;
            if (n !== 1) throw new Error("Lost access request");
          },
          reserve: async () => {
            await current();
            const n =
              await db.$executeRaw`UPDATE "AppMcpConfiguration" SET "callbackManaged"=TRUE WHERE "appRequestId"=${id} AND "enrollmentRequest"=${nonce} AND "leaseToken"=${nonce}`;
            if (n !== 1) throw new Error("Lost reservation");
          },
        });
        await current();
        verified = true;
      } catch {
        console.warn("Enrollment could not be verified", { appId: id, operation: job.enrollmentOperation });
      }
      const result = verified ? "VERIFIED" : "FAILED";
      if (verified && (job.enrollmentOperation === "SHARE" || job.enrollmentOperation === "REVOKE")) {
        const state = job.enrollmentOperation === "SHARE" ? "ACTIVE" : "REVOKED";
        const n = await tx.$executeRaw`UPDATE "McpShare" SET state=${state}
          WHERE "appRequestId"=${id} AND request=${nonce}`;
        if (n !== 1) throw new Error("Lost access request");
      }
      if (verified && job.enrollmentOperation === "REGISTER") {
        await tx.$executeRaw`UPDATE "AppMcpConfiguration" SET "callbackRegisteredAt"=CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        WHERE "appRequestId"=${id} AND "leaseToken"=${nonce}`;
      }
      if (
        (verified && job.enrollmentOperation === "REMOVE") ||
        (!verified && job.enrollmentOperation === "REGISTER")
      ) {
        await tx.$executeRaw`UPDATE "AppMcpConfiguration" SET "chatGptCallback"=NULL,"callbackManaged"=FALSE,"callbackRegisteredAt"=NULL
        WHERE "appRequestId"=${id} AND "leaseToken"=${nonce} AND ("callbackManaged"=FALSE OR ${verified})`;
      }
      await tx.$executeRaw`UPDATE "AppMcpConfiguration" SET "enrollmentResult"=${result}
      WHERE "appRequestId"=${id} AND "leaseToken"=${nonce} AND "enrollmentRequest"=${nonce}`;
      console.info("Enrollment receipt", { appId: id, operation: job.enrollmentOperation, result });
      return true;
    },
    { timeout: 40000 },
  );
}
