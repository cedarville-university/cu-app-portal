import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { McpConnectionCard } from "./mcp-connection-card";
import { buildMcpConnectionSummary } from "@/features/mcp-servers/connection-summary";
vi.mock("./mcp-callback-action", () => ({ registerMcpCallbackAction: vi.fn() }));
describe("MCP connection guidance", () => {
  it("only offers callback registration to the owner after a passed probe", () => {
    vi.stubEnv("AZURE_PUBLISH_MCP_SELF_SERVICE", "true");
    try {
      const record = {
        endpointUrl: "https://tools.azurewebsites.net/api/mcp",
        tenantId: "tenant",
        setupStatus: "READY",
        checkedAt: null,
        probeStatus: "PASSED",
      };
      const connection = buildMcpConnectionSummary(record, { published: true });
      const { rerender } = render(<McpConnectionCard connection={connection} />);
      expect(screen.queryByRole("button")).toBeNull();
      rerender(<McpConnectionCard ownerAppId="a" connection={connection} />);
      expect(screen.getByRole("button", { name: "Register callback" })).toBeTruthy();
      rerender(
        <McpConnectionCard
          ownerAppId="a"
          connection={buildMcpConnectionSummary(
            { ...record, callbackRegisteredAt: new Date() },
            { published: true },
          )}
        />,
      );
      expect(screen.getByRole("button", { name: "Repair sign-in access" })).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByText(/Callback registered/)).toBeTruthy();
      rerender(<McpConnectionCard connection={connection} adminView={{ callbackRegisteredAt: new Date() }} />);
      expect(screen.queryByRole("button")).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("does not invent an endpoint before setup and publishing", () => {
    render(<McpConnectionCard connection={null} />);
    expect(screen.getByText(/available after identity setup/)).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/Sites is not required/)).toBeTruthy();
  });
});
