import type {
  AppRequest,
  AuditLog,
  Prisma,
  PublishAttempt,
  PublishSetupCheck,
  RepositoryImport,
} from "@prisma/client";
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DownloadPage from "./page";
import { readDependencyReview } from "@/features/security-review/update-service";

vi.mock("@/features/security-review/update-service", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/security-review/update-service")>(),
  readDependencyReview: vi.fn().mockRejectedValue(new Error("GitHub unavailable")),
}));
vi.mock("@/features/repository-imports/login-review", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/repository-imports/login-review")>(),
  getImportedLoginReview: vi.fn().mockResolvedValue({ status: "NEEDS_REVIEW", commitSha: "a".repeat(40), sourcePaths: ["src/auth.ts"], findings: [], evidence: "Code review required" }),
}));

type AppFixture = Pick<AppRequest,
  "id"
  | "supportReference"
  | "userId"
  | "appName"
  | "createdAt"
  | "sourceOfTruth"
  | "submittedConfig"
  | "repositoryStatus"
  | "repositoryUrl"
  | "repositoryOwner"
  | "repositoryName"
  | "repositoryDefaultBranch"
  | "repositoryAccessStatus"
  | "repositoryAccessNote"
  | "publishStatus"
  | "publishErrorSummary"
  | "publishingSetupStatus"
  | "publishingSetupErrorSummary"
  | "primaryPublishUrl"
  | "publishUrl"
  | "azureWebAppName"
  | "azureDatabaseName"
  | "deploymentTarget"
  | "deploymentTriggerMode"
  | "generationStatus"
  | "isPubliclyListed"
> & Partial<AppRequest> & {
  template: { slug: string };
  mcpConfiguration: null | {
    endpointUrl: string;
    tenantId: string;
    setupStatus: string;
    checkedAt: Date | null;
    probeStatus: string;
    callbackRegisteredAt: Date | null;
  };
  securityReview?: { checkedAt: Date; repositoryUrl: string; results: Prisma.JsonValue } | null;
  launchAlias?: { alias: string } | null;
  user: { displayName: string; email: string };
  collaborators: Array<{ user: { id: string; displayName: string; email: string } }>;
  collaborationInvites: Array<{ id: string; invitedEmail: string }>;
  repositoryImport: (Pick<RepositoryImport, "importStatus" | "preparationStatus" | "preparationMode"> & Partial<RepositoryImport>) | null;
  publishAttempts: Array<Pick<PublishAttempt, "githubWorkflowRunUrl"> & Partial<PublishAttempt>>;
  publishSetupChecks: Array<Pick<PublishSetupCheck, "checkKey" | "status" | "message" | "metadata"> & Partial<PublishSetupCheck>>;
  environmentVariables: Array<{ key: string; isSecret: boolean; value: string | null; updatedAt: Date }>;
};

// Prisma's generic ReturnType omits selected relations; model this page's fixtures directly.
const pageDb = vi.hoisted(() => ({
  findApp: vi.fn<(args: Prisma.AppRequestFindFirstArgs) => Promise<AppFixture | null>>(),
  findActor: vi.fn<(args: Prisma.UserFindUniqueArgs) => Promise<{ githubUsername: string | null } | null>>(),
  findAccess: vi.fn<(args: Prisma.AuditLogFindFirstArgs) => Promise<Pick<AuditLog, "event" | "details"> | null>>(),
}));

const mockUseFormStatus = vi.hoisted(() => vi.fn());

vi.mock("react-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom")>();
  return { ...actual, useFormStatus: mockUseFormStatus };
});

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("@/features/app-requests/current-user", () => ({
  getCurrentUserIdOrNull: vi.fn(),
}));

vi.mock("@/features/publishing/actions", () => ({
  enablePushToDeployAction: vi.fn(),
  disablePushToDeployAction: vi.fn(),
  publishToAzureAction: vi.fn(),
  retryPublishAction: vi.fn(),
}));

vi.mock("@/features/publishing/setup/actions", () => ({
  repairPublishingSetupAction: vi.fn(),
}));

vi.mock("@/features/repositories/actions", () => ({
  retryRepositoryBootstrapAction: vi.fn(),
  saveGitHubUsernameAndGrantAccessAction: vi.fn(),
}));

vi.mock("@/features/repository-imports/actions", () => ({
  prepareExistingAppAction: vi.fn(),
  verifyExistingAppPreparationAction: vi.fn(),
}));

vi.mock("@/features/app-deletion/actions", () => ({
  deleteAppFormAction: vi.fn(),
}));

vi.mock("@/features/collaboration-invites/actions", () => ({
  removeAppCollaboratorAction: vi.fn(),
}));

vi.mock("@/features/collaboration-invites/invite-panel", () => ({
  CollaborationInvitePanel: () => <div />,
}));

vi.mock("@/features/env-vars/actions", () => ({
  saveEnvVarsFormAction: vi.fn(),
}));

vi.mock("@/features/public-apps/public-listing-panel", () => ({
  PublicListingPanel: () => <div />,
}));

vi.mock("@/features/app-deletion/confirm-delete-form", () => ({
  ConfirmDeleteForm: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("@/features/repositories/copy-codex-handoff-button", () => ({
  CopyCodexHandoffButton: () => <div />,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    repositoryAccessGrant: { findMany: vi.fn(async () => []), findUnique: vi.fn(async () => null) },
    user: { findUnique: pageDb.findActor },
    userRole: { findFirst: vi.fn() },
    appRequest: { findFirst: pageDb.findApp },
    nightlyRepositoryScan: { findUnique: vi.fn(async () => null) },
    appDependencyReview: { findUnique: vi.fn(async () => null) },
    auditLog: { findFirst: pageDb.findAccess },
  },
}));

import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { prisma } from "@/lib/db";

function appRequest(overrides: Partial<AppFixture> = {}): AppFixture {
  return {
    id: "request-123",
    supportReference: "SUP-20260818-ABC123",
    userId: "user-123",
    appName: "Campus Dashboard",
    template: { slug: "test-template" },
    mcpConfiguration: null,
    createdAt: new Date("2026-08-18T12:00:00Z"),
    sourceOfTruth: "PORTAL_MANAGED_REPO",
    submittedConfig: {},
    repositoryStatus: "READY",
    repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
    repositoryOwner: "cedarville-it",
    repositoryName: "campus-dashboard",
    repositoryDefaultBranch: "main",
    repositoryAccessStatus: "GRANTED",
    repositoryAccessNote: null,
    publishStatus: "FAILED",
    publishErrorSummary: null,
    publishingSetupStatus: "READY",
    publishingSetupErrorSummary: null,
    primaryPublishUrl: null,
    publishUrl: null,
    publishAttempts: [],
    publishSetupChecks: [],
    azureWebAppName: null,
    azureDatabaseName: null,
    deploymentTarget: "AZURE_APP_SERVICE",
    deploymentTriggerMode: "PORTAL_DISPATCH",
    generationStatus: "SUCCEEDED",
    isPubliclyListed: false,
    user: { displayName: "Portal Owner", email: "owner@cedarville.edu" },
    collaborators: [],
    collaborationInvites: [],
    repositoryImport: null,
    environmentVariables: [],
    ...overrides,
  };
}

async function renderPage(overrides: Partial<AppFixture> = {}, section?: string) {
  pageDb.findApp.mockResolvedValue(
    appRequest(overrides),
  );
  render(
    await DownloadPage({
      params: Promise.resolve({ requestId: "request-123" }),
      searchParams: Promise.resolve({ section }),
    }),
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {})));
  mockUseFormStatus.mockReturnValue({ pending: false });
  vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
  vi.mocked(prisma.userRole.findFirst).mockResolvedValue(null);
  pageDb.findActor.mockResolvedValue({ githubUsername: null });
  pageDb.findAccess.mockResolvedValue(null);
  vi.mocked(prisma.appDependencyReview.findUnique).mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("DownloadPage navigation", () => {
  it("keeps pending GitHub cleanup visible to an owner after a page refresh", async () => {
    vi.mocked(prisma.repositoryAccessGrant.findMany).mockResolvedValueOnce([{
      id: "grant-1", githubUsername: "former-name", actorUserId: "former-user",
    }] as never);
    await renderPage({}, "collaborators");
    expect(screen.getByText(/@former-name is pending/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry GitHub removal" })).toBeInTheDocument();
  });

  it("hides outstanding removal identities from collaborators", async () => {
    await renderPage({ userId: "someone-else" }, "collaborators");
    expect(prisma.repositoryAccessGrant.findMany).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Retry GitHub removal" })).not.toBeInTheDocument();
  });

  it("opens Deployment by default for failed publishes", async () => {
    await renderPage({ azureWebAppName: "arkanoid", publishStatus: "FAILED" });
    expect(screen.getByText("Publish failed")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open your app" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Deployment", level: 2 })).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry Publish" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check Health" })).not.toBeInTheDocument();
  });
  it("offers Check Health in the App health section for a failed app with Azure resources", async () => {
    await renderPage({ azureWebAppName: "arkanoid", publishStatus: "FAILED" }, "health");
    expect(screen.getByRole("button", { name: "Check Health" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry Publish" })).not.toBeInTheDocument();
  });
  it("offers an Express-specific update for imported sign-in apps", async () => {
    await renderPage({
      sourceOfTruth: "IMPORTED_REPOSITORY",
      submittedConfig: { entraLogin: true, importRuntime: { framework: "express" } },
    });
    expect(screen.getByRole("region", { name: "Sign-in update" })).toBeInTheDocument();
    const prompt = (screen.getByRole("textbox", { name: "Codex sign-in update prompt" }) as HTMLTextAreaElement).value;
    expect(prompt).toContain("Express");
    expect(prompt).not.toContain("server action");
  });
  it("shows the Security review notice on Overview before the first GitHub refresh", async () => {
    await renderPage({ templateVersion: "1.0.0", submittedConfig: { templateSlug: "web-app", entraLogin: true } }, "overview");
    expect(screen.getByRole("heading", { name: "Overview", level: 2 })).toBeVisible();
    expect(screen.getByRole("link", { name: "Security review" })).toHaveAttribute("href", "?section=security");
    expect(screen.queryByRole("region", { name: "Sign-in update" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Review security details" })).toHaveAttribute("href", "?section=security");
    expect(readDependencyReview).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  const date = "2026-11-24T12:00:00Z";
  const emptyResults = { revision: null, dependency: null, source: null, checks: [] };
  const review = {
    checkedAt: new Date(date), repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
    results: { ...emptyResults, dependency: { checkedAt: date, alerts: [] } },
  };

  const dependency = (checkedAt = new Date().toISOString()) => ({
      checkedAt,
      alerts: [{ number: 1, package: "example", advisory: "GHSA-example", severity: "high", manifest: "package.json" }],
      updates: [{ number: 2, head: "a".repeat(40), base: "b".repeat(40), branch: "main",
        alerts: [1], ready: true, checks: "passed", checkNames: [] }],
  });
  const liveReview = () => Response.json({ repository: review.repositoryUrl, dependency: dependency() });

  it("shows the verified resolution when an owner returns after a GitHub-only finding was cleared", async () => {
    const checkedAt = new Date().toISOString();
    vi.mocked(prisma.appDependencyReview.findUnique).mockResolvedValue({
      appRequestId: "request-123", repository: review.repositoryUrl, checkedAt: new Date(checkedAt), lastFindingAt: new Date(date),
      dependency: { checkedAt, alerts: [], updates: [] },
    });
    await renderPage({}, "security");
    expect(prisma.appDependencyReview.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      select: { dependency: true, lastFindingAt: true },
    }));
    expect(screen.getByRole("heading", { name: "All findings have been addressed" })).toBeVisible();
    expect(screen.getByText(/future scans are likely to find new security/i)).toBeVisible();
    expect(screen.queryByText("Last security scan")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps a paused repository's saved warnings and GitHub timestamp visible without a live request", async () => {
    vi.stubEnv("DEPENDABOT_REVIEW_REPOSITORIES", "");
    try {
      vi.mocked(prisma.appDependencyReview.findUnique).mockResolvedValue({
        appRequestId: "request-123", repository: review.repositoryUrl, checkedAt: new Date(date), dependency: dependency(date), lastFindingAt: null,
      });
      await renderPage({}, "security");
      expect(screen.getByText("Last GitHub refresh")).toBeVisible();
      expect(screen.queryByText("Last security scan")).not.toBeInTheDocument();
      expect(screen.getByText("Review individual security updates (1)")).toBeVisible();
      const href = screen.getByRole("link", { name: "Review in Codex" }).getAttribute("href");
      expect(new URL(href!).searchParams.get("prompt")).toContain("Campus Dashboard (app ID request-123)");
      expect(screen.queryByRole("button", { name: "Refresh from GitHub" })).not.toBeInTheDocument();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([false, true] as const)("reserves the owner-only Codex review link for the app owner (admin=%s)", async isAdmin => {
    if (isAdmin) vi.mocked(prisma.userRole.findFirst).mockResolvedValue({ role: "ADMIN" } as never);
    await renderPage({ userId: "another-owner", securityReview: review }, "security");
    expect(screen.getByRole("heading", { name: "Security review", level: 2 })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Review in Codex" })).not.toBeInTheDocument();
  });

  it("shows cached GitHub results with the refresh timestamp and age without fetching on either section", async () => {
    const checkedAt = new Date(Date.now() - 3 * 60_000).toISOString();
    vi.mocked(prisma.appDependencyReview.findUnique).mockResolvedValue({
      appRequestId: "request-123", repository: review.repositoryUrl, checkedAt: new Date(checkedAt), dependency: dependency(checkedAt), lastFindingAt: null,
    });
    await renderPage({}, "overview");
    expect(screen.getByRole("link", { name: "Review security details" })).toBeVisible();
    expect(screen.getByText(/3 minutes ago/)).toHaveAttribute("datetime", checkedAt);
    expect(fetch).not.toHaveBeenCalled();
    cleanup();

    await renderPage({}, "security");
    expect(screen.getByText(/3 minutes ago/)).toHaveAttribute("datetime", checkedAt);
    expect(screen.getByText("Review individual security updates (1)")).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();

    vi.mocked(fetch).mockResolvedValueOnce(liveReview());
    fireEvent.click(screen.getByRole("button", { name: "Refresh from GitHub" }));
    await screen.findByText(/just now/);
    expect(fetch).toHaveBeenCalledWith("/api/apps/request-123/security-review", expect.objectContaining({ method: "POST" }));
  });

  it.each([
    ["overview", ["securityReview", "template"]],
    ["listing", []],
    ["health", []],
    ["deployment", ["template", "publishAttempts", "publishSetupChecks", "repositoryImport"]],
    ["collaborators", ["user", "collaborators", "collaborationInvites"]],
    ["repository", ["repositoryImport"]],
    ["environment", ["environmentVariables"]],
    ["security", ["securityReview"]],
    ["support", ["mcpConfiguration", "template"]],
  ] as const)("reads only the relations needed by the %s section", async (section, expected) => {
    await renderPage({}, section);
    const relations = ["securityReview", "template", "mcpConfiguration", "user", "collaborators", "collaborationInvites",
      "publishAttempts", "publishSetupChecks", "repositoryImport", "environmentVariables"];
    const queries = pageDb.findApp.mock.calls.flatMap(([args]) => [args?.select, args?.include]);
    const selected = relations.filter(relation => queries.some(query => query && Reflect.get(query, relation)));
    expect(selected.sort()).toEqual([...expected].sort());
  });

  it("renders Security review and saved results while the live GitHub request is pending", async () => {
    let finishRequest!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finishRequest = resolve; }));
    await renderPage({ securityReview: review }, "security");
    expect(readDependencyReview).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith("/api/apps/request-123/security-review", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.getByRole("heading", { name: "Security review", level: 2 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "The completed checks found no issues" })).toBeVisible();
    expect(screen.getByText(/Checking GitHub for current dependency alerts and updates/)).toHaveAttribute("role", "status");
    expect(screen.queryByRole("button", { name: "Apply update" })).not.toBeInTheDocument();

    await act(async () => { finishRequest(liveReview()); });
    expect(screen.getByRole("link", { name: "Open in Codex" })).toBeVisible();
    expect(screen.getByText("Review individual security updates (1)")).toBeVisible();
    fireEvent.click(screen.getByText("Review individual security updates (1)"));
    fireEvent.click(screen.getByRole("button", { name: "Review update" }));
    expect(screen.getByRole("button", { name: "Apply update" })).toBeVisible();
  });

  it("keeps saved results available after a GitHub failure and lets the user retry", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    await renderPage({ securityReview: review }, "security");
    await screen.findByText(/Live update information from GitHub is unavailable/);
    const retry = screen.getByRole("button", { name: "Refresh from GitHub" });
    expect(screen.getByRole("heading", { name: "The completed checks found no issues" })).toBeVisible();
    vi.mocked(fetch).mockResolvedValueOnce(liveReview());
    fireEvent.click(retry);
    expect(await screen.findByText("Review individual security updates (1)")).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["", "cu-app-portal-repos/testing-bouncer"] as const)("respects a narrower live review setting (%s)", async setting => {
    vi.stubEnv("DEPENDABOT_REVIEW_REPOSITORIES", setting);
    try {
      await renderPage({}, "security");
      expect(readDependencyReview).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Review update" })).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("links to the saved results even when a completed check found no issues", async () => {
    await renderPage({ securityReview: review }, "overview");
    expect(screen.getByRole("heading", { name: "Security review results are available" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Review security details" })).toHaveAttribute("href", "?section=security");
    expect(readDependencyReview).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    cleanup();
    await renderPage({ securityReview: review }, "security");
    expect(screen.getByRole("heading", { name: "The completed checks found no issues" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Copy fix/ })).not.toBeInTheDocument();
  });

  it.each([
    { ...review, repositoryUrl: "https://github.com/other/other" },
    { ...review, results: {} },
    { ...review, results: { ...emptyResults, checks: [{ rule: "login", component: "app", checkedAt: null, outcome: "coverage-gap" }] } },
  ])("suppresses a mismatched, invalid or gap-only review", async (securityReview) => {
    await renderPage({ securityReview }, "overview");
    expect(screen.queryByRole("heading", { name: "Security review results are available" })).not.toBeInTheDocument();
    cleanup();
    await renderPage({ securityReview }, "security");
    expect(screen.getByText("No security scan results are available for this app yet.")).toBeVisible();
  });

  it("does not show the sign-in update for new starter versions", async () => {
    await renderPage({ templateVersion: "1.1.0", submittedConfig: { templateSlug: "web-app", entraLogin: true } });
    expect(screen.queryByRole("region", { name: "Sign-in update" })).not.toBeInTheDocument();
  });
  it.each(["nextjs", "express"] as const)("shows the sign-in update for newly imported %s apps", async (framework) => {
    await renderPage({
      createdAt: new Date("2026-11-02T12:00:00Z"),
      sourceOfTruth: "IMPORTED_REPOSITORY",
      submittedConfig: { entraLogin: true, importRuntime: { framework } },
    });
    expect(screen.getByRole("region", { name: "Sign-in update" })).toBeInTheDocument();
  });
  it("exposes partial cleanup to an owner before first publish", async () => {
    await renderPage({ publishStatus: "NOT_STARTED", azureWebAppName: null, azureDatabaseName: null, azureKeyVaultName: "vault-only" }, "support");
    expect(screen.getByText(/Key Vault vault-only/)).toBeInTheDocument();
  });

  it("lets an owner manage removed deployments without advertising an alias", async () => {
    await renderPage({ publishStatus: "DELETED" }, "overview");
    expect(screen.getByText(/Deployment removed/)).toBeVisible();
    expect(screen.queryByRole("region", { name: "App share link" })).toBeNull();
  });
  it.each(["NOT_STARTED", "QUEUED", "PROVISIONING", "DEPLOYING"] as const)("redirects a non-admin to onboarding for %s", async (publishStatus) => {
    pageDb.findApp.mockResolvedValue(appRequest({ publishStatus }));

    await expect(
      DownloadPage({
        params: Promise.resolve({ requestId: "request-123" }),
      }),
    ).rejects.toThrow("redirect:/onboarding/request-123");
  });

  it("opens a security email link for the owner before first publish", async () => {
    await renderPage({ publishStatus: "NOT_STARTED", securityReview: review }, "security");
    expect(screen.getByRole("heading", { name: "Security review", level: 2 })).toBeVisible();
  });

  it("keeps the onboarding redirect for a pre-publish collaborator following a security link", async () => {
    await expect(renderPage({ publishStatus: "NOT_STARTED", userId: "another-owner" }, "security"))
      .rejects.toThrow("redirect:/onboarding/request-123");
  });

  it("lets an owner manage settings and delete an app after a failed first publish", async () => {
    await renderPage({ publishStatus: "FAILED", azureWebAppName: null }, "environment");
    expect(screen.getByRole("region", { name: "Environment variables" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Environment variables" })).toHaveAttribute("aria-current", "page");

    cleanup();
    await renderPage({ publishStatus: "FAILED", azureWebAppName: null }, "support");
    expect(screen.getByText("Delete App")).toBeInTheDocument();
    expect(screen.getByText("SUP-20260818-ABC123")).toBeVisible();
  });

  it("shows support information without the delete controls to a collaborator", async () => {
    await renderPage({ userId: "another-owner" }, "support");
    expect(screen.getByText("SUP-20260818-ABC123")).toBeVisible();
    expect(screen.queryByText("Delete App")).not.toBeInTheDocument();
  });

  it("renders published app details for a non-admin", async () => {
    await renderPage({
      publishStatus: "SUCCEEDED",
      submittedConfig: { entraLogin: true },
      primaryPublishUrl: "https://campus-dashboard.azurewebsites.net",
    });

    expect(
      screen.getByRole("heading", { name: "Campus Dashboard", level: 1 }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "App readiness" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Cedarville sign-in was requested. Test the app to confirm it requires sign-in.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open your app" })).toHaveAttribute(
      "href",
      "https://campus-dashboard.azurewebsites.net",
    );
    expect(screen.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("Advanced", { selector: "summary" })).toBeInTheDocument();
  });

  it("shows the health warning to a published app owner", async () => {
    const warning = "Published with a warning: /api/health is missing. The root path returned HTTP 200.";
    await renderPage({ publishStatus: "SUCCEEDED", publishWarningSummary: warning, primaryPublishUrl: "https://app.example.test" });
    expect(screen.getByText(warning)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open your app" })).toHaveAttribute("href", "https://app.example.test");
  });

  it("offers repair and retry controls under the Deployment recovery disclosure for published apps", async () => {
    await renderPage({
      publishStatus: "SUCCEEDED",
      publishingSetupStatus: "READY",
    }, "deployment");

    const recovery = screen
      .getByText("Repair or retry publishing")
      .closest("details");
    expect(recovery).not.toBeNull();
    for (const name of ["Repair Publishing Setup", "Retry Publish"]) {
      expect(
        within(recovery!).getByRole("button", { name }),
      ).toBeInTheDocument();
    }
  });

  it("keeps published customization inside a local Codex project", async () => {
    await renderPage({ publishStatus: "SUCCEEDED" }, "repository");

    expect(
      screen.getByRole("heading", { name: "Before opening Codex" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/company portal/i)).toBeInTheDocument();
    expect(screen.getByText(/Cedarville login scripts/i)).toBeInTheDocument();
    expect(screen.getAllByText(/local codex project/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/make it the primary folder/i)).toBeInTheDocument();
    expect(screen.getByText(/do not use quick chat/i)).toBeInTheDocument();
  });

  it("keeps broad Git staging commands off published local-app details", async () => {
    await renderPage({
      publishStatus: "SUCCEEDED",
      submittedConfig: { localOnlySource: true },
    }, "repository");

    expect(
      screen.getByRole("heading", { name: "Use your existing app folder" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/local codex project/i).length).toBeGreaterThan(0);
    expect(document.body).not.toHaveTextContent("git add .");
    expect(document.body).not.toHaveTextContent("git init");
  });

  it("keeps published imported-app syncing inside a local Codex project", async () => {
    await renderPage({
      publishStatus: "SUCCEEDED",
      sourceOfTruth: "IMPORTED_REPOSITORY",
      repositoryImport: {
        importStatus: "SUCCEEDED",
        sourceRepositoryUrl: "https://github.com/example/source",
        preparationStatus: "COMMITTED",
        preparationMode: "DIRECT_COMMIT",
      },
    }, "repository");

    expect(
      screen.getByRole("heading", { name: "Before opening Codex" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/use codex to sync your imported app/i),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("git remote add portal");
    expect(document.body).not.toHaveTextContent("git pull portal");
    expect(document.body).not.toHaveTextContent("git push portal");
  });

  it("renders unpublished app details for an admin", async () => {
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({
      id: "role-123",
      userId: "user-123",
      role: "ADMIN",
      createdAt: new Date("2026-08-18T12:00:00Z"),
      updatedAt: new Date("2026-08-18T12:00:00Z"),
    });

    await renderPage();

    expect(
      screen.getByRole("heading", { name: "Campus Dashboard", level: 1 }),
    ).toBeInTheDocument();
  });
});

describe("DownloadPage admin publishing recovery", () => {
  beforeEach(() => {
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({
      id: "role-123",
      userId: "user-123",
      role: "ADMIN",
      createdAt: new Date("2026-08-18T12:00:00Z"),
      updatedAt: new Date("2026-08-18T12:00:00Z"),
    });
  });

  it.each(["CHECKING", "REPAIRING"] as const)(
    "waits safely while publishing setup is %s",
    async (publishingSetupStatus) => {
      await renderPage({ publishingSetupStatus });

      expect(screen.getByText(/publishing check is still running/i)).toBeInTheDocument();
      expect(
        screen.getByRole("link", { name: /view publishing progress/i }),
      ).toHaveAttribute("href", "/onboarding/request-123");
      expect(
        screen.queryByRole("button", { name: /retry publish/i }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /repair publishing setup/i }),
      ).not.toBeInTheDocument();
    },
  );

  it.each(["NEEDS_REPAIR", "BLOCKED"] as const)(
    "offers valid retry and repair recovery while setup is %s",
    async (publishingSetupStatus) => {
      await renderPage({ publishingSetupStatus });

      expect(
        screen.getByRole("button", { name: "Retry Publish" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Repair Publishing Setup" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Retry Publish" }).closest("details"),
      ).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "Repair Publishing Setup" })
          .closest("details"),
      ).toBeNull();
    },
  );

  it("offers setup repair after a failed publish whose saved setup is ready", async () => {
    await renderPage({ publishingSetupStatus: "READY" });

    expect(
      screen.getByRole("button", { name: "Retry Publish" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Repair Publishing Setup" }),
    ).toBeInTheDocument();
  });

  it("keeps setup repair absent for a deleted publish", async () => {
    await renderPage({
      publishStatus: "DELETED",
      publishingSetupStatus: "NEEDS_REPAIR",
    });

    expect(
      screen.queryByRole("button", { name: /retry publish/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /repair publishing setup/i }),
    ).not.toBeInTheDocument();
  });

  it("keeps the disable auto-deploy control visible while grouping diagnostics in Deployment details", async () => {
    await renderPage({
      deploymentTriggerMode: "PUSH_TO_DEPLOY",
      publishStatus: "SUCCEEDED",
      azureWebAppName: "campus-dashboard",
      deploymentTarget: "Azure App Service",
      primaryPublishUrl: "https://campus-dashboard.azurewebsites.net",
      publishAttempts: [
        {
          githubWorkflowRunUrl:
            "https://github.com/cedarville-it/campus-dashboard/actions/runs/123",
        },
      ],
    }, "deployment");

    expect(
      screen.getByRole("button", { name: "Disable Auto-Deploy" }).closest("details"),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Deployment log" }).closest("details"),
    ).not.toBeNull();
  });

  it("keeps publish and repair mutations absent before imported preparation", async () => {
    await renderPage({
      sourceOfTruth: "IMPORTED_REPOSITORY",
      publishingSetupStatus: "NEEDS_REPAIR",
      repositoryImport: {
        importStatus: "SUCCEEDED",
        sourceRepositoryUrl: "https://github.com/example/source",
        preparationStatus: "FAILED",
        preparationMode: "DIRECT_COMMIT",
      },
    });

    expect(screen.getByText(/complete the sign-in review above/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Retry Publish" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /repair publishing setup/i }),
    ).not.toBeInTheDocument();
  });
});

describe("DownloadPage actor-specific GitHub access", () => {
  it.each([
    {
      actorUserId: "owner-123",
      githubUsername: "owner-name",
      role: "owner",
      event: "REPOSITORY_ACCESS_FAILED",
      status: "FAILED",
      expected: /could not confirm repository access for @owner-name/i,
    },
    {
      actorUserId: "collaborator-123",
      githubUsername: "collaborator-name",
      role: "collaborator",
      event: "REPOSITORY_ACCESS_SUCCEEDED",
      status: "INVITED",
      expected: /github invited @collaborator-name/i,
    },
    {
      actorUserId: "admin-123",
      githubUsername: "admin-name",
      role: "admin",
      event: "REPOSITORY_ACCESS_SUCCEEDED",
      status: "GRANTED",
      expected: /repository access has been granted/i,
    },
  ] as const)(
    "renders the durable $status outcome for the $role actor only",
    async ({ actorUserId, githubUsername, role, event, status, expected }) => {
      vi.mocked(getCurrentUserIdOrNull).mockResolvedValue(actorUserId);
      pageDb.findActor.mockResolvedValue({ githubUsername });
      if (role === "admin") {
        vi.mocked(prisma.userRole.findFirst).mockResolvedValue({
          id: "role-123",
          userId: actorUserId,
          role: "ADMIN",
          createdAt: new Date("2026-08-18T12:00:00Z"),
          updatedAt: new Date("2026-08-18T12:00:00Z"),
        });
      }
      pageDb.findAccess.mockResolvedValue({
        event,
        details: {
          requestId: "request-123",
          actorUserId,
          githubUsername,
          accessStatus: status,
          safeSummary: "secret=provider-detail&token=raw-token",
        },
      });

      await renderPage({
        userId: "owner-123",
        publishStatus: "SUCCEEDED",
        repositoryAccessStatus: "FAILED",
        repositoryAccessNote:
          "GitHub access failed for @another-actor: secret=other-actor-detail",
      }, "repository");

      expect(screen.getByText(expected)).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(
        /another-actor|other-actor-detail|provider-detail|raw-token|secret=/i,
      );
      expect(prisma.auditLog.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: expect.arrayContaining([
              { details: { path: ["actorUserId"], equals: actorUserId } },
            ]),
          }),
        }),
      );
    },
  );

  it("keeps one actor's durable grant when another actor last wrote shared failure", async () => {
    pageDb.findActor.mockResolvedValue({
      githubUsername: "collaborator-name",
    });
    pageDb.findAccess.mockResolvedValue({
      event: "REPOSITORY_ACCESS_SUCCEEDED",
      details: {
        requestId: "request-123",
        actorUserId: "user-123",
        githubUsername: "collaborator-name",
        accessStatus: "GRANTED",
      },
    });

    await renderPage({
      publishStatus: "SUCCEEDED",
      repositoryAccessStatus: "FAILED",
      repositoryAccessNote:
        "GitHub access failed for @owner-name: secret=owner-provider-detail",
    }, "repository");

    expect(
      screen.getByText(/repository access has been granted/i),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/owner-name|owner-provider-detail/i);
  });
});

describe("DownloadPage diagnostic redaction", () => {
  const hostileSummary =
    "Azure response https://management.azure.com/op?token=raw-token secret=provider-detail";

  it.each(["deployment", "repository", "support"] as const)("keeps provider evidence out of the ordinary-user %s section", async (section) => {
    await renderPage({
      publishStatus: "SUCCEEDED",
      publishErrorSummary: hostileSummary,
      publishingSetupErrorSummary: `Error.message: ${hostileSummary}`,
      publishSetupChecks: [
        {
          checkKey: "azure_resource_access",
          status: "FAIL",
          message: `Provider metadata requestId=raw-123 ${hostileSummary}`,
          metadata: { requestId: "secret=metadata-detail" },
        },
      ],
      sourceOfTruth: "IMPORTED_REPOSITORY",
      repositoryImport: {
        importStatus: "FAILED",
        importErrorSummary: `Import ${hostileSummary}`,
        compatibilityStatus: "UNSUPPORTED",
        preparationStatus: "FAILED",
        preparationMode: "DIRECT_COMMIT",
        preparationErrorSummary: `Preparation ${hostileSummary}`,
      },
    }, section);

    expect(document.body.innerHTML).not.toMatch(
      /management\.azure\.com|raw-token|provider-detail|raw-123|metadata-detail|secret=|error\.message/i,
    );
  });

  it("shows raw provider diagnostics only to an admin", async () => {
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({
      id: "role-123",
      userId: "user-123",
      role: "ADMIN",
      createdAt: new Date("2026-08-18T12:00:00Z"),
      updatedAt: new Date("2026-08-18T12:00:00Z"),
    });

    await renderPage({
      publishErrorSummary: hostileSummary,
      publishingSetupErrorSummary: `Error.message: ${hostileSummary}`,
      publishSetupChecks: [
        {
          checkKey: "azure_resource_access",
          status: "FAIL",
          message: `Provider metadata requestId=raw-123 ${hostileSummary}`,
          metadata: { requestId: "secret=metadata-detail" },
        },
      ],
    });

    expect(document.body).toHaveTextContent("provider-detail");
    expect(document.body).toHaveTextContent("raw-123");
  });
});

describe("DownloadPage share links", () => {
  it("shows the stored share link on the app overview", async () => {
    await renderPage({
      publishStatus: "SUCCEEDED",
      azureWebAppName: "campus-dashboard-123",
      azureDefaultHostName: "campus-dashboard-123.azurewebsites.net",
      lastPublishedAt: new Date(),
      launchAlias: { alias: "campus-dashboard" },
    }, "overview");
    expect(screen.getByRole("textbox", { name: "Share link" })).toHaveAttribute("value", expect.stringContaining("/launch/campus-dashboard"));
    expect(screen.getByRole("button", { name: "Copy share link" })).toBeVisible();
  });

  it("does not offer browser share links for MCP servers", async () => {
    await renderPage({ publishStatus: "SUCCEEDED", template: { slug: "mcp-server" } }, "overview");
    expect(screen.queryByRole("region", { name: "App share link" })).not.toBeInTheDocument();
  });
});

describe("DownloadPage MCP connections", () => {
  it.each(["admin", "owner-admin", "collaborator", "registered", "unavailable"])(
    "limits ChatGPT callback access in the MCP overview for %s",
    async viewer => {
      vi.stubEnv("AZURE_PUBLISH_MCP_SELF_SERVICE", "true");
      try {
        if (viewer !== "collaborator") vi.mocked(prisma.userRole.findFirst).mockResolvedValue({ role: "ADMIN" } as never);
        await renderPage({
          userId: viewer === "owner-admin" ? "user-123" : "another-owner",
          publishStatus: "SUCCEEDED",
          template: { slug: "mcp-server" },
          mcpConfiguration: {
            endpointUrl: "https://tools.azurewebsites.net/api/mcp",
            tenantId: "tenant",
            setupStatus: "READY",
            checkedAt: null,
            probeStatus: viewer === "unavailable" ? "FAILED" : "PASSED",
            callbackRegisteredAt: viewer === "registered" ? new Date("2026-12-15T12:00:00Z") : null,
          },
        }, "overview");
        const card = within(screen.getByRole("region", { name: "MCP server connection" }));
        expect(Boolean(card.queryByRole("heading", { name: "Connect to ChatGPT" }))).toBe(viewer !== "collaborator");
        expect(Boolean(card.queryByRole("button", { name: "Register callback" }))).toBe(viewer === "owner-admin");
        expect(Boolean(card.queryByRole("textbox"))).toBe(viewer === "owner-admin");
        if (viewer === "admin" || viewer === "registered" || viewer === "unavailable") {
          expect(card.getByText(/Only the app owner/)).toBeVisible();
          expect(card.queryByText("OAuth settings") !== null).toBe(viewer !== "unavailable");
        }
        if (viewer === "admin") expect(card.getByText(/no recorded callback/)).toBeVisible();
        if (viewer === "registered") expect(card.getByText(/15 Dec 2026/)).toBeVisible();
        if (viewer === "unavailable") expect(card.getByText(/currently unavailable/)).toBeVisible();
      } finally { vi.unstubAllEnvs(); }
    },
  );
});
