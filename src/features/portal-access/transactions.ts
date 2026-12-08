import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  checkPortalAccessWithEvidence,
  PORTAL_ACCESS_POLICY_ID,
  type MembershipEvidence,
  type EvidenceDecision,
} from "./service";
import { getPortalDirectory } from "@/features/directory/runtime";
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
type Attempt<T> = { refresh: true } | { refresh: false; value: T };
async function withFreshEvidence<T>(
  identity: PortalIdentity,
  attempt: (evidence?: MembershipEvidence) => Promise<Attempt<T>>,
): Promise<T> {
  let evidence: MembershipEvidence | undefined;
  for (let retry = 0; retry < 3; retry++) {
    const result = await attempt(evidence);
    if (!result.refresh) return result.value;
    // The transaction has ended: no connection or policy lock is held here.
    try {
      evidence = await getPortalDirectory().getUserMembershipEvidence(
        identity.entraOid,
      );
    } catch {
      throw new PortalAccessError("unavailable");
    }
  }
  throw new PortalAccessError("unavailable");
}
function requireAllowed(decision: EvidenceDecision) {
  if (!decision.allowed)
    throw new PortalAccessError(
      decision.reason === "denied" ? "denied" : "unavailable",
    );
}
export async function withPortalAdmission<T>(
  identity: PortalIdentity,
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return withFreshEvidence<T>(identity, (evidence) =>
    prisma.$transaction<Attempt<T>>(
      async (tx): Promise<Attempt<T>> => {
        await lockPortalAccessPolicy(tx, true);
        const decision = await checkPortalAccessWithEvidence(
          identity,
          tx,
          evidence,
        );
        if (decision.reason === "refresh") return { refresh: true } as const;
        requireAllowed(decision);
        return { refresh: false, value: await callback(tx) } as const;
      },
      { timeout: 20000, maxWait: 10000 },
    ),
  );
}
export async function withAccessAdministration<T>(
  actorUserId: string,
  callback: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const identity = await prisma.user.findUnique({
    where: { id: actorUserId },
    select: { entraOid: true, email: true },
  });
  if (!identity)
    throw new AccessManagementError("Administrator access is required.");
  return withFreshEvidence<T>(identity, (evidence) =>
    prisma.$transaction<Attempt<T>>(
      async (tx): Promise<Attempt<T>> => {
        await lockPortalAccessPolicy(tx);
        const actor = await tx.user.findUnique({
          where: { id: actorUserId },
          include: { roles: true },
        });
        if (!actor || !actor.roles.some((role) => role.role === "ADMIN"))
          throw new AccessManagementError("Administrator access is required.");
        const decision = await checkPortalAccessWithEvidence(
          actor,
          tx,
          evidence,
        );
        if (decision.reason === "refresh") return { refresh: true } as const;
        requireAllowed(decision);
        const value = await callback(tx);
        await assertAccessibleAdminRemains(tx);
        await tx.portalAccessPolicy.update({
          where: { id: PORTAL_ACCESS_POLICY_ID },
          data: { revision: { increment: 1 } },
        });
        return { refresh: false, value } as const;
      },
      { timeout: 20000, maxWait: 10000 },
    ),
  );
}
