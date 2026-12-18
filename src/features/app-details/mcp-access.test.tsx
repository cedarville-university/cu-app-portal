import React from "react";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { McpAccess } from "./mcp-access";
vi.mock("./mcp-access-action", () => ({ mcpAccessAction: vi.fn() }));
it("separates plugin use from app management and lets the owner retry removals", () => {
  const { rerender } = render(<McpAccess appId="app" canGrant shares={[]} />);
  expect(screen.getByLabelText("Cedarville email")).toBeRequired();
  expect(screen.getByLabelText("Security group name")).toBeRequired();
  expect(screen.getByText(/cannot manage your app/)).toBeTruthy();
  rerender(<McpAccess appId="app" canGrant={false}
    shares={[{ kind: "Group", principalId: "id", label: "Employees", state: "REVOKING" }]} />);
  expect(screen.queryByText("Grant user access")).toBeNull();
  expect(screen.getByRole("button", { name: "Remove access for Employees" })).toHaveTextContent("Retry removal");
});
