import { describe, expect, it, vi } from "vitest";
import { PortalApiError } from "@/features/portal-api/errors";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";
import { registerAddAppDatabaseTool, addAppDatabaseToolInputSchema } from "./add-app-database";

const input = { appId: "app-1", idempotencyKey: "00000000-0000-4000-8000-000000000001" };
function fixture() {
  let handler!: (input: unknown) => Promise<unknown>;
  let config!: { annotations: Record<string, boolean> };
  const server = { registerTool: vi.fn((_name, c, h) => { config = c; handler = h; }) };
  const cached = new Map<string, unknown>();
  const context = {
    actor: { userId: "owner", isAdmin: false },
    getAccessibleAppSummary: vi.fn().mockResolvedValue({ id: input.appId, sourceOfTruth: "PORTAL_MANAGED_REPO" }),
    addAppDatabaseForActor: vi.fn().mockResolvedValue({ status: "READY", additionOutcome: "PROVISIONED" }),
    claimPortalRateLimit: vi.fn().mockResolvedValue(undefined),
    executeIdempotentMutationWithMetadata: vi.fn(async (options: { idempotencyKey: string; claimRateLimit: () => Promise<void>; execute: () => Promise<unknown> }) => {
      const operation = { id: "operation-1", completedAt: "2026-12-01T12:00:00.000Z" };
      if (cached.has(options.idempotencyKey)) return { value: cached.get(options.idempotencyKey), operation: { ...operation, execution: "REPLAYED" } };
      await options.claimRateLimit();
      const result = await options.execute(); cached.set(options.idempotencyKey, result);
      return { value: result, operation: { ...operation, execution: "EXECUTED" } };
    }),
  };
  registerAddAppDatabaseTool(server as unknown as PortalMcpServer, context as unknown as PortalMcpToolContext);
  return { context, server, config, invoke: (value: unknown = input) => handler(value) };
}

describe("add_app_database MCP tool", () => {
  it("registers a consequential mutation and returns infrastructure status with application guidance", async () => {
    const f = fixture();
    expect(f.server.registerTool).toHaveBeenCalledWith("add_app_database", expect.any(Object), expect.any(Function));
    expect(f.config.annotations).toEqual({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    const result = await f.invoke();
    expect(result).toMatchObject({ structuredContent: { appId: input.appId, databaseProvider: "postgresql",
      publishingSetupStatus: "READY", deploymentDispatched: false, applicationChangesRequired: true } });
    expect(result).toMatchObject({ structuredContent: { additionOutcome: "PROVISIONED", operation: { execution: "EXECUTED" } } });
    expect(JSON.stringify(result)).toMatch(/DATABASE_URL/);
    expect(JSON.stringify(result)).toMatch(/migration/i);
    expect(JSON.stringify(result)).toMatch(/deployment-manifest.json/);
    expect(JSON.stringify(result)).not.toMatch(/postgresql:\/\//);
    expect(f.context.addAppDatabaseForActor).toHaveBeenCalledWith({ requestId: input.appId,
      actorUserId: "owner", source: "codex-mcp", portalOperation: "add_app_database", idempotencyKey: input.idempotencyKey });
  });

  it("replays the same operation without provisioning or charging the limit twice", async () => {
    const f = fixture();
    expect(await f.invoke()).toMatchObject({ structuredContent: { operation: { execution: "EXECUTED" } } });
    expect(await f.invoke()).toMatchObject({ structuredContent: { additionOutcome: "PROVISIONED", operation: { execution: "REPLAYED" } } });
    expect(f.context.addAppDatabaseForActor).toHaveBeenCalledOnce();
    expect(f.context.claimPortalRateLimit).toHaveBeenCalledOnce();
    expect(f.context.claimPortalRateLimit).toHaveBeenCalledWith("owner", "add_app_database");
    expect(f.context.executeIdempotentMutationWithMetadata).toHaveBeenCalledWith(expect.objectContaining({
      operation: "add_app_database", actorUserId: "owner", input: { appId: input.appId }, expiresInSeconds: 604800,
    }));
  });

  it("reauthorizes before serving even a cached result", async () => {
    const f = fixture(); await f.invoke();
    f.context.getAccessibleAppSummary.mockRejectedValueOnce(new PortalApiError("NOT_FOUND", "App not found."));
    expect(await f.invoke()).toMatchObject({ isError: true, structuredContent: { code: "NOT_FOUND" } });
    expect(f.context.executeIdempotentMutationWithMetadata).toHaveBeenCalledOnce();
  });

  it("does not claim a completed database when provider setup needs repair", async () => {
    const f = fixture(); f.context.addAppDatabaseForActor.mockResolvedValue({ status: "NEEDS_REPAIR" });
    expect(await f.invoke()).toMatchObject({ structuredContent: { publishingSetupStatus: "NEEDS_REPAIR" } });
  });

  it("does not invent an addition outcome for legacy cached results", async () => {
    const f = fixture();
    f.context.addAppDatabaseForActor.mockResolvedValue({ status: "READY" });
    expect(await f.invoke()).toMatchObject({ structuredContent: { additionOutcome: null } });
  });

  it("does not provision after rate-limit denial and redacts provider exceptions", async () => {
    const f = fixture();
    f.context.claimPortalRateLimit.mockRejectedValueOnce(new PortalApiError("RATE_LIMITED", "Too many requests.", 60));
    expect(await f.invoke()).toMatchObject({ isError: true, structuredContent: { code: "RATE_LIMITED" } });
    expect(f.context.addAppDatabaseForActor).not.toHaveBeenCalled();
    f.context.addAppDatabaseForActor.mockRejectedValueOnce(new Error("private provider payload"));
    const result = await f.invoke();
    expect(result).toMatchObject({ isError: true, structuredContent: { code: "PROVIDER_FAILURE" } });
    expect(JSON.stringify(result)).not.toContain("private provider payload");
  });

  it("rejects malformed or extra input, including credentials, before dependency calls", async () => {
    for (const value of [{ ...input, databaseUrl: "secret" }, { ...input, idempotencyKey: "bad" }, { ...input, appId: "" }]) {
      expect(addAppDatabaseToolInputSchema.safeParse(value).success).toBe(false);
      const f = fixture();
      expect(await f.invoke(value)).toMatchObject({ isError: true, structuredContent: { code: "INVALID_INPUT" } });
      expect(f.context.getAccessibleAppSummary).not.toHaveBeenCalled();
    }
  });
});
