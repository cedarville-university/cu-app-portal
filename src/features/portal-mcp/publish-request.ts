import { prisma } from "@/lib/db";
import { portalToolSuccess } from "./result";
import type { PortalMcpToolContext } from "./server";

export async function recordPublishRequest(
  context: PortalMcpToolContext,
  { appId, idempotencyKey }: { appId: string; idempotencyKey: string },
  operation: "publish_app_to_azure" | "retry_publish",
) {
  const actorUserId = context.actor.userId;
  const queue = operation === "retry_publish" ? context.retryPublishForActor : context.queuePublishForActor;
  const result = await context.executeIdempotentMutationWithMetadata({
    actorUserId, operation, idempotencyKey, input: { appId }, expiresInSeconds: 604800,
    claimRateLimit: () => context.claimPortalRateLimit(actorUserId, operation),
    reconcile: async portalOperationId => {
      const attempt = await prisma.publishAttempt.findUnique({
        where: { portalOperationId, appRequestId: appId, actorUserId }, select: { id: true },
      });
      return attempt ? { attemptId: attempt.id } : null;
    },
    execute: async portalOperationId => {
      const { attemptId } = await queue({
        requestId: appId, actorUserId, source: "codex-mcp",
        portalOperation: operation, portalOperationId, idempotencyKey,
      });
      return { attemptId };
    },
    resultReferences: queued => ({ appRequestId: appId, publishAttemptId: queued.attemptId }),
  });
  const attempt = await context.getAccessiblePublishAttemptSummary(context.actor, result.value.attemptId);
  const app = await context.getAccessibleAppSummary(context.actor, appId);
  return portalToolSuccess({
    appId, attemptId: result.value.attemptId, status: attempt.status, stage: attempt.stage,
    dispatchReviewAt: attempt.dispatchReviewAt ?? null, publishStatus: app.publishStatus, latestAttemptId: app.latestAttempt?.id ?? null,
    allowedNextActions: app.allowedNextActions, operation: result.operation,
  }, attempt.dispatchReviewAt
    ? `GitHub may have accepted this deployment. Contact support with reference ${app.supportReference} before retrying.`
    : `${result.operation.execution === "REPLAYED" ? "Existing publish request found. " : ""}This attempt is ${attempt.status}. Current app publishing status is ${app.publishStatus}.`);
}
