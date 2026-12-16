import { ownedPageSize } from "@/features/app-requests/list-owned-apps";
import { z } from "zod/v3";
import {
  portalMcpInputSchema,
  portalToolFailure,
  portalToolSuccess,
} from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

export const listMyAppsToolInputSchema = z.object({ offset: z.number().int().min(0).max(2147483600).optional() }).strict();

const listMyAppsMcpInputSchema = portalMcpInputSchema(
  listMyAppsToolInputSchema,
);

export function registerListMyAppsTool(
  server: PortalMcpServer,
  context: PortalMcpToolContext,
) {
  server.registerTool(
    "list_my_apps",
    {
      title: "List My Apps",
      description: "List concise summaries of apps owned by the signed-in actor, including administrators. Follow nextOffset until null before matching a name or reporting the total.",
      inputSchema: listMyAppsMcpInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ offset = 0 }: z.infer<typeof listMyAppsToolInputSchema>) => {
      try {
        await context.claimPortalRateLimit(context.actor.userId, "read");
        const page = await context.listOwnedAppSummaries(context.actor, offset);
        const apps = page.slice(0, ownedPageSize);
        const nextOffset = page.length > ownedPageSize ? offset + ownedPageSize : null;
        return portalToolSuccess(
          { apps, nextOffset },
          `Found ${apps.length} owned app${apps.length === 1 ? "" : "s"} on this page.${nextOffset !== null ? " Continue with offset " + nextOffset + "." : ""}`,
        );
      } catch (error) {
        return portalToolFailure(error);
      }
    },
  );
}
