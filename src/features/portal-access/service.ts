import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getPortalDirectory } from "@/features/directory/runtime";
import {
  decidePortalAccess,
  isCedarvilleIdentity,
  type AccessDecision,
  type AccessPolicy,
  type PortalIdentity,
} from "./policy";
export const PORTAL_ACCESS_POLICY_ID = "portal";
export type AccessStore = Pick<
  Prisma.TransactionClient,
  "portalAccessPolicy" | "portalAllowedUser" | "portalAllowedGroup"
>;
export type MembershipEvidence = {
  entraOid: string;
  groupIds: readonly string[];
  expiresAt: number;
};
export type EvidenceDecision =
  | AccessDecision
  | { allowed: false; reason: "refresh" };
async function currentPolicy(
  identity: PortalIdentity,
  store: AccessStore,
): Promise<AccessPolicy> {
  const policy = await store.portalAccessPolicy.findUnique({
    where: { id: PORTAL_ACCESS_POLICY_ID },
  });
  if (!policy) throw new Error("Access policy is unavailable.");
  if (!policy.enabled)
    return { enabled: false, allowedUserIds: [], allowedGroupIds: [] };
  const user = await store.portalAllowedUser.findUnique({
    where: { entraOid: identity.entraOid.trim().toLowerCase() },
  });
  const groups = user
    ? []
    : await store.portalAllowedGroup.findMany({ select: { groupId: true } });
  return {
    enabled: true,
    allowedUserIds: user ? [user.entraOid] : [],
    allowedGroupIds: groups.map((group) => group.groupId),
  };
}
export async function checkPortalAccess(
  identity: PortalIdentity,
  store: AccessStore = prisma,
): Promise<AccessDecision> {
  if (!isCedarvilleIdentity(identity))
    return { allowed: false, reason: "denied" };
  try {
    return await decidePortalAccess(
      identity,
      await currentPolicy(identity, store),
      () => getPortalDirectory().getUserGroupIds(identity.entraOid),
    );
  } catch {
    return { allowed: false, reason: "unavailable" };
  }
}
/** Transaction-safe: reads current grants but never performs network I/O. */
export async function checkPortalAccessWithEvidence(
  identity: PortalIdentity,
  store: AccessStore,
  evidence?: MembershipEvidence,
): Promise<EvidenceDecision> {
  if (!isCedarvilleIdentity(identity))
    return { allowed: false, reason: "denied" };
  try {
    const policy = await currentPolicy(identity, store);
    if (
      policy.enabled &&
      !policy.allowedUserIds.length &&
      policy.allowedGroupIds.length &&
      (!evidence ||
        evidence.entraOid !== identity.entraOid.toLowerCase() ||
        evidence.expiresAt <= performance.now())
    )
      return { allowed: false, reason: "refresh" };
    return await decidePortalAccess(
      identity,
      policy,
      async () => evidence?.groupIds ?? [],
    );
  } catch {
    return { allowed: false, reason: "unavailable" };
  }
}
