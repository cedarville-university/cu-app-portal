"use server";

import { azureResources, deletionSnapshot } from "./targets";
import { getTemplateBySlug } from "@/features/templates/catalog";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  canDeleteApp,
  userHasAdminRole,
} from "@/features/app-requests/access";
import { resolveCurrentUserId } from "@/features/app-requests/current-user";
import {
  safeNotifyDeletedAppEvent,
} from "@/features/notifications/safe-notify";
import type { DeletedAppNotificationRecipientSnapshot } from "@/features/notifications/service";
import { recordAuditEvent, type AuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { withDeletionFence } from "./fence";
import { randomUUID } from "node:crypto";
import { claimAppMaintenance, assertMaintenanceClaim, markMaintenanceDispatch, finishAppMaintenance, maintenanceTargetFingerprint } from "@/features/app-operations/lease";
import { deleteDefaultMcpIdentity } from "@/features/mcp-servers/default-identity";
import {
  deleteAzureDeployment,
  deleteManagedGitHubRepository,
  type DeleteAzureDeploymentInput,
} from "./external";

type DeleteTargets = {
  portal: boolean;
  github: boolean;
  azure: boolean;
};

const notificationPreferenceSelect = {
  emailNotificationsEnabled: true,
  collaborationEmailsEnabled: true,
  appLifecycleEmailsEnabled: true,
  publishingEmailsEnabled: true,
  securityEmailsEnabled: true,
} as const;

const deletedAppNotificationRecipientSelect = {
  id: true,
  email: true,
  displayName: true,
  notificationPreference: {
    select: notificationPreferenceSelect,
  },
} as const;

export type DeleteAppFormState = {
  error: string | null;
};

function isChecked(formData: FormData, name: string) {
  return formData.get(name) === "on";
}

function parseDeleteTargets(formData: FormData): DeleteTargets {
  if (!isChecked(formData, "confirmDelete")) {
    throw new Error("Confirm deletion before continuing.");
  }

  const targets = {
    portal: isChecked(formData, "deletePortal"),
    github: isChecked(formData, "deleteGithub"),
    azure: isChecked(formData, "deleteAzure"),
  };

  if (!targets.portal && !targets.github && !targets.azure) {
    throw new Error("Choose at least one app resource to delete.");
  }

  return targets;
}

const DELETION_RETURN_PATHS = new Set(["/admin", "/admin/apps"]);

function parseDeletionReturnPath(formData: FormData) {
  const returnTo = formData.get("returnTo");

  return typeof returnTo === "string" && DELETION_RETURN_PATHS.has(returnTo)
    ? returnTo
    : "/apps";
}

async function loadDeletableAppRequest(requestId: string) {
  const actorUserId = await resolveCurrentUserId();
  const actorIsAdmin = await userHasAdminRole(actorUserId);

  if (!(await canDeleteApp(actorUserId, requestId))) {
    throw new Error("App request not found.");
  }

  const appRequest = await prisma.appRequest.findFirst({
    where: actorIsAdmin
      ? { id: requestId }
      : { id: requestId, userId: actorUserId },
    include: {
      mcpConfiguration: true,
      template: { select: { slug: true } },
      user: {
        select: deletedAppNotificationRecipientSelect,
      },
      collaborators: {
        select: {
          userId: true,
          user: {
            select: deletedAppNotificationRecipientSelect,
          },
        },
      },
    },
  });

  if (!appRequest) {
    throw new Error("App request not found.");
  }

  return { appRequest, actorUserId, actorIsAdmin };
}

async function recordDeletionAudit(
  event: AuditEvent,
  details: Record<string, unknown>,
) {
  try {
    await recordAuditEvent(event, details);
  } catch (error) {
    console.error("Failed to record app deletion audit event.", {
      event,
      error,
    });
  }
}

function revalidateDeletionViews(requestId: string) {
  try {
    revalidatePath("/apps");
    revalidatePath("/apps/public");
    revalidatePath(`/download/${requestId}`);
  } catch (error) {
    console.error("Failed to revalidate app deletion views.", error);
  }
}

function assertGitHubDeletionDetails(appRequest: {
  repositoryOwner: string | null;
  repositoryName: string | null;
}): asserts appRequest is {
  repositoryOwner: string;
  repositoryName: string;
} {
  if (!appRequest.repositoryOwner || !appRequest.repositoryName) {
    throw new Error("GitHub repository details are missing for this app.");
  }
}

async function markExternalDeletions(
  requestId: string,
  completed: Pick<DeleteTargets, "github" | "azure">,
  claim: Awaited<ReturnType<typeof claimAppMaintenance>>,
  actorUserId: string,
) {
  const data: Record<string, unknown> = {};

  if (completed.github) {
    Object.assign(data, {
      repositoryStatus: "DELETED",
      repositoryUrl: null,
      repositoryDefaultBranch: null,
      repositoryVisibility: null,
      repositoryAccessStatus: "NOT_REQUESTED",
      repositoryAccessNote: null,
    });
  }

  if (completed.azure) {
    Object.assign(data, {
      publishStatus: "DELETED",
      isPubliclyListed: false,
      publishWarningSummary: null,
      publishUrl: null,
      publishErrorSummary: null,
      azureWebAppName: null,
      azureDatabaseName: null,
      azureDefaultHostName: null,
      customDomain: null,
      primaryPublishUrl: null,
      azureKeyVaultName: null,
      azureKeyVaultUri: null,
      azureManagedIdentityName: null,
      azureManagedIdentityClientId: null,
    });
  }

  if (Object.keys(data).length === 0) {
    return;
  }

  await withDeletionFence(claim, requestId, actorUserId, tx => tx.appRequest.update({
    where: { id: requestId },
    data,
  }));
}

function appDeletionNotificationRecipients(appRequest: {
  user: DeletedAppNotificationRecipientSnapshot;
  collaborators?: Array<{ user: DeletedAppNotificationRecipientSnapshot }>;
}) {
  return [
    appRequest.user,
    ...(appRequest.collaborators ?? []).map(
      (collaborator) => collaborator.user,
    ),
  ];
}

async function deletePortalRecord(appRequest: { id: string }, claim: Awaited<ReturnType<typeof claimAppMaintenance>>, actorUserId: string) {
  await withDeletionFence(claim, appRequest.id, actorUserId, async (tx) => {
    await tx.publishAttempt.deleteMany({
      where: { appRequestId: appRequest.id },
    });
    await tx.appRequest.delete({
      where: { id: appRequest.id },
    });
  });
}

async function deleteApp(requestId: string, formData: FormData) {
  const targets = parseDeleteTargets(formData);
  const returnPath = parseDeletionReturnPath(formData);
  const { appRequest, actorUserId, actorIsAdmin } =
    await loadDeletableAppRequest(requestId);
  if (formData.get("deletionSnapshot") !== deletionSnapshot(appRequest)) {
    throw new Error("The app or its resources changed. Refresh the page and confirm the current selection.");
  }
  const adminInitiated = actorIsAdmin && appRequest.userId !== actorUserId;
  if (appRequest.mcpConfiguration?.leaseToken && appRequest.mcpConfiguration.leaseExpiresAt && appRequest.mcpConfiguration.leaseExpiresAt > new Date()) throw new Error("MCP identity setup is in progress. Wait for it to finish before deleting this app.");
  const hasAzure = azureResources(appRequest).length > 0;
  if (targets.portal && !targets.azure && hasAzure) {
    throw new Error("Delete the tracked Azure resources before or together with the portal record.");
  }
  let githubRepository: { owner: string; name: string } | null = null;
  let azureDeployment: DeleteAzureDeploymentInput | null = null;
  const completed = {
    github: false,
    azure: false,
  };
  let redirectToApps = false;

  if (targets.github) {
    if (!appRequest.repositoryUrl || appRequest.repositoryStatus === "DELETED") {
      throw new Error("GitHub repository ownership has not been confirmed.");
    }
    assertGitHubDeletionDetails(appRequest);
    githubRepository = {
      owner: appRequest.repositoryOwner,
      name: appRequest.repositoryName,
    };
  }

  if (targets.azure) {
    if (!hasAzure) throw new Error("Azure deployment details are missing for this app.");
    const config = appRequest.submittedConfig;
    const login = config && typeof config === "object" && !Array.isArray(config) ? config.entraLogin : null;
    const slug = appRequest.template?.slug;
    azureDeployment = {
      appRequestId: requestId,
      azureDefaultHostName: appRequest.azureDefaultHostName,
      entraLogin: slug !== "mcp-server" && (typeof login === "boolean" ? login : getTemplateBySlug(slug)?.features.entraLogin.defaultEnabled ?? true),
      resourceGroup: appRequest.azureResourceGroup,
      webAppName: appRequest.azureWebAppName,
      postgresServer: appRequest.azurePostgresServer,
      databaseName: appRequest.azureDatabaseName,
      primaryPublishUrl: appRequest.primaryPublishUrl,
      repositoryOwner: appRequest.repositoryOwner,
      repositoryName: appRequest.repositoryName,
      repositoryDefaultBranch: appRequest.repositoryDefaultBranch ?? null,
      keyVaultName: appRequest.azureKeyVaultName ?? null,
      managedIdentityName: appRequest.azureManagedIdentityName ?? null,
    };
  }

  const claim = await claimAppMaintenance({ appId: requestId, actorUserId, ownerUserId: appRequest.userId, kind: "DELETE",
    idempotencyKey: randomUUID(), targetFingerprint: maintenanceTargetFingerprint(appRequest) });
  const authorizeMutation = async () => { await loadDeletableAppRequest(requestId); await assertMaintenanceClaim(claim, requestId); };
  if (azureDeployment) azureDeployment.authorizeMutation = authorizeMutation;
  await recordDeletionAudit("APP_DELETION_REQUESTED", {
    requestId,
    supportReference: appRequest.supportReference,
    appName: appRequest.appName,
    deletePortal: targets.portal,
    deleteGithub: targets.github,
    deleteAzure: targets.azure,
    actorUserId,
    adminInitiated,
  });

  try {
    await authorizeMutation();
    await markMaintenanceDispatch(claim);
    if (githubRepository) {
      await authorizeMutation();
      await deleteManagedGitHubRepository({ ...githubRepository, authorizeMutation });
      completed.github = true;
    }

    if (azureDeployment) {
      await authorizeMutation();
      if (appRequest.mcpConfiguration) await deleteDefaultMcpIdentity(requestId, authorizeMutation);
      await deleteAzureDeployment(azureDeployment);
      completed.azure = true;
    }

    if (targets.portal) {
      await authorizeMutation();
      const deletedAppNotificationRecipients =
        appDeletionNotificationRecipients(appRequest);

      await deletePortalRecord(appRequest, claim, actorUserId);
      try {
        await safeNotifyDeletedAppEvent({
          appRequestId: requestId,
          appName: appRequest.appName,
          actorUserId,
          recipients: deletedAppNotificationRecipients,
        });
      } catch (error) {
        console.error("Deleted app notification failed after portal deletion.", {
          requestId,
          error,
        });
      }
      redirectToApps = true;
    } else {
      await markExternalDeletions(requestId, completed, claim, actorUserId);
    }

    await finishAppMaintenance(claim, requestId, { completed, portal: targets.portal });
    await recordDeletionAudit("APP_DELETION_SUCCEEDED", {
      requestId,
      supportReference: appRequest.supportReference,
      appName: appRequest.appName,
      deletedPortal: targets.portal,
      deletedGithub: completed.github,
      deletedAzure: completed.azure,
      actorUserId,
      adminInitiated,
    });
  } catch (error) {
    await markExternalDeletions(requestId, completed, claim, actorUserId).catch((updateError) => {
      console.error("Failed to persist partial app deletion state.", {
        requestId,
        updateError,
      });
    });
    await finishAppMaintenance(claim, requestId, { completed, outcome: "UNKNOWN" }, true).catch(() => {});

    await recordDeletionAudit("APP_DELETION_FAILED", {
      requestId,
      supportReference: appRequest.supportReference,
      appName: appRequest.appName,
      deletePortal: targets.portal,
      deletedGithub: completed.github,
      deletedAzure: completed.azure,
      error: error instanceof Error ? error.message : "unknown",
      actorUserId,
      adminInitiated,
    });

    throw error;
  } finally {
    revalidateDeletionViews(requestId);
  }

  if (redirectToApps) {
    return returnPath;
  }

  return null;
}

function getDeleteErrorMessage(error: unknown) {
  if (error instanceof Error && error.message) {
    if (error.message.includes("GitHub repository details are missing")) {
      return "This app does not have a tracked GitHub repository to delete.";
    }

    if (error.message.includes("Azure deployment details are missing")) {
      return "This app does not have a tracked Azure deployment to delete.";
    }

    return error.message;
  }

  return "The selected app resources could not be deleted. Try again or contact a portal administrator.";
}

export async function deleteAppAction(requestId: string, formData: FormData) {
  const redirectPath = await deleteApp(requestId, formData);

  if (redirectPath) {
    redirect(redirectPath);
  }
}

export async function deleteAppFormAction(
  requestId: string,
  _state: DeleteAppFormState,
  formData: FormData,
): Promise<DeleteAppFormState> {
  let redirectPath: string | null = null;

  try {
    redirectPath = await deleteApp(requestId, formData);
  } catch (error) {
    return {
      error: getDeleteErrorMessage(error),
    };
  }

  if (redirectPath) {
    redirect(redirectPath);
  }

  return { error: null };
}
