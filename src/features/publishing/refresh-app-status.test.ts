// @vitest-environment node
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
vi.mock("@/features/notifications/safe-notify", () => ({ safeNotifyAppEvent: vi.fn() }));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { PortalApiError } from "@/features/portal-api/errors";
import { refreshAppStatusForActor, type RefreshStatusDependencies } from "./refresh-app-status";

vi.mock("@/lib/db", () => ({ prisma: {
  $transaction: vi.fn(), appRequest: { updateMany: vi.fn() },
  publishAttempt: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  appMcpConfiguration: { updateMany: vi.fn() },
} }));

const time = new Date("2026-12-01T12:00:00Z");
const original = {
  id: "attempt", appRequestId: "app", status: "RUNNING", stage: "VERIFYING",
  githubWorkflowRunId: "123", workerToken: "old-worker", workerLeaseExpiresAt: new Date(time.getTime() - 1),
  workerHeartbeatAt: new Date(time.getTime() - 200_000),
  startedAt: new Date(time.getTime() - 300_000), createdAt: new Date(time.getTime() - 300_000), finishedAt: null,
};
const record = {
  id: "app", supportReference: "SUP-1", updatedAt: new Date(time.getTime() - 300_000),
  sourceOfTruth: "PORTAL_MANAGED_REPO", submittedConfig: { databaseProvider: "none" },
  template: { slug: "web-app", name: "Web app" }, mcpConfiguration: null,
  repositoryOwner: "cedarville", repositoryName: "app", repositoryDefaultBranch: "main",
  azureWebAppName: "app", azureDefaultHostName: "app.azurewebsites.net",
  publishStatus: "DEPLOYING", publishingSetupStatus: "READY", publishAttempts: [original],
};
const run = { id: "123", url: "https://github.com/cedarville/app/actions/runs/123", status: "completed", conclusion: "success", headBranch: "main",
  headSha: "a".repeat(40), path: ".github/workflows/deploy-azure-app-service.yml" };
const input = { requestId: "app", actorUserId: "owner" };

function fixture(overrides: Record<string, unknown> = {}) {
  const app = { ...record, ...overrides };
  const deps = {
    loadApp: vi.fn().mockResolvedValue(app),
    workflow: vi.fn().mockResolvedValue(run),
    health: vi.fn().mockResolvedValue({ verifiedAt: time }),
    audit: vi.fn().mockResolvedValue(undefined),
    now: () => time,
  } as unknown as RefreshStatusDependencies;
  vi.mocked(prisma.publishAttempt.findFirst).mockResolvedValue(app.publishAttempts[0] as never);
  return { app, deps };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.publishAttempt.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.$transaction).mockImplementation(async cb => (cb as (tx: unknown) => Promise<unknown>)(prisma) as never);
});

describe("scoped publish refresh", () => {
  it("settles a completed recorded deployment and health check without dispatching work", async () => {
    const { deps } = fixture();
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "RECONCILED",
      attemptId: "attempt", observedAt: time.toISOString(), deploymentDispatched: false,
      health: { status: "HEALTHY" }, applicationVersionVerified: false });
    expect(deps.health).toHaveBeenCalledWith("https://app.azurewebsites.net", expect.objectContaining({ id: "app" }));
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "attempt", status: "RUNNING", workerToken: "old-worker", githubWorkflowRunId: "123" }),
      data: expect.objectContaining({ status: "SUCCEEDED", stage: "COMPLETED", workerToken: null }),
    }));
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "app", updatedAt: record.updatedAt, azureWebAppName: "app" }),
      data: expect.objectContaining({ publishStatus: "SUCCEEDED" }),
    }));
  });

  it("links a passed MCP probe to the separate observed replacement run", async () => {
    const { deps } = fixture({ publishStatus: "FAILED", template: { slug: "mcp-server" }, publishAttempts: [{ ...original, status: "FAILED" }] });
    vi.mocked(deps.workflow).mockResolvedValue({ ...run, id: "456", replacementRun: { id: "456", url: "https://github.com/org/app/actions/runs/456", startedAt: time } });
    vi.mocked(deps.health).mockResolvedValue({ verifiedAt: time,
      mcpProbe: { endpointUrl: "https://app.azurewebsites.net/api/mcp", tenantId: "tenant", checkedAt: time } });
    vi.mocked(prisma.publishAttempt.create).mockResolvedValue({ id: "new" } as never);
    vi.mocked(prisma.appMcpConfiguration.updateMany).mockResolvedValue({ count: 1 });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "RECONCILED", attemptId: "new" });
    expect(prisma.publishAttempt.updateMany).not.toHaveBeenCalled();
    expect(prisma.appMcpConfiguration.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: {
      probeStatus: "PASSED", probeAttemptId: "new", probeCheckedAt: time, probeCommitSha: null,
    } }));
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      lastPublishedAt: time, healthStatus: "HEALTHY", publishingSetupStatus: "READY",
    }) }));
    expect(safeNotifyAppEvent).toHaveBeenCalledOnce();
  });

  it("can synchronize a terminal attempt immediately without the background recovery delay", async () => {
    const { deps } = fixture({ publishAttempts: [{ ...original, status: "SUCCEEDED", finishedAt: time }] });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "RECONCILED" });
  });

  it("observes but never steals a live worker lease", async () => {
    const { deps } = fixture({ publishAttempts: [{ ...original, workerLeaseExpiresAt: new Date(time.getTime() + 90_000) }] });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "BUSY", retryAfterSeconds: 90 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not claim success from an old healthy app while the recorded workflow runs", async () => {
    const { deps } = fixture();
    vi.mocked(deps.workflow).mockResolvedValue({ ...run, status: "in_progress", conclusion: null });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "WAITING" });
    expect(deps.health).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("settles a failed workflow without turning a healthy old deployment into success", async () => {
    const { deps } = fixture();
    vi.mocked(deps.workflow).mockResolvedValue({ ...run, conclusion: "failure" });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "RECONCILED" });
    expect(deps.health).not.toHaveBeenCalled();
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ publishStatus: "FAILED" }) }));
  });

  it.each([
    { githubWorkflowRunId: null },
  ])("requires action for missing run evidence %j", async overrides => {
    const { deps } = fixture({ publishAttempts: [{ ...original, ...overrides }] });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "ACTION_REQUIRED" });
    expect(deps.workflow).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([{ id: "999" }, { path: "other.yml" }, { headBranch: "other" }])("rejects inconsistent recorded run identity %j", async overrides => {
    const { deps } = fixture(); vi.mocked(deps.workflow).mockResolvedValue({ ...run, ...overrides });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "ACTION_REQUIRED" });
    expect(deps.health).not.toHaveBeenCalled();
  });

  it("keeps status unchanged on provider outage or unhealthy startup", async () => {
    const { deps } = fixture();
    vi.mocked(deps.workflow).mockRejectedValueOnce(new Error("secret=provider"));
    const result = await refreshAppStatusForActor(input, deps);
    expect(result).toMatchObject({ outcome: "UNAVAILABLE" });
    expect(JSON.stringify(result)).not.toContain("secret");
    vi.mocked(deps.health).mockRejectedValueOnce(new Error("secret=runtime"));
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "WAITING", health: { status: "UNHEALTHY" } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects inaccessible apps before any provider access", async () => {
    const { deps } = fixture(); vi.mocked(deps.loadApp).mockResolvedValue(null);
    await expect(refreshAppStatusForActor(input, deps)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(deps.workflow).not.toHaveBeenCalled();
  });

  it("reauthorizes before saving an observation", async () => {
    const { deps, app } = fixture(); vi.mocked(deps.loadApp).mockResolvedValueOnce(app as never).mockResolvedValueOnce(null);
    await expect(refreshAppStatusForActor(input, deps)).rejects.toBeInstanceOf(PortalApiError);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(["new-attempt", "new-worker"])("fences %s arriving during provider inspection", async race => {
    const { deps } = fixture();
    vi.mocked(prisma.publishAttempt.findFirst).mockResolvedValue({ ...original,
      ...(race === "new-attempt" ? { id: "new" } : { workerToken: "new", workerLeaseExpiresAt: new Date(time.getTime() + 120_000) }),
    } as never);
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "SUPERSEDED" });
    expect(prisma.publishAttempt.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a caller-selected attempt that is not the app's latest", async () => {
    const { deps } = fixture();
    await expect(refreshAppStatusForActor({ ...input, attemptId: "foreign" }, deps)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(deps.workflow).not.toHaveBeenCalled();
  });

  it("does not settle when the app target changed while inspecting providers", async () => {
    const { deps } = fixture();
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 0 });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "SUPERSEDED" });
  });

  it("never probes arbitrary or invalid managed hostnames", async () => {
    const { deps } = fixture({ azureDefaultHostName: "localhost:1234", primaryPublishUrl: "http://127.0.0.1" });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "ACTION_REQUIRED" });
    expect(deps.health).not.toHaveBeenCalled();
  });

  it("preserves newer setup failures and the public custom URL during deployment reconciliation", async () => {
    const { deps } = fixture({ publishStatus: "FAILED", publishingSetupStatus: "NEEDS_REPAIR",
      publishingSetupErrorSummary: "Database settings need repair.",
      primaryPublishUrl: "https://custom.cedarville.edu", publishUrl: "https://custom.cedarville.edu" });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "RECONCILED" });
    const data = vi.mocked(prisma.appRequest.updateMany).mock.calls[0][0].data!;
    expect(data).not.toHaveProperty("publishingSetupStatus");
    expect(data).not.toHaveProperty("publishingSetupErrorSummary");
    expect(data).toMatchObject({ publishUrl: "https://custom.cedarville.edu" });
  });

  it("retains root-only availability warnings even when observing an already-settled app", async () => {
    const { deps } = fixture({ publishStatus: "SUCCEEDED", publishAttempts: [{ ...original, status: "SUCCEEDED" }] });
    vi.mocked(deps.health).mockResolvedValue({ verifiedAt: time, warningSummary: "The health route is missing; only the root returned 200." });
    expect(await refreshAppStatusForActor(input, deps)).toMatchObject({ outcome: "OBSERVED", health: {
      status: "WARNING", summary: "The health route is missing; only the root returned 200." } });
  });
});
