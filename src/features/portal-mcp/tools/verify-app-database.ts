import { z } from "zod/v3";
import { portalMcpInputSchema, portalToolFailure, portalToolSuccess } from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";
const schema = z.object({ appId: z.string().min(1).max(128), mode: z.enum(["CONNECTIVITY", "SYNTHETIC_PERSISTENCE"]).default("CONNECTIVITY"), idempotencyKey: z.string().uuid() }).strict();
export function registerVerifyAppDatabaseTool(server: PortalMcpServer, context: PortalMcpToolContext) {
  server.registerTool("verify_app_database", { title: "Verify App Database", description: "Owner/admin runtime PostgreSQL check through an opted-in, published adapter. Defaults to CONNECTIVITY (SELECT 1, no target database writes). SYNTHETIC_PERSISTENCE requires explicit synthetic-write intent and a pre-migrated diagnostics table; commit/read/cleanup have separate outcomes. Never verifies business workflows. No credentials, shell or deployment. Reuse one UUID after uncertainty; replay is historical and never sends another probe. Unsupported older code returns an integration handoff.",
    inputSchema: portalMcpInputSchema(schema), annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true } }, async (raw: z.input<typeof schema>) => {
      try { const input = schema.parse(raw);
        const result = await context.verifyAppDatabase(context.actor.userId, input.appId, input.mode, input.idempotencyKey);
        return portalToolSuccess(result, `Database check: ${result.outcome}. Application workflows remain unverified.`);
      } catch (error) { return portalToolFailure(error); }
    });
}
