// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { verifyAppDatabase } from "./database-verification";
import { probeTargetFingerprint } from "./probe-auth";
const app = { id: "app", userId: "owner", azureResourceGroup: "rg", azureWebAppName: "app-one", azureDefaultHostName: "app-one.azurewebsites.net", primaryPublishUrl: "https://app-one.azurewebsites.net", publishAttempts: [{ id: "attempt", githubWorkflowRunId: "123" }], lastPublishedAt: new Date(0), publishStatus: "SUCCEEDED", publishingSetupStatus: "READY", submittedConfig: { databaseProvider: "postgresql" }, template: { slug: "web-app" }, sourceOfTruth: "PORTAL_MANAGED_REPO" };
function fixture() {
  const db = { appDatabaseVerification: { findUnique: vi.fn().mockResolvedValue(null), findFirst: vi.fn().mockResolvedValue({ consumedAt: new Date() }), count: vi.fn().mockResolvedValue(0), create: vi.fn(async ({ data }) => data), updateMany: vi.fn().mockResolvedValue({ count: 1 }) }, $executeRaw: vi.fn(), $transaction: vi.fn() };
  db.$transaction.mockImplementation(async fn => fn(db));
  return { db, budget: vi.fn(), authorize: vi.fn().mockResolvedValue(app), capability: vi.fn().mockResolvedValue({ syntheticPersistence: true, deploymentIdentity: "run:123" }),
    metadata: vi.fn().mockResolvedValue({ exists: true }), fetch: vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body); return Response.json({ ...body, connectivity: "PASSED", write: "NOT_REQUESTED", independentRead: "NOT_REQUESTED", cleanup: "NOT_REQUESTED", applicationWorkflows: "UNVERIFIED", runtimeDeploymentId: null });
    }) };
}
describe("runtime database verification", () => {
  it("rejects positive evidence without completed capability consumption", async () => {
    const deps = fixture(); deps.db.appDatabaseVerification.findFirst.mockResolvedValue(null as never);
    expect(await verifyAppDatabase("owner", "app", "CONNECTIVITY", "key", deps as never)).toMatchObject({ outcome: "UNKNOWN" });
  });
  it("rejects an independent read without a committed write", async () => {
    const deps = fixture(); deps.fetch.mockImplementation(async (_url, init) => Response.json({ ...JSON.parse(init.body), connectivity: "PASSED", write: "NOT_REQUESTED", independentRead: "PASSED", cleanup: "PASSED", applicationWorkflows: "UNVERIFIED", runtimeDeploymentId: null }));
    expect(await verifyAppDatabase("owner", "app", "SYNTHETIC_PERSISTENCE", "key", deps as never)).toMatchObject({ outcome: "UNKNOWN" });
  });
  it("reserves provider-read budget before unsupported manifest discovery", async () => {
    const deps = fixture(); deps.budget.mockRejectedValue(Object.assign(new Error("Cooldown"), { code: "RATE_LIMITED" }));
    await expect(verifyAppDatabase("owner", "app", "CONNECTIVITY", "key", deps as never)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(deps.capability).not.toHaveBeenCalled(); expect(deps.metadata).not.toHaveBeenCalled();
  });
  it("uses a fixed HTTPS target without redirects and returns no capability", async () => {
    const deps = fixture(); const result = await verifyAppDatabase("owner", "app", "CONNECTIVITY", "key", deps as never);
    expect(result).toMatchObject({ connectivity: "PASSED", applicationWorkflows: "UNVERIFIED", observedAt: expect.any(String) });
    expect(deps.fetch).toHaveBeenCalledWith("https://app-one.azurewebsites.net/api/cu-launch/diagnostics/database", expect.objectContaining({ redirect: "manual", method: "POST" }));
    expect(JSON.stringify(result)).not.toContain("capability");
  });
  it("returns UNSUPPORTED for old code without deploying it", async () => {
    const deps = fixture(); deps.capability.mockResolvedValue(null as never);
    expect(await verifyAppDatabase("owner", "app", "CONNECTIVITY", "key", deps as never)).toMatchObject({ outcome: "UNSUPPORTED" });
    expect(deps.fetch).not.toHaveBeenCalled();
  });
  it("returns inconclusive evidence without dispatch when the newest deployment cannot be confirmed", async () => {
    const deps = fixture(); deps.capability.mockRejectedValue(new Error("untrusted provider detail"));
    const result = await verifyAppDatabase("owner", "app", "SYNTHETIC_PERSISTENCE", "key", deps as never);
    expect(result).toMatchObject({ outcome: "UNKNOWN", write: "NOT_REQUESTED", independentRead: "NOT_REQUESTED", cleanup: "NOT_REQUESTED" });
    expect(JSON.stringify(result)).not.toContain("untrusted provider detail");
    expect(deps.metadata).not.toHaveBeenCalled(); expect(deps.fetch).not.toHaveBeenCalled(); expect(deps.db.appDatabaseVerification.create).not.toHaveBeenCalled();
  });
  it("does not dispatch if another auto-deployment replaces the selected run before the probe", async () => {
    const deps = fixture();
    deps.capability.mockResolvedValueOnce({ syntheticPersistence: true, deploymentIdentity: "run:A" }).mockResolvedValue({ syntheticPersistence: true, deploymentIdentity: "run:B" });
    expect(await verifyAppDatabase("owner", "app", "CONNECTIVITY", "key", deps as never)).toMatchObject({ outcome: "UNKNOWN", connectivity: "UNKNOWN" });
    expect(deps.fetch).not.toHaveBeenCalled();
  });
  it.each(["changed", "unavailable"])("does not attribute positive evidence when the deployment becomes %s during the probe", async reason => {
    const deps = fixture();
    deps.capability.mockResolvedValueOnce({ syntheticPersistence: true, deploymentIdentity: "run:A" }).mockResolvedValueOnce({ syntheticPersistence: true, deploymentIdentity: "run:A" });
    if (reason === "changed") deps.capability.mockResolvedValue({ syntheticPersistence: true, deploymentIdentity: "run:B" });
    else deps.capability.mockRejectedValue(new Error("provider unavailable"));
    const result = await verifyAppDatabase("owner", "app", "CONNECTIVITY", "key", deps as never);
    expect(deps.fetch).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ outcome: "UNKNOWN", connectivity: "UNKNOWN" });
  });
  it.each(["redirect", "timeout", "invalid-response", "target-drift"])("safely reports %s", async reason => {
    const deps = fixture();
    if (reason === "redirect") deps.fetch.mockResolvedValue(new Response("secret", { status: 302, headers: { location: "https://evil.test" } }));
    if (reason === "timeout") deps.fetch.mockRejectedValue(new Error("DATABASE_URL=secret"));
    if (reason === "invalid-response") deps.fetch.mockResolvedValue(Response.json({ secret: "private" }));
    if (reason === "target-drift") deps.authorize.mockResolvedValueOnce(app).mockResolvedValue({ ...app, azureWebAppName: "different" });
    const result = await verifyAppDatabase("owner", "app", "CONNECTIVITY", "key", deps as never);
    expect(result).toMatchObject({ outcome: "UNKNOWN", applicationWorkflows: "UNVERIFIED" });
    expect(JSON.stringify(result)).not.toMatch(/secret|private|evil/);
  });
  it("replays a durable operation instead of dispatching another probe", async () => {
    const deps = fixture(); deps.db.appDatabaseVerification.findUnique.mockResolvedValue({ appRequestId: "app", mode: "CONNECTIVITY", id: "op", targetFingerprint: probeTargetFingerprint(app as never), safeResult: { outcome: "OBSERVED", connectivity: "PASSED" } } as never);
    expect(await verifyAppDatabase("owner", "app", "CONNECTIVITY", "key", deps as never)).toMatchObject({ replayed: true, connectivity: "PASSED" });
    expect(deps.fetch).not.toHaveBeenCalled();
  });
});
