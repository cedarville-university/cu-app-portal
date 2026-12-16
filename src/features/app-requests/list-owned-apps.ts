import { summarizePortalApp, type PortalAppSummary } from "@/features/app-requests/portal-summary";
import type { PortalActor } from "@/features/portal-api/principal";
import { batchRepositoryAccessForActor } from "@/features/repositories/actor-access";
import { prisma } from "@/lib/db";

export const ownedPageSize = 25;

export async function listOwnedAppSummaries(
  actor: PortalActor,
  offset = 0,
): Promise<PortalAppSummary[]> {
  const [apps, actorUser] = await Promise.all([
    prisma.appRequest.findMany({
      where: { userId: actor.userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: offset,
      take: ownedPageSize + 1,
      select: {
        id: true, appName: true, sourceOfTruth: true, generationStatus: true,
        submittedConfig: true, supportReference: true, repositoryStatus: true,
        repositoryAccessStatus: true, repositoryAccessNote: true,
        repositoryUrl: true, repositoryDefaultBranch: true,
        publishStatus: true, publishingSetupStatus: true, publishingSetupCheckedAt: true,
        publishWarningSummary: true, publishUrl: true, primaryPublishUrl: true,
        lastPublishedAt: true, publishedAt: true, deploymentTriggerMode: true,
        azureWebAppName: true, azureDefaultHostName: true,
        azurePostgresServer: true, azureDatabaseName: true, azureResourceGroup: true,
        maintenanceLeaseToken: true, maintenanceLeaseExpiresAt: true,
        mcpConfiguration: true,
        launchAlias: { select: { alias: true } },
        template: { select: { slug: true, name: true } },
        repositoryImport: { select: { preparationStatus: true } },
        publishAttempts: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1,
          select: {
            id: true,
            status: true,
            stage: true,
            githubWorkflowRunUrl: true,
            startedAt: true,
            finishedAt: true, dispatchReviewAt: true,
          },
        },
      },
    }),
    prisma.user.findUnique({
      where: { id: actor.userId },
      select: { githubUsername: true },
    }),
  ]);

  const access = await batchRepositoryAccessForActor(actor.userId, actorUser?.githubUsername ?? null, apps);
  return apps.map((app, index) => summarizePortalApp(app, access[index]));
}
