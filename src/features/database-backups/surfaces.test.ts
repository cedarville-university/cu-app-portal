// @vitest-environment node
import { expect, it, vi } from "vitest";
import { registerBackupTools } from "@/features/portal-mcp/tools/backups";
import { canOpenAppDetailsSection } from "@/features/app-details/sections";
import type {
  PortalMcpServer,
  PortalMcpToolContext,
} from "@/features/portal-mcp/server";
it("keeps the owner backup section private even for administrators", () => {
  expect(
    canOpenAppDetailsSection(
      "backups",
      { userId: "owner", publishStatus: "SUCCEEDED" },
      "admin",
      true,
    ),
  ).toBe(false);
});
it("registers all four tools and refuses caller-selected targets", async () => {
  const registerTool = vi.fn();
  registerBackupTools(
    { registerTool } as unknown as PortalMcpServer,
    {
      actor: { userId: "owner" },
      claimPortalRateLimit: vi.fn(),
    } as unknown as PortalMcpToolContext,
  );
  expect(registerTool).toHaveBeenCalledTimes(4);
  for (const [, , handler] of registerTool.mock.calls)
    expect(
      (
        await handler({
          appId: "a",
          database: "other",
          idempotencyKey: crypto.randomUUID(),
        })
      ).isError,
    ).toBe(true);
});
