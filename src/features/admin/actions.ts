"use server";

import { AccessManagementError, PortalAccessError } from "@/features/portal-access/policy";
import { withAccessAdministration } from "@/features/portal-access/transactions";
import { revalidatePath } from "next/cache";
import { removeAppCollaborator } from "@/features/collaboration-invites/remove-collaborator";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { parseOptionalGitHubUsername } from "@/features/repositories/access";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { requireAdminUserId } from "./roles";

async function ensureUserExists(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new Error("User not found.");
  }

  return user;
}

async function ensureAppExists(appRequestId: string) {
  const appRequest = await prisma.appRequest.findUnique({
    where: { id: appRequestId },
  });

  if (!appRequest) {
    throw new Error("App request not found.");
  }

  return appRequest;
}

function revalidateAdminViews(
  appRequestId?: string,
  options?: { userId?: string },
) {
  revalidatePath("/admin");
  revalidatePath("/admin/users");
  revalidatePath("/admin/apps");
  revalidatePath("/apps");

  if (appRequestId) {
    revalidatePath(`/admin/apps/${appRequestId}`);
    revalidatePath(`/download/${appRequestId}`);
  }

  if (options?.userId) {
    revalidatePath(`/admin/users/${options.userId}`);
  }
}

function parseUserId(input: string | FormData) {
  if (typeof input === "string") {
    return input;
  }

  const userId = input.get("userId");

  if (typeof userId !== "string" || userId.length === 0) {
    throw new Error("User id is required.");
  }

  return userId;
}

export async function grantAdminRoleAction(userId: string) {
  const actorUserId = await requireAdminUserId();

  await ensureUserExists(userId);
  await withAccessAdministration(actorUserId, tx => tx.userRole.upsert({
    where: {
      userId_role: {
        userId,
        role: "ADMIN",
      },
    },
    update: {},
    create: {
      userId,
      role: "ADMIN",
    },
  }));
  await recordAuditEvent("ADMIN_ROLE_GRANTED", {
    actorUserId,
    targetUserId: userId,
  });
  revalidateAdminViews();
}

export async function removeAdminRoleAction(userId: string) {
  const actorUserId = await requireAdminUserId();
  const roleRemoved = await withAccessAdministration(actorUserId,
    async (tx) => {
      const targetRole = await tx.userRole.findUnique({
        where: {
          userId_role: {
            userId,
            role: "ADMIN",
          },
        },
      });

      if (!targetRole) {
        return false;
      }

      const adminCount = await tx.userRole.count({
        where: { role: "ADMIN" },
      });

      if (adminCount <= 1) {
        throw new AccessManagementError("At least one admin must remain.");
      }

      await tx.userRole.delete({
        where: {
          userId_role: {
            userId,
            role: "ADMIN",
          },
        },
      });

      return true;
    },
  );

  if (!roleRemoved) {
    revalidateAdminViews();
    return;
  }

  await recordAuditEvent("ADMIN_ROLE_REMOVED", {
    actorUserId,
    targetUserId: userId,
  });
  revalidateAdminViews();
}

export async function addAppCollaboratorAction(
  appRequestId: string,
  userIdInput: string | FormData,
) {
  const actorUserId = await requireAdminUserId();
  const userId = parseUserId(userIdInput);

  await ensureUserExists(userId);
  const appRequest = await ensureAppExists(appRequestId);

  if (appRequest.userId !== userId) {
    await prisma.appAccess.upsert({
      where: {
        appRequestId_userId: {
          appRequestId,
          userId,
        },
      },
      update: {},
      create: {
        appRequestId,
        userId,
      },
    });
  }

  await recordAuditEvent("APP_COLLABORATOR_ADDED", {
    actorUserId,
    appRequestId,
    supportReference: appRequest.supportReference,
    targetUserId: userId,
  });
  if (appRequest.userId !== userId) {
    await safeNotifyAppEvent({
      appRequestId,
      eventKey: "APP_SHARED",
      actorUserId,
      directRecipientUserIds: [userId],
    });
  }
  revalidateAdminViews(appRequestId);
}

export async function removeAppCollaboratorAction(
  appRequestId: string,
  userId: string,
) {
  const actorUserId = await requireAdminUserId();

  const outcome = await removeAppCollaborator({
    appRequestId,
    targetUserId: userId,
    actorUserId,
  });

  revalidateAdminViews(appRequestId);
  return outcome;
}

export async function reassignAppOwnerAction(
  appRequestId: string,
  newOwnerUserIdInput: string | FormData,
) {
  const actorUserId = await requireAdminUserId();
  const newOwnerUserId = parseUserId(newOwnerUserIdInput);

  await ensureUserExists(newOwnerUserId);
  const appRequest = await ensureAppExists(appRequestId);
  const oldOwnerUserId = appRequest.userId;

  await prisma.$transaction(async (tx) => {
    if (oldOwnerUserId !== newOwnerUserId) {
      // Serialize with enrollment. A portal transfer alone cannot move Entra access.
      const active = await tx.$queryRaw<{ blocked: boolean }[]>`
        SELECT ("setupStatus" <> 'REMOVED' AND ("enrollmentOwner" IS NOT NULL
            OR "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC'))) AS blocked
        FROM "AppMcpConfiguration" WHERE "appRequestId" = ${appRequestId} FOR UPDATE`;
      if (active[0]?.blocked) throw new Error("Reconcile the MCP server's Entra access before transferring ownership.");
    }
    await tx.appRequest.update({
      where: { id: appRequestId },
      data: { userId: newOwnerUserId },
    });

    if (oldOwnerUserId !== newOwnerUserId) {
      await tx.appAccess.upsert({
        where: {
          appRequestId_userId: {
            appRequestId,
            userId: oldOwnerUserId,
          },
        },
        update: {},
        create: {
          appRequestId,
          userId: oldOwnerUserId,
        },
      });
    }

    await tx.appAccess.deleteMany({
      where: {
        appRequestId,
        userId: newOwnerUserId,
      },
    });
  });

  await recordAuditEvent("APP_OWNER_REASSIGNED", {
    actorUserId,
    appRequestId,
    supportReference: appRequest.supportReference,
    oldOwnerUserId,
    newOwnerUserId,
  });
  await safeNotifyAppEvent({
    appRequestId,
    eventKey: "OWNER_REASSIGNED",
    actorUserId,
    directRecipientUserIds: [oldOwnerUserId, newOwnerUserId],
  });
  revalidateAdminViews(appRequestId);
}

export async function updateUserGithubUsernameAction(
  userId: string,
  formData: FormData,
) {
  const actorUserId = await requireAdminUserId();

  await ensureUserExists(userId);
  const githubUsername = parseOptionalGitHubUsername(formData);

  await prisma.user.update({
    where: { id: userId },
    data: { githubUsername },
  });
  await recordAuditEvent("USER_PROFILE_UPDATED", {
    actorUserId,
    targetUserId: userId,
    githubUsername,
  });
  revalidateAdminViews(undefined, { userId });
}

export type AdminRoleFormState = { error?: string; message?: string };
export async function changeAdminRoleAction(_previous: AdminRoleFormState, form: FormData): Promise<AdminRoleFormState> {
  try {
    const userId = form.get("userId");
    const operation = form.get("operation");
    if (typeof userId !== "string" || !userId || userId.length > 100 || (operation !== "grant" && operation !== "remove")) return { error: "Choose a valid user and role action." };
    if (operation === "grant") await grantAdminRoleAction(userId);
    else await removeAdminRoleAction(userId);
    return { message: operation === "grant" ? "Administrator role granted." : "Administrator role removed." };
  } catch (error) {
    return { error: error instanceof AccessManagementError || error instanceof PortalAccessError ? error.message : "The administrator role could not be updated. Please try again." };
  }
}
