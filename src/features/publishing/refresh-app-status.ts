import type { Prisma } from "@prisma/client";
import { appAccessWhere, userHasAdminRole } from "@/features/app-requests/access";
import { PortalApiError } from "@/features/portal-api/errors";
import { probeMcpDeployment } from "@/features/mcp-servers/deployment-probe";
import { prisma } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { managedHealthUrl } from "./app-health";
import { verifyPublishedUrl } from "./azure/verify-deployment";
import { inspectRecordedPublishWorkflow, settleObservedPublish, PublishObservationSuperseded } from "./recovery";
import { isPublishAttemptStale } from "./worker-lease";
import { AZURE_DEPLOY_WORKFLOW_PATH } from "./workflow-triggers";
import { claimAppStatusRefresh } from "./refresh-rate-limit";
import type { VerificationResult } from "./run-publish-attempt";

type RefreshApp = Prisma.AppRequestGetPayload<{ include: { template: true; mcpConfiguration: true; publishAttempts: true } }>;
type RefreshAttempt = RefreshApp["publishAttempts"][number];
export type RefreshStatusDependencies = {
  loadApp(actorUserId: string, appId: string): Promise<RefreshApp | null>;
  claimRefresh: typeof claimAppStatusRefresh;
  workflow(attempt: RefreshAttempt, app: RefreshApp): ReturnType<typeof inspectRecordedPublishWorkflow>;
  health(url: string, app: RefreshApp): Promise<VerificationResult>;
  audit: typeof recordAuditEvent;
  now(): Date;
};

const defaults: RefreshStatusDependencies = {
  async loadApp(actorUserId, appId) {
    return prisma.appRequest.findFirst({ where: appAccessWhere(appId, actorUserId, await userHasAdminRole(actorUserId)),
      include: { template: true, mcpConfiguration: true,
        publishAttempts: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } } });
  },
  claimRefresh: claimAppStatusRefresh,
  workflow: (attempt, app) => inspectRecordedPublishWorkflow({ ...attempt, appRequest: app }, 5_000),
  async health(url, app) {
    if (app.template.slug !== "mcp-server") return verifyPublishedUrl(url, { timeoutMs: 5_000 });
    const config = app.mcpConfiguration;
    if (!config || new URL(config.endpointUrl).origin !== url) throw new Error("MCP endpoint differs from its managed hostname.");
    const probe = await probeMcpDeployment(config, { maxAttempts: 1,
      fetchImpl: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(5_000) }) });
    return { verifiedAt: probe.checkedAt, warningSummary: "MCP deployment checks passed; authenticated host verification remains separate." };
  },
  audit: recordAuditEvent,
  now: () => new Date(),
};

export async function refreshAppStatusForActor(input: { requestId: string; actorUserId: string; attemptId?: string }, deps = defaults) {
  const app = await deps.loadApp(input.actorUserId, input.requestId);
  if (!app) throw new PortalApiError("NOT_FOUND", "App not found.");
  const attempt = app.publishAttempts[0];
  if (input.attemptId && attempt?.id !== input.attemptId) throw new PortalApiError("NOT_FOUND", "Publish attempt not found for this app.");
  await deps.claimRefresh(input.actorUserId, app.id, deps.now());
  type Outcome = "RECONCILED" | "OBSERVED" | "BUSY" | "WAITING" | "ACTION_REQUIRED" | "SUPERSEDED" | "UNAVAILABLE";
  let workflow: { status: "completed" | "pending" | "unknown"; conclusion: "success" | "failure" | "unknown" } = { status: "unknown", conclusion: "unknown" };
  let health: { status: "NOT_CHECKED" | "HEALTHY" | "UNHEALTHY"; checkedAt: string | null } = { status: "NOT_CHECKED", checkedAt: null };
  const finish = async (outcome: Outcome, retryAfterSeconds: number | null = null) => {
    const observedAt = deps.now().toISOString();
    await deps.audit(outcome === "RECONCILED" ? "PUBLISH_RECOVERED" : "APP_STATUS_REFRESHED", {
      appRequestId: app.id, publishAttemptId: attempt?.id, actorUserId: input.actorUserId,
      outcome, observedAt, workflow, health, source: "codex-mcp", deploymentDispatched: false,
    });
    return { outcome, observedAt, attemptId: attempt?.id ?? null, workflow, health, retryAfterSeconds,
      deploymentDispatched: false as const, applicationVersionVerified: false as const };
  };
  if (!attempt || !attempt.githubWorkflowRunId || !app.repositoryOwner || !app.repositoryName || !app.repositoryDefaultBranch) return finish("ACTION_REQUIRED");
  if (["CHECKING", "REPAIRING"].includes(app.publishingSetupStatus)) return finish("BUSY", 30);
  const inspection = await deps.workflow(attempt, app).catch(() => null);
  if (!inspection) return finish("UNAVAILABLE");
  if (inspection.id !== attempt.githubWorkflowRunId || inspection.path !== AZURE_DEPLOY_WORKFLOW_PATH
    || inspection.headBranch !== app.repositoryDefaultBranch || !/^[a-f\d]{40}$/i.test(inspection.headSha ?? "")) return finish("ACTION_REQUIRED");
  const failed = ["failure", "cancelled", "timed_out", "action_required", "startup_failure"].includes(inspection.conclusion ?? "");
  workflow = { status: inspection.status === "completed" ? "completed" : "pending",
    conclusion: inspection.conclusion === "success" ? "success" : failed ? "failure" : "unknown" };
  if (inspection.status !== "completed") return finish("WAITING", 30);
  if (workflow.conclusion === "unknown") return finish("ACTION_REQUIRED");
  const url = managedHealthUrl(app);
  let verification: VerificationResult | undefined;
  if (workflow.conclusion === "success") {
    if (!url) return finish("ACTION_REQUIRED");
    verification = await deps.health(url, app).catch(() => undefined);
    health = { status: verification ? "HEALTHY" : "UNHEALTHY", checkedAt: deps.now().toISOString() };
    if (!verification) return finish("WAITING", 30);
  }
  if (attempt.workerLeaseExpiresAt && attempt.workerLeaseExpiresAt > deps.now()) {
    return finish("BUSY", Math.max(1, Math.ceil((attempt.workerLeaseExpiresAt.getTime() - deps.now().getTime()) / 1000)));
  }
  if (["QUEUED", "RUNNING"].includes(attempt.status) && !isPublishAttemptStale(attempt, deps.now())) return finish("BUSY", 30);
  const active = ["QUEUED", "PROVISIONING", "DEPLOYING"].includes(app.publishStatus);
  if (!active && !(app.publishStatus === "FAILED" && workflow.conclusion === "success")) return finish("OBSERVED");
  const current = await deps.loadApp(input.actorUserId, app.id);
  if (!current) throw new PortalApiError("NOT_FOUND", "App not found.");
  try {
    await settleObservedPublish({ ...attempt, appRequest: app }, workflow.conclusion === "success", url, verification);
  } catch (error) {
    if (error instanceof PublishObservationSuperseded || error && typeof error === "object" && "code" in error && error.code === "P2034") return finish("SUPERSEDED");
    throw error;
  }
  return finish("RECONCILED");
}
