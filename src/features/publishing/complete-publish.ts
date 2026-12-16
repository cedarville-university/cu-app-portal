import type { AppRequest, PublishAttempt } from "@prisma/client";
import { prisma } from "@/lib/db";
import { maintenanceAvailableWhere } from "@/features/app-operations/state";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import type { McpProbeEvidence } from "@/features/mcp-servers/verify-deployment";
import type { VerificationResult } from "./run-publish-attempt";
import type { PublishWorkerClaim } from "./worker-lease";
import type { HealthWorkflowEvidence } from "./health-workflow";

export class PublishObservationSuperseded extends Error {}

type PublishOutcome = {
  status: "SUCCEEDED";
  url: string;
  verification: VerificationResult;
  warning?: string | null;
  replacementRun?: HealthWorkflowEvidence["replacementRun"];
} | {
  status: "FAILED";
  reason: string;
  failedProbe?: McpProbeEvidence;
  setup?: Pick<AppRequest, "publishingSetupStatus" | "publishingSetupErrorSummary">;
};

type Completion = {
  attempt: PublishAttempt & { appRequest: AppRequest };
  claim?: PublishWorkerClaim;
  // The publishing orchestrator has already advanced its initial snapshot.
  publishing?: boolean;
  outcome: PublishOutcome;
};

// Workers own a live lease. Observers instead compare the entire inactive
// generation they inspected. Neither can complete a superseded deployment.
export async function completePublish({ attempt, outcome, claim, publishing }: Completion) {
  const app = attempt.appRequest;
  const { status } = outcome;
  const success = outcome.status === "SUCCEEDED" ? outcome : null;
  const failure = outcome.status === "FAILED" ? outcome : null;
  const replacement = success?.replacementRun;
  const verification = success?.verification;
  const probe = verification?.mcpProbe ?? failure?.failedProbe;
  const result = await prisma.$transaction(async tx => {
    const latest = await tx.publishAttempt.findFirst({
      where: { appRequestId: app.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const now = new Date();
    if (["CHECKING", "REPAIRING"].includes(app.publishingSetupStatus)) throw new PublishObservationSuperseded();
    if (!latest || latest.id !== attempt.id || (claim && claim.attemptId !== attempt.id)) throw new PublishObservationSuperseded();
    if (!publishing && (latest.status !== attempt.status || latest.githubWorkflowRunId !== attempt.githubWorkflowRunId))
      throw new PublishObservationSuperseded();
    if (!claim && (latest.workerToken !== attempt.workerToken
      || latest.workerLeaseExpiresAt?.getTime() !== attempt.workerLeaseExpiresAt?.getTime()
      || latest.workerLeaseExpiresAt && latest.workerLeaseExpiresAt > now)) throw new PublishObservationSuperseded();
    const alreadyPublished = app.publishStatus === "SUCCEEDED" && attempt.status === "SUCCEEDED" && !replacement;
    const publishedAt = !replacement && attempt.status === "SUCCEEDED"
      ? (alreadyPublished ? app.lastPublishedAt ?? attempt.verifiedAt : attempt.finishedAt) ?? verification?.verifiedAt
      : verification?.verifiedAt;
    // Preserve independent setup failures discovered after deployment. An
    // interrupted retry can also finish repairing its older failed setup.
    const setupFailure = ["NEEDS_REPAIR", "BLOCKED"].includes(app.publishingSetupStatus);
    const ready = publishing || !setupFailure || (app.publishStatus === "DEPLOYING"
      && (!app.publishingSetupCheckedAt || app.publishingSetupCheckedAt <= (attempt.startedAt ?? attempt.createdAt)));
    const saved = await tx.appRequest.updateMany({
      where: {
        id: app.id, ...maintenanceAvailableWhere(now),
        publishStatus: publishing ? { in: ["PROVISIONING", "DEPLOYING"] } : app.publishStatus,
        repositoryOwner: app.repositoryOwner, repositoryName: app.repositoryName, repositoryDefaultBranch: app.repositoryDefaultBranch,
        ...(publishing && !success ? {} : {
          azureWebAppName: app.azureWebAppName, azureDefaultHostName: app.azureDefaultHostName, primaryPublishUrl: app.primaryPublishUrl,
        }),
        ...(publishing || claim ? { publishingSetupStatus: app.publishingSetupStatus, publishingSetupCheckedAt: app.publishingSetupCheckedAt } : {
          updatedAt: app.updatedAt, healthCheckVersion: app.healthCheckVersion, publishingSetupStatus: app.publishingSetupStatus,
        }),
      },
      data: success ? {
        publishStatus: status, publishUrl: success.url, publishErrorSummary: null,
        publishWarningSummary: success.warning ?? verification?.warningSummary ?? null, lastPublishedAt: publishedAt,
        healthCheckVersion: { increment: 1 }, healthCheckedAt: success.verification.verifiedAt,
        healthStatus: !probe && verification?.warningSummary ? "WARNING" : "HEALTHY",
        healthSummary: probe ? null : verification?.warningSummary ?? null,
        ...(ready
          ? { publishingSetupStatus: "READY", publishingSetupErrorSummary: null } : {}),
      } : { publishStatus: status, publishErrorSummary: failure!.reason, ...failure!.setup },
    });
    if (saved.count !== 1) throw new PublishObservationSuperseded();
    let attemptId = attempt.id;
    if (replacement) {
      const observed = await tx.publishAttempt.create({ data: {
        appRequestId: app.id, status, stage: "COMPLETED", notificationOutcome: status,
        githubWorkflowRunId: replacement.id, githubWorkflowRunUrl: replacement.url,
        startedAt: replacement.startedAt, finishedAt: verification!.verifiedAt, verifiedAt: verification!.verifiedAt,
      } });
      attemptId = observed.id;
    } else {
      const updated = await tx.publishAttempt.updateMany({
        where: {
          id: attempt.id, appRequestId: app.id, status: publishing ? "RUNNING" : attempt.status,
          githubWorkflowRunId: attempt.githubWorkflowRunId,
          ...(claim ? { workerToken: claim.token, workerLeaseExpiresAt: { gt: new Date() } } : {
            workerToken: attempt.workerToken, workerLeaseExpiresAt: attempt.workerLeaseExpiresAt,
            workerHeartbeatAt: attempt.workerHeartbeatAt,
          }),
        },
        data: {
          status, stage: success ? "COMPLETED" : "FAILED", errorSummary: failure?.reason ?? null,
          notificationOutcome: status, dispatchReviewAt: null,
          finishedAt: attempt.finishedAt ?? now, verifiedAt: verification?.verifiedAt,
          workerToken: null, workerLeaseExpiresAt: now, workerHeartbeatAt: now,
        },
      });
      if (updated.count !== 1) throw new PublishObservationSuperseded();
    }
    if (probe) {
      const savedProbe = await tx.appMcpConfiguration.updateMany({
        where: {
          appRequestId: app.id, endpointUrl: probe.endpointUrl, tenantId: probe.tenantId,
          OR: [{ probeCheckedAt: null }, { probeCheckedAt: { lte: probe.checkedAt } }],
        },
        data: {
          probeStatus: success ? "PASSED" : "FAILED", probeAttemptId: attemptId,
          probeCheckedAt: probe.checkedAt, probeCommitSha: null,
        },
      });
      if (savedProbe.count !== 1) throw new PublishObservationSuperseded();
    }
    return { attemptId, notify: !alreadyPublished && (Boolean(replacement) || latest.notificationOutcome !== status) };
  }, { isolationLevel: "Serializable" });
  // Persist the decision before best-effort delivery, never inside a retryable transaction.
  if (result.notify) await safeNotifyAppEvent({ appRequestId: app.id, eventKey: success ? "PUBLISH_SUCCEEDED" : "PUBLISH_FAILED" });
  return result.attemptId;
}
