// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { registerGetAppDiagnosticsTool } from "./get-app-diagnostics";
import { registerRestartAppTool } from "./restart-app";
import { registerVerifyAppDatabaseTool } from "./verify-app-database";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";
function fixture() {
  const tools = new Map<string, { config: any; handler: (input: unknown) => Promise<any> }>();
  const server = { registerTool: (name: string, config: unknown, handler: (input: unknown) => Promise<unknown>) => tools.set(name, { config, handler }) } as unknown as PortalMcpServer;
  const context = { actor: { userId: "owner" }, claimPortalRateLimit: vi.fn(), getAppDiagnostics: vi.fn().mockResolvedValue({ collectedAt: "now" }),
    restartApp: vi.fn().mockResolvedValue({ restartStatus: "UNKNOWN" }), verifyAppDatabase: vi.fn().mockResolvedValue({ outcome: "OBSERVED", applicationWorkflows: "UNVERIFIED" }) } as unknown as PortalMcpToolContext;
  registerGetAppDiagnosticsTool(server, context); registerRestartAppTool(server, context); registerVerifyAppDatabaseTool(server, context);
  return { tools, context };
}
describe("owner operation MCP adapters", () => {
  it("defaults database verification to connectivity and accepts no SQL or destination", async () => {
    const { tools, context } = fixture(); const tool = tools.get("verify_app_database")!;
    const input = { appId: "app", idempotencyKey: "00000000-0000-4000-8000-000000000001" };
    await tool.handler(input);
    expect(context.verifyAppDatabase).toHaveBeenCalledWith("owner", "app", "CONNECTIVITY", input.idempotencyKey);
    expect((await tool.handler({ ...input, sql: "SELECT business_data" })).isError).toBe(true);
    expect((await tool.handler({ ...input, mode: "SHELL" })).isError).toBe(true);
    expect(context.verifyAppDatabase).toHaveBeenCalledTimes(1);
  });
  it("advertises read diagnostics separately from consequential restart/write capability", () => {
    const { tools } = fixture();
    expect(tools.get("get_app_diagnostics")!.config.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    for (const name of ["restart_app", "verify_app_database"]) expect(tools.get(name)!.config.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
  });
});
