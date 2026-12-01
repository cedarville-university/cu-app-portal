import { describe, expect, it, vi } from "vitest";
import { PortalApiError } from "@/features/portal-api/errors";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";
import { registerRefreshAppStatusTool } from "./refresh-app-status";

const input = { appId: "app", idempotencyKey: "00000000-0000-4000-8000-000000000001" };
function fixture() {
  let invoke!: (input: unknown) => Promise<unknown>;
  const context = {
    actor: { userId: "owner" },
    getAccessibleAppSummary: vi.fn().mockResolvedValue({ id: "app", database: { addDatabase: { allowed: true } } }),
    refreshAppStatusForActor: vi.fn().mockResolvedValue({ outcome: "RECONCILED", observedAt: "2026-12-01T12:00:00Z", deploymentDispatched: false }),
    claimPortalRateLimit: vi.fn(),
    executeIdempotentMutationWithMetadata: vi.fn(async (options: { execute: () => Promise<unknown>; claimRateLimit: () => Promise<void> }) => {
      await options.claimRateLimit();
      return { value: await options.execute(), operation: { execution: "EXECUTED", id: "op", completedAt: "2026-12-01T12:00:00Z" } };
    }),
  };
  const server = { registerTool: vi.fn((_name, _config, handler) => { invoke = handler; }) };
  registerRefreshAppStatusTool(server as unknown as PortalMcpServer, context as unknown as PortalMcpToolContext);
  return { context, server, invoke: (value: unknown = input) => invoke(value) };
}

describe("refresh_app_status adapter", () => {
  it("returns reconciled state, database eligibility and operation evidence", async () => {
    const f = fixture();
    expect(await f.invoke()).toMatchObject({ structuredContent: { outcome: "RECONCILED", deploymentDispatched: false,
      app: { database: { addDatabase: { allowed: true } } }, operation: { execution: "EXECUTED" } } });
    expect(f.context.refreshAppStatusForActor).toHaveBeenCalledWith({ requestId: "app", actorUserId: "owner" });
    expect(f.server.registerTool).toHaveBeenCalledWith("refresh_app_status", expect.objectContaining({
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } }), expect.any(Function));
  });

  it("reauthorizes before a cached response and denies inaccessible apps quietly", async () => {
    const f = fixture();
    f.context.getAccessibleAppSummary.mockRejectedValue(new PortalApiError("NOT_FOUND", "App not found."));
    expect(await f.invoke()).toMatchObject({ isError: true, structuredContent: { code: "NOT_FOUND" } });
    expect(f.context.executeIdempotentMutationWithMetadata).not.toHaveBeenCalled();
  });

  it.each([{ ...input, markFailed: true }, { ...input, appId: "" }, { ...input, idempotencyKey: "bad" }, { ...input, url: "http://localhost" }])("rejects caller-selected mutation options %j", async value => {
    const f = fixture();
    expect(await f.invoke(value)).toMatchObject({ isError: true, structuredContent: { code: "INVALID_INPUT" } });
    expect(f.context.refreshAppStatusForActor).not.toHaveBeenCalled();
    expect(f.context.getAccessibleAppSummary).not.toHaveBeenCalled();
  });

  it("labels replay as historical and returns only the recorded observation", async () => {
    const f = fixture();
    f.context.executeIdempotentMutationWithMetadata.mockResolvedValue({ value: { outcome: "WAITING", observedAt: "2026-12-01T11:00:00Z" },
      operation: { id: "old", execution: "REPLAYED", completedAt: "2026-12-01T11:00:00Z" } });
    const result = await f.invoke();
    expect(result).toMatchObject({ structuredContent: { outcome: "WAITING", operation: { execution: "REPLAYED" } } });
    expect(JSON.stringify(result)).toMatch(/historical/i);
    expect(f.context.refreshAppStatusForActor).not.toHaveBeenCalled();
  });

  it("stops before provider inspection when the actor limit is exhausted", async () => {
    const f = fixture();
    f.context.claimPortalRateLimit.mockRejectedValue(new PortalApiError("RATE_LIMITED", "Wait", 30));
    expect(await f.invoke()).toMatchObject({ isError: true, structuredContent: { code: "RATE_LIMITED", retryAfterSeconds: 30 } });
    expect(f.context.refreshAppStatusForActor).not.toHaveBeenCalled();
  });
});
