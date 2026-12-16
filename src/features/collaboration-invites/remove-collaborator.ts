import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { parseRepositoryAccessActorUsername, revokeManagedRepositoryAccess } from "@/features/repositories/access";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";

export type RemoveAppCollaboratorResult = {
  removed: boolean;
  github: "revoked" | "skipped" | "failed";
};

type Removal = { appRequestId: string; targetUserId: string; actorUserId: string };

export async function pendingRevocations(appRequestId: string) {
  return prisma.repositoryAccessGrant.findMany({
    where: { appRequestId, revokedAt: null, revocationRequestedAt: { not: null } },
    select: { id: true, githubUsername: true, actorUserId: true },
    orderBy: { revocationRequestedAt: "asc" },
  });
}

// Only recorded, outstanding identities can be retried. This path never removes
// portal access, including when someone has since accepted a new invitation.
export async function retryGitHubRemoval(appRequestId: string, grantId: string, actorUserId: string) {
  let github: RemoveAppCollaboratorResult["github"];
  try {
    github = await prisma.$transaction(async (tx) => {
      const where = { id: grantId, appRequestId, revokedAt: null, revocationRequestedAt: { not: null } };
      // Serialize retries with one another and with a fresh grant on this row.
      const claim = await tx.repositoryAccessGrant.updateMany({ where, data: { updatedAt: new Date() } });
      if (claim.count !== 1) return "skipped" as const;
      const grant = await tx.repositoryAccessGrant.findUniqueOrThrow({
        where: { id: grantId }, select: { githubUsername: true, actorUserId: true },
      });
      const app = await tx.appRequest.findUniqueOrThrow({
        where: { id: appRequestId },
        select: { userId: true, repositoryOwner: true, repositoryName: true, repositoryStatus: true },
      });
      if (grant.actorUserId === app.userId || app.repositoryStatus !== "READY" ||
          !app.repositoryOwner || !app.repositoryName) return "failed" as const;
      await revokeManagedRepositoryAccess({
        owner: app.repositoryOwner, repositoryName: app.repositoryName, githubUsername: grant.githubUsername,
      });
      await tx.repositoryAccessGrant.update({
        where: { id: grantId }, data: { revokedAt: new Date(), revocationRequestedAt: null },
      });
      return "revoked" as const;
    }, { timeout: 20_000 });
  } catch {
    github = "failed";
  }
  await recordAuditEvent("REPOSITORY_ACCESS_REVOCATION", { appRequestId, grantId, actorUserId, github });
  return github;
}

export async function removeAppCollaborator({
  appRequestId, targetUserId, actorUserId,
}: Removal): Promise<RemoveAppCollaboratorResult> {
  const removal = await prisma.$transaction(async (tx) => {
    const app = await tx.appRequest.findUnique({
      where: { id: appRequestId },
      select: { userId: true, supportReference: true, repositoryStatus: true, repositoryAccessNote: true },
    });
    if (!app) throw new Error("App request not found.");
    if (app.userId === targetUserId) throw new Error("Cannot remove the app owner as a collaborator.");

    const deleted = await tx.appAccess.deleteMany({ where: { appRequestId, userId: targetUserId } });
    if (!deleted.count) return null;
    const where = { appRequestId, actorUserId: targetUserId };
    const requestedAt = new Date();
    await tx.repositoryAccessGrant.updateMany({
      where: { ...where, revokedAt: null }, data: { revocationRequestedAt: requestedAt },
    });
    const grants = await tx.repositoryAccessGrant.findMany({
      where, select: { id: true, revokedAt: true },
    });
    const pending = grants.filter(grant => !grant.revokedAt).map(grant => grant.id);
    if (!grants.length && app.repositoryStatus === "READY") {
      // Old installations wrote only audit events or the app-level access note.
      // A user's editable profile alone is not evidence of repository access.
      const audit = await tx.auditLog.findFirst({
        where: {
          event: { in: ["REPOSITORY_ACCESS_SUCCEEDED", "REPOSITORY_ACCESS_CONFIRMATION_SUCCEEDED"] },
          AND: [
            { details: { path: ["requestId"], equals: appRequestId } },
            { details: { path: ["actorUserId"], equals: targetUserId } },
          ],
        },
        orderBy: { createdAt: "desc" }, select: { details: true },
      });
      const details = audit?.details as Record<string, unknown> | undefined;
      let name = typeof details?.githubUsername === "string" ? details.githubUsername : null;
      if (!name && app.repositoryAccessNote) {
        const target = await tx.user.findUnique({ where: { id: targetUserId }, select: { githubUsername: true } });
        const legacy = parseRepositoryAccessActorUsername(app.repositoryAccessNote);
        if (legacy && legacy.toLowerCase() === target?.githubUsername?.toLowerCase()) name = legacy;
      }
      if (name) {
        const grant = await tx.repositoryAccessGrant.create({
          data: { ...where, githubUsername: name.trim().toLowerCase(), revocationRequestedAt: requestedAt },
          select: { id: true },
        });
        pending.push(grant.id);
      }
    }
    return { pending, supportReference: app.supportReference };
  });
  if (!removal) return { removed: false, github: "skipped" };

  let github: RemoveAppCollaboratorResult["github"] = "skipped";
  for (const grantId of removal.pending) {
    const result = await retryGitHubRemoval(appRequestId, grantId, actorUserId);
    if (result === "failed" || github === "skipped") github = result;
  }
  await recordAuditEvent("APP_COLLABORATOR_REMOVED", {
    actorUserId, appRequestId, supportReference: removal.supportReference, targetUserId, github,
  });
  await safeNotifyAppEvent({
    appRequestId, eventKey: "COLLABORATOR_REMOVED", actorUserId, directRecipientUserIds: [targetUserId],
  });
  return { removed: true, github };
}
