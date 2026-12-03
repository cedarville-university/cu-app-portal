import type { VerificationResult } from "./run-publish-attempt";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { maintenanceAvailableWhere } from "@/features/app-operations/state";
import { recordAuditEvent } from "@/lib/audit";
import { createGitHubAppClient } from "@/features/repositories/github-app";
import { loadGitHubAppConfig } from "@/features/repositories/config";
import { verifyPublishedUrl } from "./azure/verify-deployment";
import { verifyMcpDeployment } from "@/features/mcp-servers/verify-deployment";
import { createPublishQueue } from "./queue";
import { needsImportedLoginReview } from "@/features/repository-imports/login-review";
import {
  claimPublishAttempt, persistPublishProgress, releasePublishClaim, renewPublishClaim,
  type PublishWorkerClaim,
} from "./worker-lease";

export type RecoveryAttempt = Prisma.PublishAttemptGetPayload<{ include: { appRequest: true } }>;
export type RecoveryResult = "succeeded" | "failed" | "requeued" | "waiting" | "review" | "busy" | "settled";
export type RecoveryOptions = { actorUserId?: string; markFailed?: boolean; reason?: string };
export type RecoveryEvidence = {
  workflow(attempt: RecoveryAttempt): Promise<{ status: string; conclusion: string | null }>;
  health(url: string, appId: string): Promise<VerificationResult>;
};

export const defaultRecoveryEvidence: RecoveryEvidence = {
  workflow: (attempt) => inspectRecordedPublishWorkflow(attempt),
  async health(url, appId) {
    const app=await prisma.appRequest.findUnique({where:{id:appId},select:{template:{select:{slug:true}}}});
    if (!app) throw new Error("The recovery app is unavailable.");
    return app.template.slug === "mcp-server" ? verifyMcpDeployment(appId,url) : verifyPublishedUrl(url);
  },
};

export async function inspectRecordedPublishWorkflow(attempt: RecoveryAttempt, timeoutMs = 30_000) {
    const app = attempt.appRequest;
    if (!app.repositoryOwner || !app.repositoryName || !attempt.githubWorkflowRunId) throw new Error("The publish attempt has no recorded GitHub deployment run.");
    const config = loadGitHubAppConfig();
    const installationId = config.installationIdsByOrg[app.repositoryOwner];
    if (!installationId) throw new Error("GitHub installation is not configured for the app repository.");
    const github = createGitHubAppClient({
      appId: config.appId, privateKey: config.privateKey, installationId,
      fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) }),
    });
    return github.getWorkflowRun({ owner: app.repositoryOwner, name: app.repositoryName, runId: attempt.githubWorkflowRunId });
}

export class PublishObservationSuperseded extends Error {}

// Observation-only settlement: no queue, provider mutation, retry or requeue.
// Compare the exact worker generation and app snapshot inside one transaction.
export async function settleObservedPublish(attempt: RecoveryAttempt, success: boolean, url: string | null, verification?: VerificationResult) {
  const app = attempt.appRequest;
  const now = new Date();
  await prisma.$transaction(async tx => {
    const latest = await tx.publishAttempt.findFirst({ where: { appRequestId: app.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
    if (!latest || latest.id !== attempt.id || latest.status !== attempt.status || latest.githubWorkflowRunId !== attempt.githubWorkflowRunId
      || latest.workerToken !== attempt.workerToken
      || (latest.workerLeaseExpiresAt?.getTime() ?? null) !== (attempt.workerLeaseExpiresAt?.getTime() ?? null)
      || latest.workerLeaseExpiresAt && latest.workerLeaseExpiresAt > now) throw new PublishObservationSuperseded();
    const changed = await tx.publishAttempt.updateMany({
      where: { id: attempt.id, status: attempt.status, githubWorkflowRunId: attempt.githubWorkflowRunId,
        workerToken: attempt.workerToken, workerLeaseExpiresAt: attempt.workerLeaseExpiresAt, workerHeartbeatAt: attempt.workerHeartbeatAt },
      data: { status: success ? "SUCCEEDED" : "FAILED", stage: success ? "COMPLETED" : "FAILED",
        errorSummary: success ? null : "The recorded GitHub deployment did not succeed. Review diagnostics before retrying.",
        finishedAt: attempt.finishedAt ?? now, ...(verification ? { verifiedAt: verification.verifiedAt } : {}),
        workerToken: null, workerLeaseExpiresAt: now, workerHeartbeatAt: now },
    });
    if (changed.count !== 1) throw new PublishObservationSuperseded();
    const saved = await tx.appRequest.updateMany({
      where: { id: app.id, ...maintenanceAvailableWhere(), updatedAt: app.updatedAt, publishStatus: app.publishStatus, publishingSetupStatus: app.publishingSetupStatus,
        azureWebAppName: app.azureWebAppName, azureDefaultHostName: app.azureDefaultHostName,
        primaryPublishUrl: app.primaryPublishUrl, repositoryOwner: app.repositoryOwner, repositoryName: app.repositoryName },
      data: success ? { publishStatus: "SUCCEEDED", publishUrl: app.primaryPublishUrl ?? app.publishUrl ?? url,
        publishErrorSummary: null, publishWarningSummary: recoveredWarning(app, verification?.warningSummary), lastPublishedAt: attempt.finishedAt ?? verification!.verifiedAt }
        : { publishStatus: "FAILED", publishErrorSummary: "The recorded GitHub deployment did not succeed. Review diagnostics before retrying." },
    });
    if (saved.count !== 1) throw new PublishObservationSuperseded();
  }, { isolationLevel: "Serializable" });
}

export function recoveredWarning(app: RecoveryAttempt["appRequest"], healthWarning?: string) {
  // Recovery can verify an already dispatched run, but does not replay the
  // runtime's in-memory post-verification workflow mutation.
  const activationWarning = needsImportedLoginReview(app) && app.deploymentTriggerMode === "PUSH_TO_DEPLOY"
    ? "The app was published, but automatic updates could not be enabled during recovery. After checking the app code, disable and re-enable auto-deploy in app details."
    : null;
  const existingActivationWarning = app.publishWarningSummary?.includes("automatic updates could not be enabled") ? app.publishWarningSummary : null;
  return [...new Set([existingActivationWarning, healthWarning, activationWarning].filter(Boolean))].join(" ") || null;
}

export async function reconcileClaimedPublish(
  attempt: RecoveryAttempt,
  claim: PublishWorkerClaim,
  options: RecoveryOptions = {},
  evidence: RecoveryEvidence = defaultRecoveryEvidence,
): Promise<RecoveryResult> {
  const app = attempt.appRequest;
  if (!attempt.githubWorkflowRunId) {
    if (!options.markFailed) return "review";
  } else {
    const run = await evidence.workflow(attempt);
    if (run.status !== "completed") return "waiting";
    if (run.conclusion === "success") {
      const url = app.primaryPublishUrl ?? app.publishUrl;
      if (!url) return "review";
      let verification: VerificationResult | undefined;
      try {
        verification = await evidence.health(url,app.id);
      } catch {
        if (!options.markFailed && Date.now() - (attempt.startedAt ?? attempt.createdAt).getTime() < 2 * 60 * 60_000) return "waiting";
      }
      if (verification) {
        const { verifiedAt } = verification;
        await persistPublishProgress(claim, app.id,
          { status: "SUCCEEDED", stage: "COMPLETED", errorSummary: null, verifiedAt, finishedAt: verifiedAt },
          { publishStatus: "SUCCEEDED", publishUrl: url, publishErrorSummary: null, publishWarningSummary: recoveredWarning(app, verification.warningSummary), publishingSetupStatus: "READY", publishingSetupErrorSummary: null, lastPublishedAt: verifiedAt },
        );
        await recordAuditEvent("PUBLISH_RECOVERED", {
          appRequestId: app.id, publishAttemptId: attempt.id, actorUserId: options.actorUserId,
          supportReference: app.supportReference, outcome: "SUCCEEDED", workflowRunId: attempt.githubWorkflowRunId, verifiedAt: verifiedAt.toISOString(), reason: options.reason,
        });
        return "succeeded";
      }
    }
  }
  const reason = options.reason ?? "The interrupted deployment could not be verified as successful. Review the deployment log before retrying.";
  await persistPublishProgress(claim, app.id,
    { status: "FAILED", stage: "FAILED", errorSummary: reason, finishedAt: new Date() },
    { publishStatus: "FAILED", publishErrorSummary: reason },
  );
  await recordAuditEvent("PUBLISH_RECOVERED", { appRequestId: app.id, publishAttemptId: attempt.id, actorUserId: options.actorUserId, supportReference: app.supportReference, outcome: "FAILED", reason });
  return "failed";
}

async function synchronizeSettledApp(attempt: RecoveryAttempt, options: RecoveryOptions, evidence: RecoveryEvidence): Promise<RecoveryResult> {
  if (Date.now() - (attempt.finishedAt ?? attempt.verifiedAt ?? attempt.createdAt).getTime() < 5 * 60_000) return "busy";
  const app = attempt.appRequest;
  let data: Prisma.AppRequestUpdateManyMutationInput;
  if (attempt.status === "SUCCEEDED") {
    if (!attempt.githubWorkflowRunId) return "review";
    const run = await evidence.workflow(attempt);
    const url = app.primaryPublishUrl ?? app.publishUrl;
    if (run.status !== "completed" || run.conclusion !== "success" || !url) return "review";
    const { verifiedAt, warningSummary } = await evidence.health(url,app.id);
    data = { publishStatus: "SUCCEEDED", publishUrl: url, publishingSetupStatus: "READY", publishErrorSummary: null, publishWarningSummary: recoveredWarning(app, warningSummary), publishingSetupErrorSummary: null, lastPublishedAt: attempt.finishedAt ?? verifiedAt };
  } else {
    data = { publishStatus: "FAILED", publishErrorSummary: attempt.errorSummary ?? "The interrupted attempt failed. Review the deployment log before retrying." };
  }
  await prisma.$transaction(async (tx) => {
    const latest = await tx.publishAttempt.findFirst({ where: { appRequestId: app.id }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true, status: true } });
    if (latest?.id !== attempt.id || latest.status !== attempt.status) throw new Error("A newer publishing attempt has replaced this record.");
    const updated = await tx.appRequest.updateMany({ where: { id: app.id, publishStatus: app.publishStatus, updatedAt: app.updatedAt }, data });
    if (updated.count !== 1) throw new Error("The app changed while recovering publishing.");
  }, { isolationLevel: "Serializable" });
  await recordAuditEvent("PUBLISH_RECOVERED", { appRequestId: app.id, publishAttemptId: attempt.id, actorUserId: options.actorUserId, outcome: attempt.status, reason: "Synchronized a terminal attempt with its stranded app record." });
  return attempt.status === "SUCCEEDED" ? "succeeded" : "failed";
}

export async function recoverPublishAttempt(attemptId: string, options: RecoveryOptions = {}, evidence: RecoveryEvidence = defaultRecoveryEvidence): Promise<RecoveryResult> {
  const attempt = await prisma.publishAttempt.findUnique({ where: { id: attemptId }, include: { appRequest: true } });
  if (!attempt) return "settled";
  const latest = await prisma.publishAttempt.findFirst({ where: { appRequestId: attempt.appRequestId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true } });
  if (latest?.id !== attempt.id || !["QUEUED", "PROVISIONING", "DEPLOYING"].includes(attempt.appRequest.publishStatus)) return "settled";
  if (["SUCCEEDED", "FAILED"].includes(attempt.status)) return synchronizeSettledApp(attempt, options, evidence);
  const claim = await claimPublishAttempt(attempt);
  if (!claim) return "busy";
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let renewing = false;
  try {
    if (!options.markFailed && (attempt.status === "QUEUED" || (!attempt.dispatchStartedAt && !attempt.githubWorkflowRunId && attempt.stage === "PROVISIONING"))) {
      await releasePublishClaim(claim);
      await createPublishQueue().send({ attemptId });
      return "requeued";
    }
    // Workflow inspection plus startup retries can outlast one claim. Final
    // writes remain fenced if renewal fails or another worker takes ownership.
    heartbeat = setInterval(() => {
      if (renewing) return;
      renewing = true;
      void renewPublishClaim(claim).catch(() => {}).finally(() => { renewing = false; });
    }, 20_000);
    return await reconcileClaimedPublish(attempt, claim, options, evidence);
  } finally {
    clearInterval(heartbeat);
    await releasePublishClaim(claim);
  }
}

export async function recoverStalePublishes() {
  const now = new Date();
  const attempts = await prisma.publishAttempt.findMany({
    where: { OR: [
      { status: { in: ["QUEUED", "RUNNING"] }, workerLeaseExpiresAt: { lte: now } },
      { status: "QUEUED", workerLeaseExpiresAt: null, createdAt: { lte: new Date(now.getTime() - 5 * 60_000) } },
      { status: "RUNNING", workerLeaseExpiresAt: null, createdAt: { lte: new Date(now.getTime() - 30 * 60_000) } },
      { status: { in: ["SUCCEEDED", "FAILED"] }, appRequest: { publishStatus: { in: ["QUEUED", "PROVISIONING", "DEPLOYING"] } }, finishedAt: { lte: new Date(now.getTime() - 5 * 60_000) } },
    ] },
    orderBy: [{ workerHeartbeatAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }], take: 50,
  });
  const results: Record<string, number> = {};
  for (const attempt of attempts) {
    try {
      const result = await recoverPublishAttempt(attempt.id);
      results[result] = (results[result] ?? 0) + 1;
      // Rotate terminal mismatches and superseded records through the scan so
      // unresolved old records cannot starve more recent interrupted publishes.
      if (["SUCCEEDED", "FAILED"].includes(attempt.status) || result === "settled") {
        await prisma.publishAttempt.updateMany({
          where: { id: attempt.id, status: attempt.status, workerHeartbeatAt: attempt.workerHeartbeatAt },
          data: { workerHeartbeatAt: new Date() },
        });
      }
    } catch {
      results.errors = (results.errors ?? 0) + 1;
      console.error("Publish recovery could not inspect an attempt.", { publishAttemptId: attempt.id });
    }
  }
  return results;
}
