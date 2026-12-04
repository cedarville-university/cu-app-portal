import { z } from "zod/v3";
import { portalMcpInputSchema, portalToolFailure, portalToolSuccess } from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

const schema = z.object({ appId: z.string().min(1).max(128), idempotencyKey: z.string().uuid() }).strict();
export function registerRestartAppTool(server: PortalMcpServer, context: PortalMcpToolContext) {
  server.registerTool("restart_app", { title: "Restart App",
    description: "Restart only the saved managed Azure Web App after an explicit user restart request. Owner/admin only. Briefly interrupts service, never deploys or repairs code, migrations or settings. Three restarts per app and actor per hour. Reuse the same UUID after uncertain responses; durable replay never dispatches again. UNKNOWN means inspect diagnostics, not retry with a new UUID automatically.",
    inputSchema: portalMcpInputSchema(schema), annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true } }, async (input: z.infer<typeof schema>) => {
    try { const { appId, idempotencyKey } = schema.parse(input);
      const result = await context.restartApp(context.actor.userId, appId, idempotencyKey);
      return portalToolSuccess(result, `Restart observation: ${result.restartStatus}. No deployment was dispatched.`);
    } catch (error) { return portalToolFailure(error); }
  });
}
