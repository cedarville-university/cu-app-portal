import { z } from "zod/v3";
import { recordPublishRequest } from "../publish-request";
import { PortalApiError } from "@/features/portal-api/errors";
import {
  portalMcpInputSchema,
  portalToolFailure,
} from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

export const retryPublishToolInputSchema = z
  .object({
    idempotencyKey: z.string().uuid(),
    appId: z.string().min(1).max(128),
  })
  .strict();

const retryPublishMcpInputSchema = portalMcpInputSchema(
  retryPublishToolInputSchema,
);

type RetryPublishToolInput = z.infer<typeof retryPublishToolInputSchema>;

export function registerRetryPublishTool(
  server: PortalMcpServer,
  context: PortalMcpToolContext,
) {
  server.registerTool(
    "retry_publish",
    {
      title: "Retry Publish",
      description: "Queue a new publish attempt for an explicitly approved failed publish.",
      inputSchema: retryPublishMcpInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async (input: RetryPublishToolInput) => {
      try {
        const app = await context.getAccessibleAppSummary(
          context.actor,
          input.appId,
        );
        if (app.sourceOfTruth !== "PORTAL_MANAGED_REPO" && app.sourceOfTruth !== "IMPORTED_REPOSITORY") {
          throw new PortalApiError(
            "ACTION_REQUIRED",
            "Open CU Launch for this app workflow.",
          );
        }

        return await recordPublishRequest(context, input, "retry_publish");
      } catch (error) {
        return portalToolFailure(error);
      }
    },
  );
}
