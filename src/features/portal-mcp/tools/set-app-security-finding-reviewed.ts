import { z } from "zod/v3";
import { PortalApiError } from "@/features/portal-api/errors";
import { saveFindingReview } from "@/features/security-review/finding-store";
import { prisma } from "@/lib/db";
import { portalMcpInputSchema, portalToolFailure, portalToolSuccess } from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";
import { ownedSecurityReview } from "./get-app-security-review";

const schema = z.object({
  appId: z.string().min(1).max(128),
  findingId: z.string().regex(/^[a-f0-9]{64}$/),
  reviewed: z.boolean(),
  idempotencyKey: z.string().uuid(),
}).strict();

export function registerSetAppSecurityFindingReviewedTool(server: PortalMcpServer, context: PortalMcpToolContext) {
  server.registerTool("set_app_security_finding_reviewed", {
    title: "Set CU Launch Finding Review Status",
    description: "With owner authorization, use a findingId from get_app_security_review. Set reviewed=true for a verified false positive or inapplicable finding to mute CU Launch email, including critical reminders. Set false to restore eligibility. Leaves scans and GitHub unchanged. Use a fresh UUID per decision and reuse it for identical retries. Read the review again to verify.",
    inputSchema: portalMcpInputSchema(schema),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  }, async (input: z.infer<typeof schema>) => {
    try {
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw new PortalApiError("INVALID_INPUT", "Supply the app ID, current finding ID, reviewed flag and a UUID.");
      const { appId, findingId, reviewed, idempotencyKey } = parsed.data;
      const userId = context.actor.userId;
      const owner = await prisma.appRequest.findFirst({ where: { id: appId, userId }, select: { id: true } });
      if (!owner) throw new PortalApiError("NOT_FOUND", "App not found.");
      const result = await context.executeIdempotentMutationWithMetadata({
        actorUserId: userId, operation: "set_app_security_finding_reviewed", idempotencyKey,
        input: { appId, findingId, reviewed }, expiresInSeconds: 604800,
        claimRateLimit: () => context.claimPortalRateLimit(userId, "set_app_security_finding_reviewed"),
        resultReferences: () => ({ appRequestId: appId }),
        execute: async () => {
          const { app, keys } = await ownedSecurityReview(appId, userId);
          const findingKey = keys.get(findingId);
          if (!findingKey || !app.repositoryUrl) {
            throw new PortalApiError("CONFLICT", "Read get_app_security_review again and reassess the current finding.");
          }
          await saveFindingReview({ requestId: appId, ownerId: userId, actor: userId, repository: app.repositoryUrl, findingKey, reviewed });
          return { appId, findingId, reviewed };
        },
      });
      if (result.operation.execution === "REPLAYED") {
        const { findings } = await ownedSecurityReview(appId, userId);
        const current = findings.find(item => "findingId" in item && item.findingId === findingId);
        return portalToolSuccess({ appId, findingId, operation: result.operation,
          reviewed: current && "reviewed" in current ? current.reviewed : null },
          current ? "Returning the current review decision." : "This finding has changed. Read the latest security review.");
      }
      return portalToolSuccess({ ...result.value, operation: result.operation }, reviewed
        ? "Recorded as reviewed. CU Launch reminders were muted. Read the current review to verify status."
        : "Restored reminder eligibility under the owner's email settings. Read the current review to verify status.");
    } catch (error) {
      return portalToolFailure(error);
    }
  });
}
