import type { Prisma } from "@prisma/client";
import { checkPortalAccess } from "@/features/portal-access/service";
import { PortalApiError } from "@/features/portal-api/errors";

type Db = Prisma.TransactionClient;

export async function requireBackupAdmin(db: Db, adminId: string) {
  const admin = await db.user.findFirst({
    where: { id: adminId, roles: { some: { role: "ADMIN" } } },
    select: { email: true, entraOid: true },
  });
  if (!admin || !(await checkPortalAccess(admin, db)).allowed)
    throw new PortalApiError(
      "FORBIDDEN",
      "Current portal administrator access is required.",
    );
}

// The worker and owner history use actorId as the archive owner. A separate
// namespace identifies the authorizing admin for rechecks and retry isolation.
export function adminRequestPrefix(adminId: string) {
  return "admin:" + adminId + ":";
}

export async function checkPendingAdminBackup(
  db: Db,
  appId: string,
  ownerId: string,
) {
  const pending = await db.databaseBackup.findFirst({
    where: {
      appId,
      actorId: ownerId,
      trigger: "ADMIN",
      status: { in: ["QUEUED", "RUNNING"] },
    },
    select: { requestKey: true },
  });
  if (!pending) return;
  const match = /^admin:([a-zA-Z0-9_-]{1,128}):[0-9a-f-]{36}$/i.exec(
    pending.requestKey,
  );
  if (!match) throw new Error("Invalid backup authorization");
  await requireBackupAdmin(db, match[1]);
}
