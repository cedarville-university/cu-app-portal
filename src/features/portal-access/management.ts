import type { Prisma } from "@prisma/client";
import { enrichAuditDetails } from "@/lib/audit-context";
import { AccessUserLookupError } from "@/features/directory/access-users";
import { getPortalDirectory } from "@/features/directory/runtime";
import type { AuditEvent } from "@/lib/audit";
import { AccessManagementError } from "./policy";
import { PORTAL_ACCESS_POLICY_ID } from "./service";
import { withAccessAdministration } from "./transactions";
export type AccessChange =
  | { type: "add-user"; email: string }
  | { type: "remove-user"; entraOid: string }
  | { type: "add-group" | "remove-group"; groupId: string }
  | { type: "enable" | "pause" };
export type AccessChangeResult = {
  message: string;
  event: AuditEvent;
  details: Record<string, unknown>;
};
export async function applyPortalAccessChange(
  actorUserId: string,
  change: AccessChange,
): Promise<AccessChangeResult> {
  // Lookups precede the write transaction, and mutations reauthorize the admin
  // under the policy lock. Posted names/emails never serve as an identity grant.
  const user =
    change.type === "add-user" ? await lookupUser(change.email) : null;
  const group =
    change.type === "add-group" ? await lookupGroup(change.groupId) : null;
  return withAccessAdministration(actorUserId, async (tx) => {
    const result = await (async (): Promise<AccessChangeResult> => {
      switch (change.type) {
        case "add-user": {
          if (!user)
            throw new AccessManagementError(
              "Choose a Cedarville directory user.",
            );
          const { entraOid, email, displayName } = user;
          await tx.portalAllowedUser.upsert({
            where: { entraOid },
            create: { entraOid, email, displayName },
            update: { email, displayName },
          });
          return {
            message: `${displayName} is now explicitly allowed.`,
            event: "PORTAL_ACCESS_USER_ADDED",
            details: { entraOid },
          };
        }
        case "remove-user":
          await tx.portalAllowedUser.deleteMany({
            where: { entraOid: change.entraOid.toLowerCase() },
          });
          return {
            message:
              "Individual allowance removed. Allowed groups may still grant access.",
            event: "PORTAL_ACCESS_USER_REMOVED",
            details: { entraOid: change.entraOid },
          };
        case "add-group": {
          if (!group) throw new AccessManagementError("Choose an Entra group.");
          await tx.portalAllowedGroup.upsert({
            where: { groupId: group.id },
            create: { groupId: group.id, displayName: group.displayName },
            update: { displayName: group.displayName },
          });
          return {
            message: `${group.displayName} is now allowed.`,
            event: "PORTAL_ACCESS_GROUP_ADDED",
            details: { groupId: group.id },
          };
        }
        case "remove-group":
          await tx.portalAllowedGroup.deleteMany({
            where: { groupId: change.groupId.toLowerCase() },
          });
          return {
            message: "Group allowance removed.",
            event: "PORTAL_ACCESS_GROUP_REMOVED",
            details: { groupId: change.groupId },
          };
        case "enable": {
          const policy = await tx.portalAccessPolicy.findUniqueOrThrow({
            where: { id: PORTAL_ACCESS_POLICY_ID },
          });
          let preservedCount = 0;
          if (!policy.firstActivatedAt) {
            await tx.$executeRaw`LOCK TABLE "User" IN SHARE MODE`;
            preservedCount = await tx.$executeRaw`
            INSERT INTO "PortalAllowedUser" ("entraOid", email, "displayName", source)
            SELECT lower("entraOid"), email, "displayName", 'preserved' FROM "User"
            ON CONFLICT ("entraOid") DO NOTHING`;
          }
          await tx.portalAccessPolicy.update({
            where: { id: PORTAL_ACCESS_POLICY_ID },
            data: {
              enabled: true,
              firstActivatedAt: policy.firstActivatedAt ?? new Date(),
            },
          });
          return {
            message: policy.firstActivatedAt
              ? "Restrictions are active. Existing allowances were kept."
              : `Restrictions are active. Added ${preservedCount} existing users to Allowed Users.`,
            event: "PORTAL_ACCESS_ENABLED",
            details: {
              firstActivation: !policy.firstActivatedAt,
              preservedCount,
            },
          };
        }
        case "pause":
          await tx.portalAccessPolicy.update({
            where: { id: PORTAL_ACCESS_POLICY_ID },
            data: { enabled: false },
          });
          return {
            message:
              "Restrictions paused. Any Cedarville account can access CU Launch.",
            event: "PORTAL_ACCESS_PAUSED",
            details: {},
          };
      }
    })();
    const policy = await tx.portalAccessPolicy.findUniqueOrThrow({
      where: { id: PORTAL_ACCESS_POLICY_ID },
    });
    const details = await enrichAuditDetails(
      { actorUserId, ...result.details, policyRevision: policy.revision + 1 },
      tx,
    );
    await tx.auditLog.create({
      data: {
        event: result.event,
        details: details as Prisma.InputJsonObject,
        createdAt: new Date(),
      },
    });
    return result;
  });
}
async function lookupUser(email: string) {
  try {
    const user = await getPortalDirectory().findEligibleUserByEmail(email);
    if (!user)
      throw new AccessManagementError(
        "No eligible Cedarville account was found for that email.",
      );
    return { ...user, entraOid: user.entraOid.toLowerCase() };
  } catch (error) {
    if (error instanceof AccessManagementError) throw error;
    if (error instanceof AccessUserLookupError)
      throw new AccessManagementError(error.message);
    throw new AccessManagementError(
      "The Cedarville directory is unavailable. Please try again later.",
    );
  }
}
async function lookupGroup(groupId: string) {
  try {
    return await getPortalDirectory().getGroup(groupId);
  } catch {
    throw new AccessManagementError(
      "This group could not be verified. Search again or try later.",
    );
  }
}
