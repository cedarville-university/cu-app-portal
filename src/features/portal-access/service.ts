import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getPortalDirectory } from "@/features/directory/runtime";
import {
  decidePortalAccess,
  isCedarvilleIdentity,
  type AccessDecision,
  type PortalIdentity,
} from "./policy";
export const PORTAL_ACCESS_POLICY_ID = "portal";
export type AccessStore = Pick<
  Prisma.TransactionClient,
  "portalAccessPolicy" | "portalAllowedUser" | "portalAllowedGroup"
>;
export async function checkPortalAccess(
  identity: PortalIdentity,
  store: AccessStore = prisma,
): Promise<AccessDecision> {
  if (!isCedarvilleIdentity(identity))
    return { allowed: false, reason: "denied" };
  try {
    const policy = await store.portalAccessPolicy.findUnique({
      where: { id: PORTAL_ACCESS_POLICY_ID },
    });
    if (!policy) return { allowed: false, reason: "unavailable" };
    if (!policy.enabled) return { allowed: true, reason: "open" };
    const user = await store.portalAllowedUser.findUnique({
      where: { entraOid: identity.entraOid.trim().toLowerCase() },
    });
    const groups = user
      ? []
      : await store.portalAllowedGroup.findMany({ select: { groupId: true } });
    return decidePortalAccess(
      identity,
      {
        enabled: true,
        allowedUserIds: user ? [user.entraOid] : [],
        allowedGroupIds: groups.map((group) => group.groupId),
      },
      () => getPortalDirectory().getUserGroupIds(identity.entraOid),
    );
  } catch {
    return { allowed: false, reason: "unavailable" };
  }
}
