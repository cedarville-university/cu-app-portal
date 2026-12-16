import { it, expect, vi, beforeEach } from "vitest";
import { registerMcpCallbackTool } from "./register-mcp-callback";
import { ownedMcpServer, registerCallback } from "@/features/mcp-servers/enrollment";
import { PortalApiError } from "@/features/portal-api/errors";

vi.mock("@/features/mcp-servers/enrollment", () => ({
  ownedMcpServer: vi.fn(),
  registerCallback: vi.fn(async () => ({ callbackRegistered: true })),
}));
const input = {
  appId: "app",
  callbackUrl: "https://chatgpt.com/connector/oauth/abcdef_0123",
  idempotencyKey: "2c802726-5b12-472d-be49-c6a116a12e4a",
};
function fixture() {
  const registerTool = vi.fn();
  const claimPortalRateLimit = vi.fn();
  const executeIdempotentMutationWithMetadata = vi.fn(async (options) => {
    await options.claimRateLimit();
    return { value: await options.execute(), operation: { execution: "EXECUTED" } };
  });
  registerMcpCallbackTool(
    { registerTool } as never,
    { actor: { userId: "owner" }, executeIdempotentMutationWithMetadata, claimPortalRateLimit } as never,
  );
  const [name, config, call] = registerTool.mock.calls[0];
  return { name, config, call, executeIdempotentMutationWithMetadata, claimPortalRateLimit };
}
beforeEach(() => vi.clearAllMocks());
it("uses the authenticated actor and app-scoped replay input", async () => {
  const f = fixture();
  expect(f.name).toBe("register_mcp_callback");
  expect(f.config.annotations.readOnlyHint).toBe(false);
  expect(await f.call(input)).toMatchObject({ structuredContent: { callbackRegistered: true } });
  expect(f.claimPortalRateLimit).toHaveBeenCalledWith("owner", f.name);
  expect(f.executeIdempotentMutationWithMetadata).toHaveBeenCalledWith(
    expect.objectContaining({
      actorUserId: "owner",
      operation: f.name,
      idempotencyKey: input.idempotencyKey,
      input: { appId: "app", callbackUrl: input.callbackUrl },
    }),
  );
  expect(registerCallback).toHaveBeenCalledWith("app", "owner", input.callbackUrl);
});
it("does not reveal cached results to a former owner or record sign-in responses", async () => {
  const f = fixture();
  expect(await f.call({ ...input, callbackUrl: input.callbackUrl + "?code=secret" })).toMatchObject({
    structuredContent: { code: "INVALID_INPUT" },
  });
  expect(await f.call({ ...input, userId: "forged" })).toMatchObject({
    structuredContent: { code: "INVALID_INPUT" },
  });
  vi.mocked(ownedMcpServer).mockRejectedValueOnce(new PortalApiError("NOT_FOUND", "Server not found."));
  expect(await f.call(input)).toMatchObject({ structuredContent: { code: "NOT_FOUND" } });
  expect(f.executeIdempotentMutationWithMetadata).not.toHaveBeenCalled();
});
