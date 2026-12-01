import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { authorizeOwnerApp } from "@/features/app-operations/authorization";
import { assertMaintenanceClaim, type MaintenanceClaim } from "@/features/app-operations/lease";

export async function withDeletionFence<T>(claim: MaintenanceClaim, appId: string, actorUserId: string, execute: (tx: Prisma.TransactionClient) => Promise<T>, db = prisma) {
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "AppRequest" WHERE id = ${appId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "UserRole" WHERE "userId" = ${actorUserId} FOR UPDATE`;
    await authorizeOwnerApp(actorUserId, appId, tx);
    await assertMaintenanceClaim(claim, appId, tx);
    // Only local database work here. Ownership/target and replacement claims
    // cannot change until finalization commits; provider I/O belongs outside.
    return execute(tx);
  }, { timeout: 10_000, isolationLevel: "ReadCommitted" });
}
