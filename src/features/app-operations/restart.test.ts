// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { restartApp } from "./restart";

const app = { id: "app", userId: "owner", azureResourceGroup: "rg-apps", azureWebAppName: "app-one",
  azureDefaultHostName: "app-one.azurewebsites.net", primaryPublishUrl: "https://app-one.azurewebsites.net", template: { slug: "web-app" } };
function fixture() {
  return { authorize: vi.fn().mockResolvedValue(app), metadata: vi.fn().mockResolvedValue({ exists: true }),
    claim: vi.fn().mockResolvedValue({ id: "op", token: "lease", replayed: false }), assertClaim: vi.fn(), markDispatch: vi.fn(), finish: vi.fn(),
    dispatch: vi.fn(async (_target, authorize) => { await authorize(); }),
    health: vi.fn().mockResolvedValue({ status: "HEALTHY", checkedAt: new Date().toISOString() }), audit: vi.fn() };
}
describe("owner restart", () => {
  it("reauthorizes after token acquisition and distinguishes recovered from accepted", async () => {
    const deps = fixture();
    const result = await restartApp("owner", "app", "key", deps as never);
    expect(result).toMatchObject({ restartStatus: "RECOVERED", operationId: "op", deploymentDispatched: false });
    expect(deps.authorize).toHaveBeenCalledTimes(3);
    expect(deps.markDispatch.mock.invocationCallOrder[0]).toBeLessThan(deps.dispatch.mock.invocationCallOrder[0]);
    expect(deps.assertClaim).toHaveBeenCalled();
    expect(deps.finish).toHaveBeenCalledWith(expect.anything(), "app", result, false);
  });
  it("returns UNKNOWN and keeps exclusion on an uncertain provider response", async () => {
    const deps = fixture(); deps.dispatch.mockRejectedValue(new Error("secret raw body"));
    const result = await restartApp("owner", "app", "key", deps as never);
    expect(result.restartStatus).toBe("UNKNOWN"); expect(JSON.stringify(result)).not.toContain("secret");
    expect(deps.finish).toHaveBeenCalledWith(expect.anything(), "app", result, true);
    expect(deps.health).not.toHaveBeenCalled();
  });
  it("replays a durable operation without dispatch after cache expiry", async () => {
    const deps = fixture(); deps.claim.mockResolvedValue({ id: "op", replayed: true, record: { phase: "UNKNOWN", safeResult: { restartStatus: "UNKNOWN", operationId: "op" } } } as never);
    expect(await restartApp("owner", "app", "key", deps as never)).toMatchObject({ restartStatus: "UNKNOWN", replayed: true });
    expect(deps.dispatch).not.toHaveBeenCalled(); expect(deps.health).not.toHaveBeenCalled();
  });
  it("denies a revoked owner before mutation", async () => {
    const deps = fixture(); deps.authorize.mockResolvedValueOnce(app).mockRejectedValue(new Error("not found"));
    await expect(restartApp("owner", "app", "key", deps as never)).rejects.toThrow("not found");
    expect(deps.dispatch).not.toHaveBeenCalled();
  });
  it("does not call HTTP 200 healthy when the health probe fails", async () => {
    const deps = fixture(); deps.health.mockResolvedValue({ status: "UNHEALTHY", checkedAt: new Date().toISOString() });
    expect(await restartApp("owner", "app", "key", deps as never)).toMatchObject({ restartStatus: "UNHEALTHY" });
  });
});
