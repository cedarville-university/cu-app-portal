import { z } from "zod/v3";
import { PortalApiError } from "@/features/portal-api/errors";
import { portalMcpInputSchema, portalToolFailure, portalToolSuccess } from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";
import type { Prisma } from "@prisma/client";

const inputSchema = z.object({ appId: z.string().min(1).max(128), attemptId: z.string().min(1).max(128).optional(), idempotencyKey: z.string().uuid() }).strict();

export function registerRefreshAppStatusTool(server: PortalMcpServer, context: PortalMcpToolContext) {
  server.registerTool("refresh_app_status", {
    title: "Refresh App Status",
    description: "Inspect the latest recorded GitHub deployment and managed app health, and safely reconcile stranded publishing records when evidence permits. Never dispatches, requeues, retries, repairs, or restarts. Preserves live worker leases. Use get_app/get_publish_status for recorded reads. One UUID per deliberate observation; reuse identical input and UUID after an uncertain response. Cached replay is historical, not a fresh check.",
    inputSchema: portalMcpInputSchema(inputSchema),
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (raw: z.infer<typeof inputSchema>) => {
    try {
      const parsed = inputSchema.safeParse(raw);
      if (!parsed.success) throw new PortalApiError("INVALID_INPUT", "Provide an app ID, optional latest attempt ID, and an idempotency UUID only.");
      const { appId, attemptId, idempotencyKey } = parsed.data;
      await context.getAccessibleAppSummary(context.actor, appId);
      const result = await context.executeIdempotentMutationWithMetadata({
        actorUserId: context.actor.userId, operation: "refresh_app_status", idempotencyKey,
        input: { appId, ...(attemptId ? { attemptId } : {}) }, expiresInSeconds: 300,
        // Rate denials occur before the idempotency claim, so a cooldown does
        // not leave a cached failed operation after its window has expired.
        claimRateLimit: async () => {
          await context.claimPortalRateLimit(context.actor.userId, "refresh_app_status");
          await context.claimAppStatusRefresh(context.actor.userId, appId);
        },
        execute: async () => {
          const observation = await context.refreshAppStatusForActor({ requestId: appId, actorUserId: context.actor.userId, ...(attemptId ? { attemptId } : {}) });
          // Match the JSON wire shape before the strict idempotency serializer
          // sees Prisma Date values in the latest-attempt summary.
          const app = JSON.parse(JSON.stringify(await context.getAccessibleAppSummary(context.actor, appId))) as Prisma.JsonObject;
          return { ...observation, app };
        },
        resultReferences: value => ({ appRequestId: appId, ...(value.attemptId ? { publishAttemptId: value.attemptId } : {}) }),
      });
      return portalToolSuccess({ ...result.value, operation: result.operation },
        `${result.operation.execution === "REPLAYED" ? "Historical cached observation. " : ""}Refresh outcome: ${result.value.outcome}. Observed at ${result.value.observedAt}. No deployment was dispatched.`);
    } catch (error) { return portalToolFailure(error); }
  });
}
