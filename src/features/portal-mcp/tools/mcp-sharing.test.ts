import { beforeEach, expect, it, vi } from "vitest";
import { registerMcpSharingTools } from "./mcp-sharing";

const mocks = vi.hoisted(() => ({
  sharingApp: vi.fn(), changeMcpAccess: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(),
  findEligibleUserByEmail: vi.fn(), searchGroups: vi.fn(), getSecurityGroup: vi.fn(),
}));
vi.mock("@/features/mcp-servers/sharing", () => mocks);
vi.mock("@/features/directory/runtime", () => ({ getPortalDirectory: () => mocks }));
vi.mock("@/lib/db", () => ({ prisma: { mcpShare: mocks } }));
const id = "10000000-aaaa-4aaa-bbbb-000000000001";
const base = { appId: "test", idempotencyKey: "20000000-aaaa-4aaa-bbbb-000000000002" };
const active = { principalId: id, kind: "User", state: "ACTIVE", label: "a@cedarville.edu" };
function fixture() {
  const registerTool = vi.fn();
  const claimPortalRateLimit = vi.fn();
  const execute = vi.fn(async options => {
    await options.claimRateLimit();
    return { value: await options.execute(), operation: { execution: "EXECUTED" } };
  });
  registerMcpSharingTools({ registerTool } as never, {
    actor: { userId: "owner" }, executeIdempotentMutationWithMetadata: execute, claimPortalRateLimit,
  } as never);
  const call = (name: string, args: unknown) => registerTool.mock.calls.find(([tool]) => tool === name)![2](args);
  return { call, execute, claimPortalRateLimit };
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.findUnique.mockResolvedValue(active);
  mocks.findEligibleUserByEmail.mockResolvedValue({ email: active.label, entraOid: id });
});

it("scopes managed recipients and directory lookup to the owner", async () => {
  const { call } = fixture();
  mocks.findMany.mockResolvedValue([active]);
  mocks.searchGroups.mockResolvedValue([{ id, displayName: "Staff" }]);
  expect((await call("list_mcp_access", { appId: "test" })).structuredContent.recipients).toEqual([active]);
  expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { appRequestId: "test", state: { not: "REVOKED" } } }));
  await call("search_mcp_groups", { appId: "test", query: "Staff" });
  expect(mocks.searchGroups).toHaveBeenCalledWith("Staff");
  expect(mocks.sharingApp).toHaveBeenCalledWith("test", "owner");
});
it("denies nonowners before directory, access or replay lookups", async () => {
  mocks.sharingApp.mockRejectedValue(Error("private"));
  const { call, execute } = fixture();
  for (const [name, args] of Object.entries({
    list_mcp_access: { appId: "test" }, search_mcp_groups: { appId: "test", query: "IT" },
    grant_mcp_access: { ...base, email: active.label }, revoke_mcp_access: { ...base, principalId: id },
  })) expect((await call(name, args)).structuredContent.code).toBe("NOT_FOUND");
  for (const fn of [execute, mocks.findMany, mocks.searchGroups, mocks.findUnique]) expect(fn).not.toHaveBeenCalled();
});
it("rejects ambiguous, external and forged grants", async () => {
  const { call, execute } = fixture();
  for (const args of [{}, { email: active.label, groupId: id }, { email: "test@example.com" }, { email: active.label, operator: true }])
    expect((await call("grant_mcp_access", { ...base, ...args })).isError).toBe(true);
  expect(execute).not.toHaveBeenCalled();
});
it("resolves eligible users and applies an idempotent, rate-limited owner grant", async () => {
  const { call, execute, claimPortalRateLimit } = fixture();
  const result = await call("grant_mcp_access", { ...base, email: "A@cedarville.edu" });
  expect(mocks.findEligibleUserByEmail).toHaveBeenCalledWith(active.label);
  expect(mocks.changeMcpAccess).toHaveBeenCalledWith("test", "owner", { operation: "SHARE", principalId: id, kind: "User", label: active.label });
  expect(execute).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: "owner", operation: "grant_mcp_access", idempotencyKey: base.idempotencyKey, input: { appId: "test", email: "A@cedarville.edu" } }));
  expect(claimPortalRateLimit).toHaveBeenCalledWith("owner", "change_mcp_access");
  expect(result.structuredContent.matches).toBe(true);
});
it("checks security group eligibility and never grants on a directory failure", async () => {
  mocks.getSecurityGroup.mockRejectedValueOnce(Error("secret")).mockResolvedValue({ id, displayName: "Staff" });
  const { call } = fixture();
  const response = await call("grant_mcp_access", { ...base, groupId: id });
  expect(response.isError).toBe(true);
  expect(JSON.stringify(response)).not.toContain("secret");
  expect(mocks.changeMcpAccess).not.toHaveBeenCalled();
  await call("grant_mcp_access", { ...base, groupId: id, idempotencyKey: id });
  expect(mocks.changeMcpAccess).toHaveBeenCalledWith("test", "owner", { operation: "SHARE", kind: "Group", principalId: id, label: "Staff" });
});
it("removes only a recorded assignment and reports a later change on replay", async () => {
  const { call, execute } = fixture();
  mocks.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(active).mockResolvedValueOnce({ ...active, state: "REVOKED" });
  expect((await call("revoke_mcp_access", { ...base, principalId: id })).isError).toBe(true);
  expect(mocks.changeMcpAccess).not.toHaveBeenCalled();
  const input = { ...base, principalId: id, idempotencyKey: id };
  expect((await call("revoke_mcp_access", input)).structuredContent.matches).toBe(true);
  expect(mocks.changeMcpAccess).toHaveBeenCalledWith("test", "owner", { operation: "REVOKE", principalId: id });
  execute.mockResolvedValueOnce({ value: { principalId: id }, operation: { execution: "REPLAYED" } });
  expect((await call("revoke_mcp_access", input)).structuredContent.matches).toBe(false);
  expect(mocks.changeMcpAccess).toHaveBeenCalledTimes(1);
});
