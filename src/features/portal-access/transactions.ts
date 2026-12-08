import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { checkPortalAccess, PORTAL_ACCESS_POLICY_ID } from "./service";
import {
  AccessManagementError,
  PortalAccessError,
  type PortalIdentity,
} from "./policy";
export async function lockPortalAccessPolicy(
  tx: Prisma.TransactionClient,
  shared = false,
) {
  const rows = shared
    ? await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "PortalAccessPolicy" WHERE id = ${PORTAL_ACCESS_POLICY_ID} FOR SHARE`
    : await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "PortalAccessPolicy" WHERE id = ${PORTAL_ACCESS_POLICY_ID} FOR UPDATE`;
  if (rows.length !== 1) throw new PortalAccessError("unavailable");
}
export async function assertAccessibleAdminRemains(
  tx: Prisma.TransactionClient,
) {
  const policy = await tx.portalAccessPolicy.findUniqueOrThrow({
    where: { id: PORTAL_ACCESS_POLICY_ID },
  });
  if (!policy.firstActivatedAt) return;
  const [result] = await tx.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*)::bigint AS count FROM "UserRole" r
    JOIN "User" u ON u.id = r."userId"
    JOIN "PortalAllowedUser" a ON a."entraOid" = lower(u."entraOid")
    WHERE r.role = 'ADMIN'`;
  if (!result || result.count < 1n)
    throw new AccessManagementError(
      "At least one admin must remain explicitly allowed. Add another admin to Allowed Users first.",
    );
}
export async function withPortalAdmission<T>(
  identity: PortalIdentity,
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      // Shared admission locks allow concurrent sign-ins, and exclude activation/edits.
      await lockPortalAccessPolicy(tx, true);
      const decision = await checkPortalAccess(identity, tx);
      if (!decision.allowed)
        throw new PortalAccessError(
          decision.reason === "unavailable" ? "unavailable" : "denied",
        );
      return callback(tx);
    },
    { timeout: 20000, maxWait: 10000 },
  );
}

export async function authorizeAccessAdministrator(
  tx: Prisma.TransactionClient,
  actorUserId: string,
) {
  const actor = await tx.user.findUnique({
    where: { id: actorUserId },
    include: { roles: true },
  });
  if (!actor || !actor.roles.some((role) => role.role === "ADMIN"))
    throw new AccessManagementError("Administrator access is required.");
  const decision = await checkPortalAccess(actor, tx);
  if (!decision.allowed)
    throw new PortalAccessError(
      decision.reason === "unavailable" ? "unavailable" : "denied",
    );
}
export async function withAccessAdministration<T>(
  actorUserId: string,
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await lockPortalAccessPolicy(tx);
      await authorizeAccessAdministrator(tx, actorUserId);
      const result = await callback(tx);
      await assertAccessibleAdminRemains(tx);
      await tx.portalAccessPolicy.update({
        where: { id: PORTAL_ACCESS_POLICY_ID },
        data: { revision: { increment: 1 } },
      });
      return result;
    },
    { timeout: 20000, maxWait: 10000 },
  );
}
