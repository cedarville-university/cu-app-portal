import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSetAppSecurityFindingReviewedTool } from "./set-app-security-finding-reviewed";
import { prisma } from "@/lib/db";
import { registerGetAppSecurityReviewTool } from "./get-app-security-review";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    appRequest: { findFirst: vi.fn() },
    reviewedFinding: { upsert: vi.fn(), deleteMany: vi.fn() },
    nightlyRepositoryScan: { findUnique: vi.fn() },
    appDependencyReview: { findUnique: vi.fn() },
  },
}));

const repositoryUrl = "https://github.com/cedarville/app";
const sha = "a".repeat(40);
const checkedAt = "2026-12-03T12:00:00Z";
const app = { userId: "owner-1", id: "app-1", appName: "Example", repositoryUrl, repositoryStatus: "READY",
  repositoryOwner: "cedarville", repositoryName: "app", securityReview: null };
const alert = { number: 2, package: "sample", advisory: "GHSA-test", manifest: "package-lock.json", severity: "high" };
const update = { number: 5, head: sha, base: sha, branch: "dependabot/npm/sample", alerts: [2],
  checks: "passed", checkNames: ["Tests"], ready: true };
const source = { checkedAt, scannedFiles: 10, complete: true, mainRevision: sha,
  findings: [{ file: "src/app.ts", line: 8, rule: "unsafe-api", severity: "WARNING", rawSource: "private" }] };
const findApp = vi.mocked(prisma.appRequest.findFirst);
const findScan = vi.mocked(prisma.nightlyRepositoryScan.findUnique);
const findDependency = vi.mocked(prisma.appDependencyReview.findUnique);

function fixture(isAdmin = false) {
  const registerTool = vi.fn();
  const claimPortalRateLimit = vi.fn().mockResolvedValue(undefined);
  registerGetAppSecurityReviewTool({ registerTool } as unknown as PortalMcpServer, {
    actor: { userId: "owner-1", isAdmin }, claimPortalRateLimit,
  } as unknown as PortalMcpToolContext);
  const [name, config, call] = registerTool.mock.calls[0];
  return { name, config, call, claimPortalRateLimit };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PORTAL_APP_URL", "https://launch.example.edu");
  vi.stubEnv("DEPENDABOT_REVIEW_REPOSITORIES", "cedarville/app");
  findApp.mockResolvedValue(app as never);
  findScan.mockResolvedValue(null);
  findDependency.mockResolvedValue(null);
});
afterEach(() => vi.unstubAllEnvs());

function savedDeployment(results: Record<string, unknown>) {
  return {
    repositoryUrl, checkedAt: new Date(checkedAt),
    results: { revision: sha, source: null, dependency: null, checks: [], ...results },
  };
}

describe("get_app_security_review", () => {
  it.each([0, 1, 2])("counts actionable evidence with %i muted reminders", async n => {
    const alerts = [alert, { ...alert, number: 3 }];
    const { alertKey } = await import("@/features/security-review/finding-keys");
    const reviewedFindings = alerts.slice(0, n).map(a => ({
      repository: repositoryUrl, ownerId: app.userId, findingKey: alertKey(a),
    }));
    findApp.mockResolvedValue({ ...app, reviewedFindings, securityReview: savedDeployment({
      dependency: { checkedAt, alerts },
    }) } as never);
    const { call } = fixture();
    const result = await call({ appId: app.id });
    expect(result.structuredContent).toMatchObject({
      resolution: { state: n === 2 ? "REVIEWED" : "OPEN", verifiedAt: null },
      findingCounts: { saved: 2, reviewed: n, actionable: 2 - n },
      totalEntries: 2,
    });
    if (n === 2) expect(result.content[0].text).not.toMatch(/found security issues|have been addressed/i);
  });

  it.each([false, true])("requires ownership before reading scan data (admin=%s)", async (isAdmin) => {
    findApp.mockResolvedValue(null);
    const { call, claimPortalRateLimit } = fixture(isAdmin);
    await expect(call({ appId: app.id })).resolves.toMatchObject({ isError: true, structuredContent: { code: "NOT_FOUND" } });
    expect(claimPortalRateLimit).toHaveBeenCalledWith("owner-1", "read");
    expect(findApp).toHaveBeenCalledWith(expect.objectContaining({ where: { id: app.id, userId: "owner-1" } }));
    expect(findScan).not.toHaveBeenCalled();
    expect(findDependency).not.toHaveBeenCalled();
  });

  it("returns typed cached findings, update evidence and revision without raw payloads", async () => {
    findScan.mockResolvedValue({ successfulSha: sha, source } as never);
    findDependency.mockResolvedValue({ dependency: { checkedAt, alerts: [alert], updates: [update] } } as never);
    const { name, config, call } = fixture();
    expect(name).toBe("get_app_security_review");
    expect(config.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
    const result = await call({ appId: app.id });
    expect(result.structuredContent).toMatchObject({
      repositoryUrl, status: "SAVED_REVIEW",
      resolution: { state: "OPEN", verifiedAt: null },
      source: { mainRevision: sha, complete: true },
      dependency: { checkedAt },
      findings: [
        { kind: "dependency_alert", ...alert },
        { kind: "dependabot_update", number: 5, checks: "passed", url: repositoryUrl + "/pull/5" },
        { kind: "source_warning", file: "src/app.ts", line: 8 },
      ],
      nextCursor: null,
    });
    expect(JSON.stringify(result)).not.toContain("rawSource");
  });

  it("distinguishes no evidence from a completed scan with zero findings", async () => {
    const { call } = fixture();
    await expect(call({ appId: app.id })).resolves.toMatchObject({ structuredContent: {
      status: "NO_SAVED_REVIEW", resolution: { state: "NO_REVIEW", verifiedAt: null }, findings: [],
    } });
    findScan.mockResolvedValue({ successfulSha: sha, source: { ...source, findings: [] } } as never);
    const clean = await call({ appId: app.id });
    expect(clean.structuredContent).toMatchObject({
      status: "SAVED_REVIEW", resolution: { state: "NO_FINDINGS", verifiedAt: null }, findings: [],
    });
    expect(clean.content[0].text).not.toMatch(/all findings have been addressed/i);
  });

  it("keeps the newer saved alert even if the GitHub cache is empty and older", async () => {
    findApp.mockResolvedValue({ ...app, securityReview: savedDeployment({
      dependency: { checkedAt, alerts: [alert] },
    }) } as never);
    findDependency.mockResolvedValue({ dependency: {
      checkedAt: "2026-12-02T12:00:00Z", alerts: [], updates: [],
    } } as never);
    const { call } = fixture();
    await expect(call({ appId: app.id })).resolves.toMatchObject({ structuredContent: {
      dependency: { checkedAt, evidence: "saved_scan", alertCount: 1, updateCount: null },
      resolution: { state: "OPEN" },
      findings: [{ kind: "dependency_alert", number: alert.number }],
    } });

    findDependency.mockResolvedValue({ dependency: {
      checkedAt: "2026-12-03T13:00:00Z", alerts: [], updates: [],
    } } as never);
    const rechecked = await call({ appId: app.id });
    expect(rechecked.structuredContent).toMatchObject({
      dependency: { evidence: "cached_github", alertCount: 0, updateCount: 0 }, findings: [],
      resolution: { state: "ADDRESSED", message: expect.stringMatching(/all findings have been addressed/i) },
    });
    expect(Date.parse(rechecked.structuredContent.resolution.verifiedAt)).toBe(Date.parse("2026-12-03T13:00:00Z"));
    expect(rechecked.content[0].text).toContain(rechecked.structuredContent.resolution.message);
    expect(rechecked.content[0].text).toContain(rechecked.structuredContent.resolution.detail);
    expect(rechecked.content[0].text).toMatch(/(future|later|new).*findings|findings.*(future|later)/i);
  });

  it("keeps the deployed Semgrep warning alongside a later first partial scan", async () => {
    const nextSha = "b".repeat(40);
    const deployedSource = {
      checkedAt, complete: true, scannedFiles: 10,
      findings: [{ rule: "deployed-warning", severity: "WARNING", file: "deployed.ts", line: 8 }],
    };
    findApp.mockResolvedValue({ ...app, securityReview: savedDeployment({ source: deployedSource }) } as never);
    findScan.mockResolvedValue({ successfulSha: null, source: { partialScan: {
      mainRevision: nextSha, checkedAt: "2026-12-03T13:00:00Z", scannedFiles: 2,
      complete: false, findings: [], scanErrors: 1,
      coverageWarnings: [{ file: "next.ts", line: 2, kind: "parse" }],
    } } } as never);
    const { call } = fixture();
    await expect(call({ appId: app.id })).resolves.toMatchObject({ structuredContent: {
      reviewedDeploymentRevision: sha, deployedSource: { checkedAt, findingCount: 1 },
      source: { mainRevision: nextSha, complete: false },
      findings: [
        { kind: "source_coverage_gap", file: "next.ts" },
        { kind: "deployed_source_warning", file: "deployed.ts", rule: "deployed-warning" },
      ],
    } });
  });

  it("explains that an earlier deployment finding still needs a check of the running version", async () => {
    findApp.mockResolvedValue({
      ...app, lastPublishedAt: new Date("2026-12-03T13:00:00Z"),
      securityReview: savedDeployment({ checks: [
        { rule: "login", component: "application", checkedAt, outcome: "finding", failedControls: ["branded-login"] },
      ] }),
    } as never);
    const { call } = fixture();
    const result = await call({ appId: app.id });
    expect(result.structuredContent).toMatchObject({
      resolution: { state: "AWAITING_VERIFICATION", verifiedAt: null },
      findings: [{ kind: "other_check", outcome: "finding", checkedAt }],
    });
    expect(result.content[0].text).toContain(result.structuredContent.resolution.message);
    expect(result.content[0].text).toContain(result.structuredContent.resolution.detail);
    expect(result.content[0].text).toMatch(/recheck the running version/i);
  });

  it("reads the registered repository’s saved cache when its live refresh is paused", async () => {
    vi.stubEnv("DEPENDABOT_REVIEW_REPOSITORIES", "");
    findDependency.mockResolvedValue({ dependency: { checkedAt, alerts: [alert] } } as never);
    const { call } = fixture();
    await expect(call({ appId: app.id })).resolves.toMatchObject({ structuredContent: {
      canRefreshDependencies: false, status: "SAVED_REVIEW", dependency: { alertCount: 1, updateCount: null },
    } });
    expect(findDependency).toHaveBeenCalledWith(expect.objectContaining({
      where: { appRequestId_repository: { appRequestId: app.id, repository: repositoryUrl.toLowerCase() } },
    }));
  });

  it("identifies the failed control without returning free-form evidence as a control name", async () => {
    findApp.mockResolvedValue({ ...app, securityReview: savedDeployment({ checks: [{
      rule: "login", component: "application", checkedAt, outcome: "finding",
      failedControls: ["branded-login", "csrf-protected-initiation", "private raw evidence", "branded-login"],
    }] }) } as never);
    const { call } = fixture();
    const result = await call({ appId: app.id });
    expect(result.structuredContent.findings).toMatchObject([{
      kind: "other_check", failedControls: ["branded-login", "csrf-protected-initiation"],
    }]);
    expect(JSON.stringify(result)).not.toContain("private raw evidence");
  });

  it("returns an absolute owner link and distinguishes the next steps for GitHub and Semgrep", async () => {
    const { call } = fixture();
    const result = await call({ appId: app.id });
    expect(result.structuredContent).toMatchObject({
      securityReviewUrl: "https://launch.example.edu/download/app-1?section=security",
      canRefreshDependencies: true, status: "NO_SAVED_REVIEW",
    });
    expect(result.content[0].text).toContain("Refresh from GitHub");
    expect(result.content[0].text).toMatch(/nightly/i);
    vi.stubEnv("DEPENDABOT_REVIEW_REPOSITORIES", "");
    const paused = await call({ appId: app.id });
    expect(paused.structuredContent.canRefreshDependencies).toBe(false);
    expect(paused.content[0].text).not.toContain("Refresh from GitHub");
  });

  it("preserves incomplete scan coverage and ignores a pilot saved for another repository", async () => {
    const partialSha = "b".repeat(40);
    const partialCheckedAt = "2026-12-03T13:00:00Z";
    findApp.mockResolvedValue({
      ...app,
      securityReview: {
        repositoryUrl: "https://github.com/cedarville/other",
        checkedAt: new Date(checkedAt),
        results: { revision: sha, source: null, dependency: { checkedAt, alerts: [alert] }, checks: [] },
      },
    } as never);
    findScan.mockResolvedValue({ successfulSha: sha, source: {
      ...source,
      partialScan: {
        ...source, checkedAt: partialCheckedAt, mainRevision: partialSha, complete: false,
        coverageWarnings: [{ file: "src/app.ts", line: 3, kind: "parse" }],
      },
    } } as never);
    const { call } = fixture();
    await expect(call({ appId: app.id })).resolves.toMatchObject({ structuredContent: {
      dependency: null, reviewedDeploymentRevision: null,
      source: { checkedAt: partialCheckedAt, mainRevision: partialSha, complete: false },
      findings: [{ kind: "source_warning" }, { kind: "source_coverage_gap", reason: "parse" }],
    } });
  });

  it("paginates the same evidence and rejects a cursor once it changes", async () => {
    const { call } = fixture();
    const dependency = { checkedAt, alerts: Array.from({ length: 12 }, (_, i) => ({ ...alert, number: i + 1 })) };
    findDependency.mockResolvedValue({ dependency } as never);
    const first = (await call({ appId: app.id })).structuredContent;
    expect(first.findings).toHaveLength(10);
    const second = (await call({ appId: app.id, cursor: first.nextCursor })).structuredContent;
    expect(second).toMatchObject({ findings: [{ number: 11 }, { number: 12 }], nextCursor: null });
    findDependency.mockResolvedValue({ dependency: { ...dependency, alerts: [alert] } } as never);
    await expect(call({ appId: app.id, cursor: first.nextCursor })).resolves.toMatchObject({
      isError: true, structuredContent: { code: "CONFLICT" },
    });
  });
});

describe("set_app_security_finding_reviewed", () => {
  const idempotencyKey = "53b6240b-2f6f-4ab8-bf70-3458b861bf3f";
  function writer() {
    const registerTool = vi.fn();
    const claimPortalRateLimit = vi.fn();
    const executeIdempotentMutationWithMetadata = vi.fn(async ({ claimRateLimit, execute }) => {
      await claimRateLimit();
      return { value: await execute(), operation: { execution: "EXECUTED" } };
    });
    registerSetAppSecurityFindingReviewedTool({ registerTool } as unknown as PortalMcpServer, {
      actor: { userId: app.userId, isAdmin: true }, claimPortalRateLimit, executeIdempotentMutationWithMetadata,
    } as unknown as PortalMcpToolContext);
    const [name, config, write] = registerTool.mock.calls[0];
    expect(name).toBe("set_app_security_finding_reviewed");
    expect(config.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: false });
    return { write, claimPortalRateLimit, executeIdempotentMutationWithMetadata };
  }

  it("round trips a single review through the portal store and restores eligibility", async () => {
    findDependency.mockResolvedValue({ dependency: { checkedAt, alerts: [alert], updates: [update] } } as never);
    const { call } = fixture();
    const { write, claimPortalRateLimit } = writer();
    const read = async () => (await call({ appId: app.id })).structuredContent.findings;
    const [first, pr] = await read();
    expect(first.reviewed).toBe(false);
    expect(pr).not.toHaveProperty("findingId");
    const input = { appId: app.id, findingId: first.findingId, reviewed: true, idempotencyKey };
    expect(await write(input)).toMatchObject({ structuredContent: { reviewed: true } });
    expect(claimPortalRateLimit).toHaveBeenCalledWith(app.userId, "set_app_security_finding_reviewed");
    const { create } = vi.mocked(prisma.reviewedFinding.upsert).mock.calls[0][0];
    expect(create).toMatchObject({ reviewedBy: app.userId, ownerId: app.userId, repository: repositoryUrl });
    findApp.mockResolvedValue({ ...app, reviewedFindings: [create] } as never);
    expect((await read())[0]).toMatchObject({ reviewed: true, findingId: first.findingId });
    expect(await write({ ...input, reviewed: false, idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3e" }))
      .toMatchObject({ structuredContent: { reviewed: false } });
    expect(prisma.reviewedFinding.deleteMany).toHaveBeenCalledWith({
      where: { appRequestId: app.id, fingerprint: create.fingerprint },
    });
  });

  it("rejects a different revision even at the same source location", async () => {
    findScan.mockResolvedValue({ successfulSha: sha, source } as never);
    const { call } = fixture();
    const [{ findingId }] = (await call({ appId: app.id })).structuredContent.findings;
    const next = "b".repeat(40);
    findScan.mockResolvedValue({ successfulSha: next, source: { ...source, mainRevision: next } } as never);
    expect(await writer().write({ appId: app.id, findingId, reviewed: true, idempotencyKey }))
      .toMatchObject({ isError: true, structuredContent: { code: "CONFLICT" } });
    expect(prisma.reviewedFinding.upsert).not.toHaveBeenCalled();
  });

  it("denies non-owner admins before replay and rejects caller-supplied owner IDs", async () => {
    const { write, executeIdempotentMutationWithMetadata } = writer();
    const input = { appId: app.id, findingId: "a".repeat(64), reviewed: true, idempotencyKey };
    findApp.mockResolvedValue(null);
    expect(await write({ ...input, ownerId: "other" })).toMatchObject({ structuredContent: { code: "INVALID_INPUT" } });
    expect(await write(input)).toMatchObject({ structuredContent: { code: "NOT_FOUND" } });
    expect(findApp).toHaveBeenCalledWith(expect.objectContaining({ where: { id: app.id, userId: app.userId } }));
    expect(executeIdempotentMutationWithMetadata).not.toHaveBeenCalled();
  });
});

it("distinguishes a failed live refresh from cached evidence",async()=>{
 const cache=await import("@/features/security-review/dependency-cache");
 const refresh=vi.spyOn(cache,"refreshDependencyReview").mockRejectedValueOnce(Object.assign(new Error("private"),{status:403}));
 try{
   findDependency.mockResolvedValue({dependency:{checkedAt,alerts:[alert],updates:[]}} as never);
   const {call}=fixture();
   const result=await call({appId:app.id,refreshDependencies:true});
   expect(result.structuredContent).toMatchObject({refreshFailure:{category:"PERMISSION"},dependency:{checkedAt}});
   expect(JSON.stringify(result)).not.toContain("private");
   expect(refresh).toHaveBeenCalledOnce();
 }finally{refresh.mockRestore();}
});
