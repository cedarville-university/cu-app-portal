// @vitest-environment node
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
vi.mock("@/features/notifications/safe-notify", () => ({ safeNotifyAppEvent: vi.fn() }));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { recoverPublishAttempt, reconcileClaimedPublish, defaultRecoveryEvidence, type RecoveryAttempt, type RecoveryEvidence } from "./recovery";
import { verifyMcpDeployment } from "@/features/mcp-servers/verify-deployment";
import { verifyPublishedUrl } from "./azure/verify-deployment";
vi.mock("@/features/mcp-servers/verify-deployment", async original => ({ ...await original<typeof import("@/features/mcp-servers/verify-deployment")>(), verifyMcpDeployment: vi.fn() }));
vi.mock("./azure/verify-deployment", async original => ({ ...await original<typeof import("./azure/verify-deployment")>(), verifyPublishedUrl: vi.fn() }));
import { prisma } from "@/lib/db";
import { claimPublishAttempt, persistPublishProgress, releasePublishClaim, renewPublishClaim } from "./worker-lease";
vi.mock("@/lib/db", () => ({ prisma: {
  publishAttempt: { updateMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
  appRequest: { updateMany: vi.fn(), findUnique: vi.fn() },
  $transaction: vi.fn(),
} }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("./worker-lease", () => ({ persistPublishProgress: vi.fn().mockResolvedValue(undefined), claimPublishAttempt: vi.fn(), releasePublishClaim: vi.fn(), renewPublishClaim: vi.fn() }));

const claim = { attemptId: "attempt", token: "lease" };
const attempt = {
  id: "attempt", githubWorkflowRunId: "123", status: "RUNNING", stage: "VERIFYING",
  startedAt: new Date("2026-01-01"), createdAt: new Date("2026-01-01"),
  appRequest: { id: "app", supportReference: "SUP-1", primaryPublishUrl: "https://app.azurewebsites.net", publishUrl: null },
} as unknown as RecoveryAttempt;
let evidence: RecoveryEvidence;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.publishAttempt.findFirst).mockResolvedValue(attempt);
  vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.publishAttempt.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.$transaction).mockImplementation(async cb => (cb as (tx: unknown) => Promise<unknown>)(prisma) as never);
  evidence = { workflow: vi.fn().mockResolvedValue({ status: "completed", conclusion: "success" }), health: vi.fn().mockResolvedValue({ verifiedAt: new Date() }) }; });

describe("interrupted publishing recovery", () => {
  it("keeps its claim alive through slow workflow and MCP startup verification", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(prisma.publishAttempt.findUnique).mockResolvedValue({ ...attempt, appRequestId: "app", appRequest: { ...attempt.appRequest, publishStatus: "DEPLOYING" } } as RecoveryAttempt);
      vi.mocked(prisma.publishAttempt.findFirst).mockResolvedValue(attempt);
      vi.mocked(claimPublishAttempt).mockResolvedValue(claim);
      let leaseExpiresAt = Date.now() + 120_000;
      vi.mocked(renewPublishClaim).mockImplementation(async () => { leaseExpiresAt = Date.now() + 120_000; });
      vi.mocked(evidence.workflow).mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 50_000));
        return { status: "completed", conclusion: "success" };
      });
      vi.mocked(evidence.health).mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 100_000));
        return { verifiedAt: new Date() };
      });
      vi.mocked(prisma.publishAttempt.updateMany).mockImplementationOnce(() => {
        if (Date.now() >= leaseExpiresAt) throw new Error("Lease expired");
        return Promise.resolve({ count: 1 }) as ReturnType<typeof prisma.publishAttempt.updateMany>;
      });
      const result = recoverPublishAttempt("attempt", {}, evidence).then(value => ({ value }), error => ({ error }));
      await vi.advanceTimersByTimeAsync(150_000);
      expect(await result).toEqual({ value: "succeeded" });
      expect(renewPublishClaim).toHaveBeenCalledWith(claim);
      expect(releasePublishClaim).toHaveBeenCalledWith(claim);
      const count = vi.mocked(renewPublishClaim).mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(renewPublishClaim).toHaveBeenCalledTimes(count);
    } finally { vi.useRealTimers(); }
  });
  it("does not recover an MCP attempt through the generic health fallback", async () => {
    vi.mocked(prisma.appRequest.findUnique).mockResolvedValue({template:{slug:"mcp-server"}} as never);
    vi.mocked(verifyPublishedUrl).mockResolvedValue({verifiedAt:new Date()});
    vi.mocked(verifyMcpDeployment).mockRejectedValue(new Error("MCP discovery failed"));
    expect(await reconcileClaimedPublish(attempt,claim,{}, {...defaultRecoveryEvidence,workflow:evidence.workflow})).toBe("failed");
    expect(verifyMcpDeployment).toHaveBeenCalledWith("app","https://app.azurewebsites.net");
    expect(verifyPublishedUrl).not.toHaveBeenCalled();
  });
  it("keeps an actionable auto-deploy warning when a reviewed first publish is recovered", async () => {
    const first = { ...attempt, appRequest: { ...attempt.appRequest, sourceOfTruth: "IMPORTED_REPOSITORY", deploymentTriggerMode: "PUSH_TO_DEPLOY", submittedConfig: { entraLogin: true }, lastPublishedAt: null } } as RecoveryAttempt;
    expect(await reconcileClaimedPublish(first, claim, {}, evidence)).toBe("succeeded");
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ publishWarningSummary: expect.stringMatching(/automatic updates.*disable and re-enable/i) }) }));
  });
  it("repairs a completed attempt whose app record was stranded by an older worker", async () => {
    const settled = { ...attempt, status: "SUCCEEDED", finishedAt: new Date("2026-01-01"), appRequestId: "app", appRequest: { ...attempt.appRequest, publishStatus: "DEPLOYING", updatedAt: new Date("2026-01-01") } } as RecoveryAttempt;
    vi.mocked(prisma.publishAttempt.findUnique).mockResolvedValue(settled);
    vi.mocked(prisma.publishAttempt.findFirst).mockResolvedValue(settled);
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.$transaction).mockImplementation(async (callback: unknown) => (callback as (tx: unknown) => Promise<unknown>)(prisma) as never);
    vi.mocked(evidence.health).mockResolvedValue({ verifiedAt: new Date(), warningSummary: "Health warning" });
    expect(await recoverPublishAttempt("attempt", {}, evidence)).toBe("succeeded");
    expect(evidence.workflow).toHaveBeenCalledWith(settled);
    expect(evidence.health).toHaveBeenCalled();
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "app", publishStatus: "DEPLOYING", updatedAt: settled.appRequest.updatedAt }),
      data: expect.objectContaining({ publishStatus: "SUCCEEDED", lastPublishedAt: settled.finishedAt, publishWarningSummary: "Health warning" }),
    }));
  });
  it("does not erase a saved auto-deploy activation warning during terminal synchronization", async () => {
    const warning = "The app was published, but automatic updates could not be enabled. Disable and re-enable auto-deploy.";
    const settled = { ...attempt, status: "SUCCEEDED", finishedAt: new Date("2026-01-01"), appRequestId: "app", appRequest: { ...attempt.appRequest, publishStatus: "DEPLOYING", publishWarningSummary: warning, updatedAt: new Date("2026-01-01") } } as RecoveryAttempt;
    vi.mocked(prisma.publishAttempt.findUnique).mockResolvedValue(settled);
    vi.mocked(prisma.publishAttempt.findFirst).mockResolvedValue(settled);
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.$transaction).mockImplementation(async (callback: unknown) => (callback as (tx: unknown) => Promise<unknown>)(prisma) as never);
    expect(await recoverPublishAttempt("attempt", {}, evidence)).toBe("succeeded");
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ publishWarningSummary: warning }) }));
  });
  it("requires a successful recorded workflow and current healthy URL before completing both records", async () => {
    expect(await reconcileClaimedPublish(attempt, claim, {}, evidence)).toBe("succeeded");
    expect(evidence.health).toHaveBeenCalledWith("https://app.azurewebsites.net","app");
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ workerToken: claim.token }), data: expect.objectContaining({ status: "SUCCEEDED", stage: "COMPLETED", verifiedAt: expect.any(Date) }) }));
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ publishStatus: "SUCCEEDED", publishingSetupStatus: "READY" }) }));
    expect(safeNotifyAppEvent).toHaveBeenCalledExactlyOnceWith({ appRequestId: "app", eventKey: "PUBLISH_SUCCEEDED" });
  });
  it("preserves the root fallback warning when recovering a successful deployment", async () => {
    const warningSummary = "Published with a warning: /api/health is missing.";
    vi.mocked(evidence.health).mockResolvedValue({ verifiedAt: new Date(), warningSummary });
    expect(await reconcileClaimedPublish(attempt, claim, {}, evidence)).toBe("succeeded");
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ publishStatus: "SUCCEEDED", publishWarningSummary: warningSummary }) }));
  });
  it("does not treat an existing healthy deployment as success for a still-running workflow", async () => {
    vi.mocked(evidence.workflow).mockResolvedValue({ status: "in_progress", conclusion: null });
    expect(await reconcileClaimedPublish(attempt, claim, { markFailed: true }, evidence)).toBe("waiting");
    expect(evidence.health).not.toHaveBeenCalled();
    expect(prisma.publishAttempt.updateMany).not.toHaveBeenCalled();
  });
  it("requires administrator review when a dispatch has no recorded run", async () => {
    expect(await reconcileClaimedPublish({ ...attempt, githubWorkflowRunId: null }, claim, {}, evidence)).toBe("review");
    expect(persistPublishProgress).toHaveBeenCalledWith(claim, "app", expect.objectContaining({ dispatchReviewAt: expect.any(Date) }), expect.objectContaining({ publishErrorSummary: expect.stringContaining("Contact support") }));
    expect(prisma.publishAttempt.updateMany).not.toHaveBeenCalled();
  });
  it("recovers a correlated run after a crash between acceptance and saving its ID", async () => {
    const crashed = { ...attempt, githubWorkflowRunId: null, dispatchStartedAt: new Date(), dispatchCheckoutRef: "github.sha" };
    evidence.findDispatch = vi.fn().mockResolvedValue({ id: "123", url: "https://github.com/org/app/actions/runs/123" });
    expect(await reconcileClaimedPublish(crashed, claim, {}, evidence)).toBe("succeeded");
    expect(evidence.findDispatch).toHaveBeenCalledWith(crashed);
    expect(persistPublishProgress).toHaveBeenCalledWith(claim, "app", expect.objectContaining({ githubWorkflowRunId: "123" }), { publishErrorSummary: null });
    expect(evidence.workflow).toHaveBeenCalledWith(expect.objectContaining({ githubWorkflowRunId: "123" }));
    expect(safeNotifyAppEvent).toHaveBeenCalledOnce();
  });

  it("does not repeat an already recorded outcome notification", async () => {
    vi.mocked(prisma.publishAttempt.findFirst).mockResolvedValue({ ...attempt, notificationOutcome: "SUCCEEDED" });
    expect(await reconcileClaimedPublish(attempt, claim, {}, evidence)).toBe("succeeded");
    expect(safeNotifyAppEvent).not.toHaveBeenCalled();
  });

  it("closes an expired attempt with a failed health probe as failed", async () => {
    vi.mocked(evidence.health).mockRejectedValue(new Error("unhealthy"));
    expect(await reconcileClaimedPublish(attempt, claim, {}, evidence)).toBe("failed");
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ publishStatus: "FAILED" }) }));
    expect(safeNotifyAppEvent).toHaveBeenCalledExactlyOnceWith({ appRequestId: "app", eventKey: "PUBLISH_FAILED" });
  });
  it("does not rewrite a successful health check as failure when database persistence fails", async () => {
    vi.mocked(prisma.publishAttempt.updateMany).mockRejectedValueOnce(new Error("database down"));
    await expect(reconcileClaimedPublish(attempt, claim, {}, evidence)).rejects.toThrow("database down");
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledTimes(1);
    expect(safeNotifyAppEvent).not.toHaveBeenCalled();
  });
  it("leaves a recent deployment time to finish startup", async () => {
    vi.mocked(evidence.health).mockRejectedValue(new Error("warming up"));
    expect(await reconcileClaimedPublish({ ...attempt, startedAt: new Date() }, claim, {}, evidence)).toBe("waiting");
    expect(prisma.publishAttempt.updateMany).not.toHaveBeenCalled();
  });
});
