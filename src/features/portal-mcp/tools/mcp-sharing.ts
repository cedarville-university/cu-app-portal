import { z } from "zod/v3";
import { getPortalDirectory } from "@/features/directory/runtime";
import { changeMcpAccess, sharingApp } from "@/features/mcp-servers/sharing";
import { PortalApiError } from "@/features/portal-api/errors";
import { prisma } from "@/lib/db";
import { portalMcpInputSchema, portalToolFailure, portalToolSuccess } from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

const target = z.object({ appId: z.string().min(1).max(128) }).strict();
const search = target.extend({ query: z.string().trim().min(2).max(100) });
const write = target.extend({ idempotencyKey: z.string().uuid() });
const grant = write.extend({
  email: z.string().trim().email().max(254).regex(/@cedarville\.edu$/i).optional(),
  groupId: z.string().uuid().optional(),
});
const revoke = write.extend({ principalId: z.string().uuid() });
const fields = { principalId: true, label: true, kind: true, state: true } as const;
const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const invalid = () => new PortalApiError("INVALID_INPUT", "Check the app and recipient. Provide exactly one Cedarville email or security group ID for a grant.");

export function registerMcpSharingTools(server: PortalMcpServer, context: PortalMcpToolContext) {
  const actor = context.actor.userId;
  async function authorize(appId: string) {
    await context.claimPortalRateLimit(actor, "read");
    try {
      await sharingApp(appId, actor);
    } catch {
      throw new PortalApiError("NOT_FOUND", "Sharing is unavailable. Use a published MCP server you own.");
    }
  }
  server.registerTool("list_mcp_access", {
    title: "List MCP server access",
    description: "Owner only. List CU Launch recipient assignments and pending changes. Excludes the owner, external grants and ChatGPT sharing.",
    inputSchema: portalMcpInputSchema(target), annotations: read,
  }, async input => {
    try {
      const { appId } = target.parse(input);
      await authorize(appId);
      const recipients = await prisma.mcpShare.findMany({
        where: { appRequestId: appId, state: { not: "REVOKED" } }, select: fields, orderBy: { principalId: "asc" },
      });
      return portalToolSuccess({ appId, recipients }, `CU Launch has ${recipients.length} recipient assignments, including pending changes.`);
    } catch (error) { return portalToolFailure(error); }
  });
  server.registerTool("search_mcp_groups", {
    title: "Find groups for MCP server access",
    description: "Owner only. Find up to 25 Entra group candidates by name prefix. Confirm the exact group. Security eligibility is checked at grant time.",
    inputSchema: portalMcpInputSchema(search), annotations: { ...read, openWorldHint: true },
  }, async input => {
    try {
      const { appId, query } = search.parse(input);
      await authorize(appId);
      const groups = await getPortalDirectory().searchGroups(query);
      return portalToolSuccess({ appId, groups }, "Choose a security group by ID. Only direct members are included.");
    } catch (error) { return portalToolFailure(error); }
  });

  async function change(input: unknown, granting: boolean) {
    try {
      const parsed = (granting ? grant : revoke).safeParse(input);
      if (!parsed.success) throw invalid();
      const { appId, idempotencyKey, ...recipient } = parsed.data;
      if (!("principalId" in recipient) && Boolean(recipient.email) === Boolean(recipient.groupId)) throw invalid();
      await authorize(appId);
      const operation = granting ? "grant_mcp_access" : "revoke_mcp_access";
      const receipt = await context.executeIdempotentMutationWithMetadata({
        actorUserId: actor, operation, idempotencyKey, input: { appId, ...recipient },
        expiresInSeconds: 604800,
        claimRateLimit: () => context.claimPortalRateLimit(actor, "change_mcp_access"),
        resultReferences: () => ({ appRequestId: appId }),
        execute: async () => {
          if ("principalId" in recipient) {
            const principalId = recipient.principalId.toLowerCase();
            const existing = await prisma.mcpShare.findUnique({
              where: { appRequestId_principalId: { appRequestId: appId, principalId } }, select: fields,
            });
            if (!existing) throw new PortalApiError("NOT_FOUND", "Select a recipient from list_mcp_access.");
            await changeMcpAccess(appId, actor, { operation: "REVOKE", principalId });
            return { principalId };
          }
          const directory = getPortalDirectory();
          if (recipient.email) {
            const user = await directory.findEligibleUserByEmail(recipient.email.toLowerCase());
            if (!user) throw new PortalApiError("INVALID_INPUT", "No eligible Cedarville account found.");
            await changeMcpAccess(appId, actor, { operation: "SHARE", principalId: user.entraOid, kind: "User", label: user.email });
            return { principalId: user.entraOid };
          }
          const group = await directory.getSecurityGroup(recipient.groupId!);
          await changeMcpAccess(appId, actor, { operation: "SHARE", principalId: group.id, kind: "Group", label: group.displayName });
          return { principalId: group.id };
        },
      });
      const current = await prisma.mcpShare.findUnique({
        where: { appRequestId_principalId: { appRequestId: appId, principalId: receipt.value.principalId } }, select: fields,
      });
      const matches = current?.state === (granting ? "ACTIVE" : "REVOKED");
      return portalToolSuccess({ appId, recipient: current, matches, operation: receipt.operation },
        !matches ? "Current access differs from the requested state. Check list_mcp_access before retrying."
          : granting ? "Server access is active. Share the plugin separately in ChatGPT and ask the recipient to connect."
          : "Assignment removed. Other grants and unexpired tokens may still allow access.");
    } catch (error) { return portalToolFailure(error); }
  }
  server.registerTool("grant_mcp_access", {
    title: "Grant MCP server access",
    description: "Owner only. Grant a confirmed Cedarville email or security group ID access to server tools, including permitted writes. Does not grant app management or share a ChatGPT plugin. Use a fresh UUID for each intended change.",
    inputSchema: portalMcpInputSchema(grant), annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, input => change(input, true));
  server.registerTool("revoke_mcp_access", {
    title: "Remove MCP server access",
    description: "Owner only. Remove a confirmed CU Launch assignment by principalId from list_mcp_access. Other grants, current tokens and ChatGPT sharing are separate. Use a fresh UUID per change.",
    inputSchema: portalMcpInputSchema(revoke), annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, input => change(input, false));
}
