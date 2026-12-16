import { randomUUID } from "node:crypto";
import { z } from "zod/v3";
import { maintenanceAvailableWhere } from "@/features/app-operations/state";
import { PORTAL_SKILL_PATH, buildManagedAppPortalSkill } from "@/features/generation/portal-skill";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { PortalApiError } from "@/features/portal-api/errors";
import { bootstrapManagedRepository } from "@/features/repositories/bootstrap-managed-repository";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { uploadFailureMessages } from "./local-upload-state";
import { importChoicesSchema } from "./import-input";
import type { ImportActor } from "./service";

const savedUpload = importChoicesSchema.extend({
  localOnlySource: z.literal(true),
  adoptionDigest: z.string(),
});

export async function retryLocalUpload(actor: ImportActor, requestId: string) {
  const app = await prisma.appRequest.findFirst({
    where: {
      id: requestId, sourceOfTruth: "IMPORTED_REPOSITORY",
      ...(actor.isAdmin ? {} : { userId: actor.userId }),
      repositoryStatus: { in: ["PENDING", "FAILED"] },
    },
    select: { userId: true, infrastructureName: true, submittedConfig: true },
  });
  if (!app) throw new PortalApiError("NOT_FOUND", "App not found.");
  const choices = savedUpload.parse({
    ...(app.submittedConfig as Record<string, unknown>),
    appName: app.infrastructureName,
  });
  return provisionLocalUpload(actor, requestId, app.userId, choices);
}

export async function provisionLocalUpload(
  actor: ImportActor, requestId: string, ownerUserId: string,
  input: z.infer<typeof importChoicesSchema>,
) {
  const token = randomUUID();
  const claim = await prisma.appRequest.updateMany({
    where: {
      id: requestId, userId: ownerUserId,
      repositoryStatus: { in: ["PENDING", "FAILED"] },
      ...maintenanceAvailableWhere(),
    },
    data: {
      repositoryStatus: "PENDING", publishErrorSummary: null,
      maintenanceLeaseToken: token, maintenanceLeaseExpiresAt: new Date(Date.now() + 5 * 60_000),
    },
  });
  if (claim.count !== 1) return { requestId, inProgress: true };
  const where = { id: requestId, maintenanceLeaseToken: token, repositoryStatus: "PENDING" as const };
  const release = { maintenanceLeaseToken: null, maintenanceLeaseExpiresAt: null };
  const audit = { requestId, actorUserId: actor.userId, source: actor.source ?? "local-codex-app" };
  const notify = { appRequestId: requestId, actorUserId: actor.userId, directRecipientUserIds: [ownerUserId] };
  let failurePhase: "bootstrap" | "record-import" = "bootstrap";
  let repository;
  try {
    repository = await bootstrapManagedRepository({
      appRequestId: requestId,
      input: {
        templateSlug: "web-app", appName: input.appName, description: input.description,
        hostingTarget: "Azure App Service", databaseProvider: input.databaseProvider, entraLogin: input.entraLogin,
      },
      files: { [PORTAL_SKILL_PATH]: buildManagedAppPortalSkill() },
      reuseExistingRepository: true,
    });
    failurePhase = "record-import";
    const repo = repository;
    const completed = await prisma.$transaction(async (tx) => {
      // A superseded attempt cannot finish the app or trigger notifications.
      const updated = await tx.appRequest.updateMany({ where, data: {
        ...release, repositoryProvider: "GITHUB", repositoryOwner: repo.owner,
        repositoryName: repo.name, repositoryUrl: repo.url, repositoryDefaultBranch: repo.defaultBranch,
        repositoryVisibility: repo.visibility, repositoryStatus: "READY",
        dependabotChecks: repo.dependabotChecks,
      } });
      if (updated.count !== 1) return false;
      await tx.repositoryImport.upsert({
        where: { appRequestId: requestId }, update: {},
        create: {
          appRequestId: requestId, sourceRepositoryUrl: repo.url, sourceRepositoryOwner: repo.owner,
          sourceRepositoryName: repo.name, sourceRepositoryDefaultBranch: repo.defaultBranch,
          targetRepositoryOwner: repo.owner, targetRepositoryName: repo.name, targetRepositoryUrl: repo.url,
          targetRepositoryDefaultBranch: repo.defaultBranch, importStatus: "NOT_REQUIRED",
          compatibilityStatus: "NOT_SCANNED", compatibilityFindings: [], preparationStatus: "PENDING_USER_CHOICE",
        },
      });
      return true;
    });
    if (!completed) return { requestId, inProgress: true };
  } catch {
    const failed = await prisma.appRequest.updateMany({ where, data: {
      ...release, repositoryStatus: "FAILED",
      publishErrorSummary: uploadFailureMessages[failurePhase],
    } });
    if (failed.count === 1) {
      await recordAuditEvent("EXISTING_APP_IMPORT_FAILED", { ...audit, failurePhase });
      await safeNotifyAppEvent({ ...notify, eventKey: "REPOSITORY_FAILED" });
    }
    return { requestId, failurePhase };
  }
  await recordAuditEvent("EXISTING_APP_IMPORT_SUCCEEDED", { ...audit, targetRepositoryUrl: repository.url });
  await safeNotifyAppEvent({ ...notify, eventKey: "EXISTING_APP_IMPORTED" });
  await safeNotifyAppEvent({ ...notify, eventKey: "REPOSITORY_READY" });
  return { requestId };
}
