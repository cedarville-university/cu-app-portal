import { z } from "zod/v3";
import { ownedMcpServer, registerCallback } from "@/features/mcp-servers/enrollment";
import { validCallback } from "@/features/mcp-servers/enrollment-policy";
import { PortalApiError } from "@/features/portal-api/errors";
import { portalMcpInputSchema, portalToolFailure, portalToolSuccess } from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

const schema = z
  .object({
    appId: z.string().min(1).max(128),
    callbackUrl: z.string().max(200),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export function registerMcpCallbackTool(server: PortalMcpServer, context: PortalMcpToolContext) {
  server.registerTool(
    "register_mcp_callback",
    {
      title: "Connect a CU Launch MCP server to ChatGPT",
      description:
        "Register the exact callback from the owner's private ChatGPT custom MCP connection after publishing. Never pass a sign-in response, code or token. This does not sign in or verify the plugin.",
      inputSchema: portalMcpInputSchema(schema),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (input: z.infer<typeof schema>) => {
      try {
        const parsed = schema.safeParse(input);
        if (!parsed.success || !validCallback(parsed.data.callbackUrl))
          throw new PortalApiError(
            "INVALID_INPUT",
            "Use the exact ChatGPT callback URL from the connection settings.",
          );
        const { appId, callbackUrl, idempotencyKey } = parsed.data;
        const actorUserId = context.actor.userId;
        const serverRecord = await ownedMcpServer(appId, actorUserId);
        const result = await context.executeIdempotentMutationWithMetadata({
          actorUserId,
          operation: "register_mcp_callback",
          idempotencyKey,
          input: { appId, callbackUrl },
          expiresInSeconds: 604800,
          claimRateLimit: () => context.claimPortalRateLimit(actorUserId, "register_mcp_callback"),
          resultReferences: () => ({ appRequestId: appId }),
          execute: () => registerCallback(appId, actorUserId, callbackUrl),
        });
        return portalToolSuccess(
          { ...result.value, operation: result.operation,
            ...(result.operation.execution === "REPLAYED" ? { callbackRegistered: serverRecord.chatGptCallback === callbackUrl } : {}) },
          result.operation.execution === "REPLAYED" ? "Returning the current callback registration. Sign-in and tool verification are still separate."
            : "Callback registered. Select Connect in ChatGPT, sign in with Cedarville and run get_server_info.",
        );
      } catch (error) {
        return portalToolFailure(error);
      }
    },
  );
}
