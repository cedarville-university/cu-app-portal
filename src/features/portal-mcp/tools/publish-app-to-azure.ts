import { z } from "zod/v3";
import { recordPublishRequest } from "../publish-request";
import { PortalApiError } from "@/features/portal-api/errors";
import {
  portalMcpInputSchema,
  portalToolFailure,
} from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

export const publishAppToAzureToolInputSchema = z
  .object({
    idempotencyKey: z.string().uuid(),
    appId: z.string().min(1).max(128),
  })
  .strict();

const publishAppToAzureMcpInputSchema = portalMcpInputSchema(
  publishAppToAzureToolInputSchema,
);

type PublishAppToAzureToolInput = z.infer<
  typeof publishAppToAzureToolInputSchema
>;

export function registerPublishAppToAzureTool(
  server: PortalMcpServer,
  context: PortalMcpToolContext,
) {
  server.registerTool(
    "publish_app_to_azure",
    {
      title: "Publish App to Azure",
      description: "Queue an explicit initial publish or republish to Azure.",
      inputSchema: publishAppToAzureMcpInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async (input: PublishAppToAzureToolInput) => {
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

        return await recordPublishRequest(context, input, "publish_app_to_azure");
      } catch (error) {
        return portalToolFailure(error);
      }
    },
  );
}
