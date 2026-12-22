import { beforeEach, expect, it, vi } from "vitest";
import { readiness } from "./readiness";
import { diagnose } from "./advice";
import { writeManagedSecret } from "../publishing/azure/runtime";
import { planPublishingBundle } from "../repository-imports/publishing-bundle";
import { IMPORTED_NEXT_RUNTIME } from "../repository-imports/compatibility";
import { appGuide } from "./guide";
import { experienceReport } from "./usage";
import { registerExperience } from "../portal-mcp/tools/experience";
import type {
  PortalMcpServer,
  PortalMcpToolContext,
} from "../portal-mcp/server";
import { prisma } from "@/lib/db";
import { appLogProviders } from "../portal-mcp/admin/logs/service";
import { recordAuditEvent } from "@/lib/audit";

vi.mock("../app-requests/get-app-summary", () => ({
  repositoryAccessForActor: vi.fn(async () => ({ status: "GRANTED" })),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    appRequest: { findFirst: vi.fn(), findMany: vi.fn() },
    userRole: { findMany: vi.fn() },
    auditLog: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("../portal-mcp/admin/logs/service", () => ({
  appLogProviders: { readGitHub: vi.fn() },
}));
beforeEach(() => vi.resetAllMocks());

const actor = { userId: "u", isAdmin: false };
const files = {
  "package.json": JSON.stringify({
    scripts: { build: "next build", start: "next start" },
    dependencies: { next: "16" },
  }),
  "docs/publishing/lessons-learned.md": "owner notes",
};
it("keeps publishing notes and routes real conflicts to review", () => {
  expect(readiness(files, []).mode).toBe("DIRECT_COMMIT");
  const plan = planPublishingBundle({
    appName: "Demo",
    repositoryOwner: "example",
    repositoryName: "demo",
    runtime: IMPORTED_NEXT_RUNTIME,
    files,
  });
  expect(
    plan.filesToWrite["docs/publishing/lessons-learned.md"],
  ).toBeUndefined();
  expect(
    readiness({ ...files, "app-portal/deployment-manifest.json": "{}" }, [])
      .mode,
  ).toBe("PULL_REQUEST");
  expect(readiness({}, ["ui/package.json"])).toMatchObject({
    mode: "BLOCKED",
    action: expect.stringContaining("subfolder"),
  });
  expect(
    readiness({ "index.html": "hello" }, [], {
      importFeatures: { databaseProvider: "postgresql", entraLogin: false },
    }).mode,
  ).toBe("BLOCKED");
});
it("limits retries to transient managed writes", async () => {
  const write = vi
    .fn()
    .mockRejectedValueOnce({ status: 503 })
    .mockResolvedValue(undefined);
  await writeManagedSecret(write, vi.fn());
  expect(write).toHaveBeenCalledTimes(2);
  const denied = vi.fn().mockRejectedValue({ status: 403 });
  await expect(writeManagedSecret(denied, vi.fn())).rejects.toMatchObject({
    status: 403,
  });
  expect(denied).toHaveBeenCalledOnce();
});
it.each([
  ["no matching distribution", "DEPENDENCIES"],
  ["ts2304", "BUILD"],
  ["P3001", "MIGRATION"],
  ["missing startup command", "STARTUP"],
  ["operator action", "ENROLLMENT"],
  ["github permission", "GITHUB"],
  ["AADSTS", "AZURE_IDENTITY"],
])("classifies %s without passing through evidence", (message, code) => {
  const result = diagnose(message + " PRIVATE");
  expect(result.code).toBe(code);
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});
it("denies unrelated actors before provider access", async () => {
  vi.mocked(prisma.appRequest.findFirst).mockResolvedValue(null);
  await expect(appGuide(actor, "other")).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(prisma.appRequest.findFirst).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ userId: "u" }),
    }),
  );
  expect(appLogProviders.readGitHub).not.toHaveBeenCalled();
  await expect(experienceReport(actor)).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  expect(prisma.appRequest.findMany).not.toHaveBeenCalled();
});
it("returns classified GitHub evidence and a support draft through the plugin", async () => {
  const publishAttempts = [
    { id: "attempt", githubWorkflowRunId: "123", status: "FAILED" },
  ];
  vi.mocked(prisma.appRequest.findFirst).mockResolvedValue({
    appName: "A",
    supportReference: "SUP-1",
    repositoryStatus: "READY",
    repositoryOwner: "cu",
    repositoryName: "demo",
    publishSetupChecks: [],
    publishStatus: "FAILED",
    publishAttempts,
  } as never);
  vi.mocked(appLogProviders.readGitHub).mockResolvedValue({
    entries: [
      {
        source: "github",
        status: "available",
        conclusion: "failure",
        text: "no matching distribution PRIVATE",
      },
    ],
    next: null,
  });
  const registerTool = vi.fn();
  registerExperience(
    { registerTool } as unknown as PortalMcpServer,
    { actor, claimPortalRateLimit: vi.fn() } as unknown as PortalMcpToolContext,
  );
  const result = await registerTool.mock.calls[0][2]({
    appId: "id",
    draftSupport: true,
  });
  expect(result.structuredContent).toMatchObject({
    failure: { code: "DEPENDENCIES", retryable: false },
    supportDraft: expect.stringContaining("SUP-1"),
  });
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
  expect(recordAuditEvent).toHaveBeenCalledWith(
    "SUPPORT_DRAFT_CREATED",
    expect.objectContaining({ category: "DEPENDENCIES" }),
  );
});
it("links publish attempts by ID and counts unresolved failures once per app", async () => {
  const now = Date.now();
  const createdAt = new Date(now - 60000);
  const failure = {
    createdAt,
    status: "FAILED",
    actorUserId: "u",
    errorSummary: "private",
  };
  vi.mocked(prisma.appRequest.findMany).mockResolvedValue([
    {
      createdAt,
      id: "app",
      userId: "u",
      user: { entraOid: "oid" },
      appName: "Trial",
      publishStatus: "FAILED",
      publishAttempts: [
        { ...failure, id: "p1" },
        { ...failure, id: "p2" },
      ],
    },
  ] as never);
  vi.mocked(prisma.userRole.findMany).mockResolvedValue([]);
  vi.mocked(prisma.auditLog.findMany).mockResolvedValue([
    {
      event: "SIGN_IN",
      createdAt: new Date(now - 120000),
      details: { entraOid: "oid" },
    },
    {
      event: "PUBLISH_REQUESTED",
      createdAt,
      details: { publishAttemptId: "p2", source: "codex-mcp" },
    },
  ] as never);
  const result = await experienceReport({ isAdmin: true });
  expect(result.medianMinutesToFirstApp).toBe(1);
  expect(result.attention).toHaveLength(1);
  expect(result.segments["Other owners"]).toMatchObject({
    "Codex publishes": 1,
    "Repeated errors": 1,
  });
  expect(JSON.stringify(result)).not.toContain("private");
});
