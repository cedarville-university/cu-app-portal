import type {
  AppRequest,
  AuditLog,
  Prisma,
  PublishAttempt,
  PublishSetupCheck,
  RepositoryImport,
} from "@prisma/client";
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppOnboardingPage from "./page";
vi.mock("@/features/repository-imports/login-review", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/repository-imports/login-review")>(),
  getImportedLoginReview: vi.fn().mockResolvedValue({ status: "REVIEWED", commitSha: "a".repeat(40), sourcePaths: ["src/auth.ts"], findings: [], evidence: "Code review confirmed" }),
}));

type ImportFixture = Pick<RepositoryImport,
  "id" | "importStatus" | "compatibilityStatus" | "preparationStatus" | "preparationMode"
> & Partial<RepositoryImport>;

type AppFixture = Pick<AppRequest,
  "id"
  | "userId"
  | "appName"
  | "sourceOfTruth"
  | "submittedConfig"
  | "supportReference"
  | "repositoryStatus"
  | "repositoryUrl"
  | "repositoryDefaultBranch"
  | "repositoryAccessStatus"
  | "repositoryAccessNote"
  | "publishingSetupStatus"
  | "publishingSetupErrorSummary"
  | "publishStatus"
  | "publishErrorSummary"
  | "primaryPublishUrl"
  | "publishUrl"
> & Partial<AppRequest> & {
  repositoryImport: ImportFixture | null;
  user: { githubUsername: string | null };
  publishAttempts: PublishAttempt[];
  publishSetupChecks: PublishSetupCheck[];
};

type ImportedAppFixture = Omit<AppFixture, "repositoryImport"> & { repositoryImport: ImportFixture };

// Prisma's generic ReturnType omits selected relations; model this page's fixtures directly.
const pageDb = vi.hoisted(() => ({
  findApp: vi.fn<(args: Prisma.AppRequestFindFirstArgs) => Promise<AppFixture | null>>(),
  findActor: vi.fn<(args: Prisma.UserFindUniqueArgs) => Promise<{ githubUsername: string | null } | null>>(),
  findAccess: vi.fn<(args: Prisma.AuditLogFindFirstArgs) => Promise<Pick<AuditLog, "event" | "details"> | null>>(),
}));

const mockUseFormStatus = vi.hoisted(() => vi.fn());

vi.mock("react-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom")>();

  return {
    ...actual,
    useFormStatus: mockUseFormStatus,
  };
});

vi.mock("@/features/app-requests/current-user", () => ({
  getCurrentUserIdOrNull: vi.fn(),
}));

vi.mock("@/features/publishing/actions", () => ({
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
  retryLocalUploadAction: vi.fn(),
  retryRepositoryImportAction: vi.fn(),
  verifyExistingAppPreparationAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
  useRouter: vi.fn(() => ({ refresh: vi.fn() })),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: pageDb.findActor,
    },
    userRole: {
      findFirst: vi.fn(),
    },
    appRequest: {
      findFirst: pageDb.findApp,
    },
    repositoryAccessGrant: { findUnique: vi.fn(async () => null) },
    auditLog: {
      findFirst: pageDb.findAccess,
    },
  },
}));

import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { prisma } from "@/lib/db";
import { getImportedLoginReview } from "@/features/repository-imports/login-review";

function generatedApp(
  overrides: Partial<AppFixture> = {},
): AppFixture {
  return {
    id: "req_123",
    userId: "owner-123",
    appName: "Campus Dashboard",
    sourceOfTruth: "PORTAL_MANAGED_REPO",
    submittedConfig: {},
    supportReference: "SUP-20260818-ABC123",
    repositoryStatus: "READY",
    repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
    repositoryDefaultBranch: "main",
    repositoryAccessStatus: "NOT_REQUESTED",
    repositoryAccessNote: null,
    publishingSetupStatus: "NOT_CHECKED",
    publishingSetupErrorSummary: null,
    publishStatus: "NOT_STARTED",
    publishErrorSummary: null,
    primaryPublishUrl: null,
    publishUrl: null,
    publishAttempts: [],
    publishSetupChecks: [],
    repositoryImport: null,
    user: { githubUsername: "owner-name" },
    ...overrides,
  };
}

function importedApp(
  overrides: Partial<ImportedAppFixture> = {},
): ImportedAppFixture {
  return {
    ...generatedApp(),
    sourceOfTruth: "IMPORTED_REPOSITORY",
    repositoryImport: {
      id: "import_123",
      sourceRepositoryUrl:
        "https://github.com/external-org/campus-dashboard",
      importStatus: "SUCCEEDED",
      importErrorSummary: null,
      compatibilityStatus: "COMPATIBLE",
      preparationStatus: "PENDING_USER_CHOICE",
      preparationMode: null,
      preparationPullRequestUrl: null,
      preparationErrorSummary: null,
    },
    ...overrides,
  };
}

// Publishing/preparation controls are distinct from the newly visible Codex
// access and copy controls, whose behavior has dedicated assertions below.
function workflowButtons() {
  const handoff = screen.queryByRole("region", { name: "Codex handoff" });
  return screen.getAllByRole("button").filter((button) => !handoff?.contains(button));
}

async function renderPage(
  searchParams: Record<string, string | undefined> = {},
) {
  render(
    await AppOnboardingPage({
      params: Promise.resolve({ requestId: "req_123" }),
      searchParams: Promise.resolve(searchParams),
    }),
  );
}

beforeEach(() => {
  mockUseFormStatus.mockReturnValue({ pending: false });
  vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("collaborator-123");
  vi.mocked(prisma.userRole.findFirst).mockResolvedValue(null);
  pageDb.findActor.mockResolvedValue({
    githubUsername: "collaborator-name",
  });
  pageDb.findApp.mockResolvedValue(generatedApp());
  pageDb.findAccess.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AppOnboardingPage generated apps", () => {
  it("offers Check Health after a publish failure without requiring another deployment", async () => {
    pageDb.findApp.mockResolvedValue(generatedApp({ azureWebAppName: "arkanoid", publishStatus: "FAILED", publishingSetupStatus: "READY" }));
    await renderPage();
    expect(screen.getByRole("button", { name: "Check Health" })).toBeInTheDocument();
  });
  it("shows automatic Develop-stage progress while the repository is pending", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryStatus: "PENDING",
        repositoryUrl: null,
      }),
    );

    await renderPage();

    const progress = screen.getByRole("list", { name: /app setup progress/i });
    expect(within(progress).getByText("Develop")).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(
      screen.getByRole("heading", {
        name: /the portal is creating your app's code home/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/usually finishes within a few minutes/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      /checks the code home automatically/i,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(
      screen.getByText(/technical details for support/i).closest("details"),
    ).not.toHaveAttribute("open");
    expect(screen.getByText("SUP-20260818-ABC123")).toBeInTheDocument();
  });

  it("offers only a safe repository retry after repository setup fails", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryStatus: "FAILED",
        repositoryUrl: null,
        publishErrorSummary:
          "GitHub App installation 404 for cedarville-it; provider request gh-raw-123.",
      }),
    );

    await renderPage();

    const progress = screen.getByRole("list", { name: /app setup progress/i });
    expect(within(progress).getByText("Develop")).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(
      screen.getByRole("heading", {
        name: /the app's code home needs another try/i,
      }),
    ).toBeInTheDocument();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/your starter and saved request are safe/i);
    expect(alert).not.toHaveTextContent(/github|installation|gh-raw-123/i);
    expect(
      screen.getByText(
        /create or reconnect that private code home using the saved starter/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/does not publish your app or delete its saved work/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/moves to the next safe code step automatically/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try code-home setup again" }),
    ).toBeInTheDocument();
    expect(workflowButtons()).toHaveLength(1);
    expect(screen.queryByLabelText("GitHub username")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /publish|publishing setup/i }),
    ).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/gh-raw-123|installation 404/i);
    expect(screen.getByText("SUP-20260818-ABC123")).toBeInTheDocument();
  });

  it("uses the signed-in actor's GitHub username rather than the app owner's", async () => {
    await renderPage({ path: "customize", account: "existing" });

    expect(screen.getByDisplayValue("collaborator-name")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("owner-name")).not.toBeInTheDocument();
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "collaborator-123" },
      select: { githubUsername: true, email: true },
    });
    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith({
      where: {
        id: "req_123",
        OR: [
          { userId: "collaborator-123" },
          { collaborators: { some: { userId: "collaborator-123" } } },
        ],
      },
      include: {
        repositoryImport: true,
        publishAttempts: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
        publishSetupChecks: {
          orderBy: { checkedAt: "desc" },
          take: 7,
        },
      },
    });
  });

  it("uses an admin actor's GitHub username without changing admin access", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("admin-123");
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({
      id: "role-123",
      userId: "admin-123",
      role: "ADMIN",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    pageDb.findActor.mockResolvedValue({
      githubUsername: "admin-name",
    });

    await renderPage({ path: "customize", account: "existing" });

    expect(screen.getByDisplayValue("admin-name")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("owner-name")).not.toBeInTheDocument();
    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith({
      where: { id: "req_123" },
      include: {
        repositoryImport: true,
        publishAttempts: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
        publishSetupChecks: {
          orderBy: { checkedAt: "desc" },
          take: 7,
        },
      },
    });
  });

  it("does not treat the owner's granted GitHub status as collaborator access", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote: "GitHub access is ready for @owner-name.",
      }),
    );

    await renderPage({ path: "customize" });

    expect(screen.getByDisplayValue("collaborator-name")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /send repository invite/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Publish to Azure" }),
    ).not.toBeInTheDocument();
  });

  it("does not show the owner's failed GitHub access or retry to a collaborator", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryAccessStatus: "FAILED",
        repositoryAccessNote:
          "GitHub access failed for @owner-name: GitHub could not find that account.",
      }),
    );

    await renderPage({ path: "customize" });

    expect(screen.getByDisplayValue("collaborator-name")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /send repository invite/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/github could not find that account/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /try github access again/i }),
    ).not.toBeInTheDocument();
  });

  it("uses the collaborator's durable outcome after another actor overwrites the shared columns", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryAccessStatus: "FAILED",
        repositoryAccessNote:
          "GitHub access failed for @owner-name: secret=owner-provider-detail",
      }),
    );
    pageDb.findAccess.mockResolvedValue({
      event: "REPOSITORY_ACCESS_SUCCEEDED",
      details: {
        requestId: "req_123",
        actorUserId: "collaborator-123",
        githubUsername: "collaborator-name",
        accessStatus: "GRANTED",
      },
    });

    await renderPage({ path: "customize" });

    expect(
      screen.getByRole("heading", { name: /customize your app with codex/i }),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/owner-name|owner-provider-detail/i);
  });

  it("renders only the actor-safe failure summary from a durable failed outcome", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote: "GitHub access is ready for @owner-name.",
      }),
    );
    pageDb.findAccess.mockResolvedValue({
      event: "REPOSITORY_ACCESS_FAILED",
      details: {
        requestId: "req_123",
        actorUserId: "collaborator-123",
        githubUsername: "collaborator-name",
        accessStatus: "FAILED",
        safeSummary: "secret=provider-detail&token=raw-token",
      },
    });

    await renderPage({ path: "customize" });

    expect(screen.getByRole("alert")).toHaveTextContent(
      /could not confirm repository access for @collaborator-name/i,
    );
    expect(document.body).not.toHaveTextContent(
      /owner-name|provider-detail|raw-token|secret=/i,
    );
    expect(
      screen.getByRole("button", { name: /try github access again/i }),
    ).toBeInTheDocument();
  });

  it("lets a generated-app user publish the starter or customize it first", async () => {
    await renderPage();

    expect(
      screen.queryByRole("link", { name: /open your private code home on github/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /publish the starter now/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /customize it with codex first/i }),
    ).toHaveAttribute("href", "/onboarding/req_123?path=customize");
    expect(workflowButtons()).toHaveLength(1);
  });

  it("shows the path choice before using a legacy granted-access status", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote:
          "GitHub access is ready for @collaborator-name.",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: /publish the starter now/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /customize it with codex first/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Publish to Azure" }),
    ).not.toBeInTheDocument();
  });

  it("publishes the starter without requiring GitHub access", async () => {
    pageDb.findActor.mockResolvedValue({
      githubUsername: null,
    });
    pageDb.findApp.mockResolvedValue(
      generatedApp({ repositoryAccessStatus: "INVITED" }),
    );

    await renderPage({ path: "starter" });

    expect(
      screen.getByRole("button", { name: "Publish to Azure" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("GitHub username")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/accept the invitation on github/i),
    ).not.toBeInTheDocument();
  });

  it("guides a published starter through GitHub access before showing app details", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        publishStatus: "SUCCEEDED",
        primaryPublishUrl: "https://campus-dashboard.azurewebsites.net",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("heading", { name: /give codex access to your app code/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("GitHub username")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /your app is online/i }),
    ).not.toBeInTheDocument();
  });

  it("shows the Codex handoff after GitHub access without offering another publish", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        publishStatus: "SUCCEEDED",
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote:
          "GitHub access is ready for @collaborator-name.",
        primaryPublishUrl: "https://campus-dashboard.azurewebsites.net",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("heading", { name: /customize your app with codex/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/your app is already online/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open your app" })).toHaveAttribute(
      "href",
      "https://campus-dashboard.azurewebsites.net",
    );
    expect(screen.getByRole("link", { name: "Open app details" })).toHaveAttribute(
      "href",
      "/download/req_123",
    );
    expect(screen.queryByRole("button", { name: "Publish to Azure" })).not.toBeInTheDocument();
  });

  it("ignores unsupported generated path values", async () => {
    await renderPage({ path: "surprise" });

    expect(
      screen.getByRole("button", { name: /publish the starter now/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /customize it with codex first/i }),
    ).toBeInTheDocument();
  });

  it("gives distinct account paths while preserving the customize choice", async () => {
    pageDb.findActor.mockResolvedValue({
      githubUsername: null,
    });

    await renderPage({ path: "customize" });

    expect(
      screen.queryByRole("link", { name: /open your private code home on github/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "I already have a GitHub account" }),
    ).toHaveAttribute(
      "href",
      "/onboarding/req_123?path=customize&account=existing",
    );
    expect(
      screen.getByRole("link", { name: "I need to create one" }),
    ).toHaveAttribute(
      "href",
      "/onboarding/req_123?path=customize&account=new",
    );
    expect(
      screen.getByRole("link", { name: "I need to create one" }),
    ).toHaveClass("btn--primary-solid");
    expect(
      screen.getByRole("link", { name: "I already have a GitHub account" }),
    ).toHaveClass("btn--secondary");
    expect(screen.queryByLabelText("GitHub username")).not.toBeInTheDocument();
  });

  it("explains how to create an account and return to the username form", async () => {
    pageDb.findActor.mockResolvedValue({
      githubUsername: null,
    });

    await renderPage({ path: "customize", account: "new" });

    expect(
      screen.getByRole("link", { name: /create a github account/i }),
    ).toHaveAttribute("href", "https://github.com/signup");
    expect(
      screen.getByText(/return to this portal tab/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "I created my account" }),
    ).toHaveAttribute(
      "href",
      "/onboarding/req_123?path=customize&account=existing",
    );
    expect(screen.queryByLabelText("GitHub username")).not.toBeInTheDocument();
  });

  it("lets an invited actor ask GitHub to confirm accepted access", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryAccessStatus: "INVITED",
        repositoryAccessNote:
          "GitHub invited @collaborator-name to this repository.",
      }),
    );

    await renderPage({ path: "customize" });

    expect(
      screen.getByRole("link", { name: /open your github invitation/i }),
    ).toHaveAttribute(
      "href",
      "https://github.com/cedarville-it/campus-dashboard",
    );
    expect(
      screen.getByText(/accept the invitation on github/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "I've accepted the invitation" }),
    ).toBeInTheDocument();
  });

  it("shows the saved access failure and lets the actor retry", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryAccessStatus: "FAILED",
        repositoryAccessNote:
          "GitHub access failed for @collaborator-name: GitHub could not find that account.",
      }),
    );

    await renderPage({ path: "customize" });

    expect(
      screen.getByText(
        /could not confirm repository access for @collaborator-name/i,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /try github access again/i }),
    ).toBeInTheDocument();
  });

  it("gives an actor with access the beginner Codex prompt and publish action", async () => {
    pageDb.findApp.mockResolvedValue(
      generatedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote:
          "GitHub access is ready for @collaborator-name.",
      }),
    );

    await renderPage({ path: "customize" });

    expect(
      screen.getByText(/create a local codex project first/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Before opening Codex" }),
    ).toBeInTheDocument();
    const checklist = screen.getByRole("region", {
      name: "Before opening Codex",
    });
    expect(within(checklist).getByText(/company portal/i)).toBeInTheDocument();
    expect(within(checklist).getByText(/Cedarville login scripts/i)).toBeInTheDocument();
    expect(
      within(checklist).getByText(
        (_, element) =>
          element?.tagName === "LI" &&
          /new, empty folder named.*campus dashboard/i.test(
            element.textContent ?? "",
          ),
      ),
    ).toBeInTheDocument();
    expect(
      within(checklist).getByText(/make it the primary folder/i),
    ).toBeInTheDocument();
    expect(
      within(checklist).getByText(/do not use quick chat/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /how to add a local codex project/i }),
    ).toHaveAttribute("href", "https://learn.chatgpt.com/docs/projects");
    expect(
      screen.getByRole("button", { name: /copy codex handoff prompt/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/the person i am helping is a beginner/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Publish to Azure" }),
    ).toBeInTheDocument();
  });
});

describe("AppOnboardingPage imported and local preparation", () => {
  it.each(["PENDING", "FAILED"] as const)("offers a resumable local upload before an import record exists (%s)", async repositoryStatus => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("owner-123");
    pageDb.findApp.mockResolvedValue(generatedApp({
      sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig: { localOnlySource: true },
      repositoryStatus, repositoryUrl: null, repositoryImport: null,
    }));
    await renderPage();
    expect(screen.getByRole("button", { name: "Resume upload" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Check setup status" })).toHaveAttribute("href", "/onboarding/req_123");
    expect(pageDb.findAccess).not.toHaveBeenCalled();
  });

  it.each([
    ["PENDING", /your app is queued to be copied/i, /waiting for a protected worker/i],
    ["RUNNING", /your app is being copied/i, /copying the repository history/i],
  ] as const)("shows %s import progress without a retry", async (importStatus, heading, copy) => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryStatus: "PENDING",
        repositoryUrl: null,
        repositoryImport: {
          ...importedApp().repositoryImport,
          importStatus,
          preparationStatus: "NOT_STARTED",
        },
      }),
    );

    await renderPage();

    expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    expect(screen.getByText(copy)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/checks import progress/i);
    expect(screen.queryByRole("button", { name: /try import again/i })).not.toBeInTheDocument();
  });

  it("asks a local-app user about GitHub before showing the username field", async () => {
    pageDb.findActor.mockResolvedValue({
      githubUsername: null,
    });
    pageDb.findApp.mockResolvedValue(
      importedApp({
        submittedConfig: { localOnlySource: true },
        repositoryAccessStatus: "NOT_REQUESTED",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("heading", { name: /give codex access to your app code/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "I already have a GitHub account" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "I need to create one" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("GitHub username")).not.toBeInTheDocument();
  });

  it("walks a new local-app user through choosing and finding a GitHub username", async () => {
    pageDb.findActor.mockResolvedValue({
      githubUsername: null,
    });
    pageDb.findApp.mockResolvedValue(
      importedApp({
        submittedConfig: { localOnlySource: true },
        repositoryAccessStatus: "NOT_REQUESTED",
      }),
    );

    await renderPage({ account: "new" });

    expect(
      screen.getByRole("link", { name: /create a github account/i }),
    ).toHaveAttribute("href", "https://github.com/signup");
    expect(screen.getByText(/choose a github username/i)).toBeInTheDocument();
    expect(screen.getByText(/complete github's verification/i)).toBeInTheDocument();
    expect(
      screen.getByText(/return to this portal tab/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "I created my account" }),
    ).toHaveAttribute(
      "href",
      "/onboarding/req_123?account=existing",
    );
    expect(screen.queryByLabelText("GitHub username")).not.toBeInTheDocument();
  });

  it("explains exactly which GitHub account name belongs in the username field", async () => {
    pageDb.findActor.mockResolvedValue({
      githubUsername: null,
    });
    pageDb.findApp.mockResolvedValue(
      importedApp({
        submittedConfig: { localOnlySource: true },
        repositoryAccessStatus: "NOT_REQUESTED",
      }),
    );

    await renderPage({ account: "existing" });

    expect(screen.getByLabelText("GitHub username")).toBeInTheDocument();
    expect(
      screen.getByText(/not your email address or display name/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/appears after github\.com\/ in your profile address/i),
    ).toBeInTheDocument();
  });

  it("offers only direct preparation while an imported app awaits a choice", async () => {
    pageDb.findApp.mockResolvedValue(importedApp());

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Prepare my app for publishing" }),
    ).toBeInTheDocument();
    expect(document.querySelector('input[name="preparationMode"]')).toHaveValue(
      "DIRECT_COMMIT",
    );
    expect(workflowButtons()).toHaveLength(1);
  });

  it("checks preparation progress automatically without offering a stale action", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryImport: {
          ...importedApp().repositoryImport,
          preparationStatus: "RUNNING",
          preparationMode: "DIRECT_COMMIT",
        },
      }),
    );

    await renderPage();

    expect(screen.getByRole("status")).toHaveTextContent(
      /checking your app automatically/i,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("retries a failed preparation with its stored prior mode only", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote:
          "GitHub access is ready for @collaborator-name.",
        repositoryImport: {
          ...importedApp().repositoryImport,
          preparationStatus: "FAILED",
          preparationMode: "PULL_REQUEST",
          preparationErrorSummary: "GitHub was temporarily unavailable.",
        },
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Try preparation again" }),
    ).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/github was temporarily unavailable/i);
    expect(document.querySelector('input[name="preparationMode"]')).toHaveValue(
      "PULL_REQUEST",
    );
    expect(workflowButtons()).toHaveLength(1);
  });

  it("highlights an unsupported GitHub repository as a blocking compatibility issue", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote: "GitHub access is ready for @collaborator-name.",
        repositoryImport: {
          ...importedApp().repositoryImport,
          compatibilityStatus: "UNSUPPORTED",
          preparationStatus: "FAILED",
          preparationMode: "DIRECT_COMMIT",
          preparationErrorSummary:
            "Repository is not compatible with v1 Azure publishing. Fastify repositories are not currently supported.",
        },
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("heading", {
        name: "This repository is not compatible with managed publishing",
      }),
    ).toBeInTheDocument();
    const handoff = screen.getByRole("region", { name: "Codex handoff" });
    expect(handoff.querySelector("pre")?.textContent).toContain(
      "CU Launch compatibility feedback: Repository is not compatible with v1 Azure publishing. Fastify repositories are not currently supported.",
    );
    expect(handoff.querySelector("pre")?.textContent).toContain("BEGIN CU LAUNCH SKILL");
    const compatibilityAlert = screen.getByRole("alert");
    expect(compatibilityAlert).toHaveClass("error-box");
    expect(
      within(compatibilityAlert).getByRole("heading", {
        name: "Publishing compatibility issue",
      }),
    ).toBeInTheDocument();
    expect(compatibilityAlert).toHaveTextContent(
      "Fastify repositories are not currently supported.",
    );
    expect(compatibilityAlert).toHaveTextContent(
      /change the repository before trying preparation again/i,
    );
    expect(
      screen.getByRole("button", { name: "Try preparation again" }),
    ).toBeInTheDocument();
  });

  it("does not offer a pull-request retry using another actor's GitHub access", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote: "GitHub access is ready for @owner-name.",
        repositoryImport: {
          ...importedApp().repositoryImport,
          preparationStatus: "FAILED",
          preparationMode: "PULL_REQUEST",
          preparationErrorSummary: "GitHub was temporarily unavailable.",
        },
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: /send repository invite/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try preparation again" }),
    ).not.toBeInTheDocument();
  });

  it("requires current-actor GitHub access before offering conflict review", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote: "GitHub access is ready for @owner-name.",
        repositoryImport: {
          ...importedApp().repositoryImport,
          compatibilityStatus: "CONFLICTED",
          preparationStatus: "BLOCKED",
          preparationErrorSummary:
            "Existing publishing files need a safe review.",
        },
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: /send repository invite/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open a safe review on GitHub" }),
    ).not.toBeInTheDocument();
  });

  it("offers only a safe GitHub review for an accessible conflict", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote:
          "GitHub access is ready for @collaborator-name.",
        repositoryImport: {
          ...importedApp().repositoryImport,
          compatibilityStatus: "CONFLICTED",
          preparationStatus: "BLOCKED",
          preparationErrorSummary:
            "Existing publishing files need a safe review.",
        },
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Open a safe review on GitHub" }),
    ).toBeInTheDocument();
    expect(document.querySelector('input[name="preparationMode"]')).toHaveValue(
      "PULL_REQUEST",
    );
    expect(workflowButtons()).toHaveLength(1);
  });

  it("shows the opened review and only verifies after the user approves it", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryImport: {
          ...importedApp().repositoryImport,
          preparationStatus: "PULL_REQUEST_OPENED",
          preparationMode: "PULL_REQUEST",
          preparationPullRequestUrl:
            "https://github.com/cedarville-it/campus-dashboard/pull/12",
        },
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("link", { name: "Open the GitHub review" }),
    ).toHaveAttribute(
      "href",
      "https://github.com/cedarville-it/campus-dashboard/pull/12",
    );
    expect(
      screen.getByRole("button", { name: "I've approved the changes" }),
    ).toBeInTheDocument();
    expect(workflowButtons()).toHaveLength(1);
  });

  it("gives a local app the beginner upload prompt before direct preparation", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        submittedConfig: { localOnlySource: true },
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote:
          "GitHub access is ready for @collaborator-name.",
      }),
    );

    await renderPage();

    expect(
      screen.getByText(/connect the local "campus dashboard" project/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Before opening Codex" }),
    ).toBeInTheDocument();
    const checklist = screen.getByRole("region", {
      name: "Before opening Codex",
    });
    expect(within(checklist).getByText(/company portal/i)).toBeInTheDocument();
    expect(within(checklist).getByText(/Cedarville login scripts/i)).toBeInTheDocument();
    expect(
      within(checklist).getByText(/folder that already contains your app/i),
    ).toBeInTheDocument();
    expect(
      within(checklist).getByText(/make it the primary folder/i),
    ).toBeInTheDocument();
    expect(
      within(checklist).getByText(/do not use quick chat/i),
    ).toBeInTheDocument();
    expect(
      within(checklist).queryByText(
        (_, element) =>
          element?.tagName === "LI" &&
          /new, empty folder named.*campus dashboard/i.test(
            element.textContent ?? "",
          ),
      ),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "My code has been uploaded" }),
    ).toBeInTheDocument();
    expect(document.querySelector('input[name="preparationMode"]')).toHaveValue(
      "DIRECT_COMMIT",
    );
    expect(workflowButtons()).toHaveLength(2);
  });

  it("returns an incompatible local app to Codex repair and upload guidance", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        submittedConfig: { localOnlySource: true },
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote:
          "GitHub access is ready for @collaborator-name.",
        repositoryImport: {
          ...importedApp().repositoryImport,
          compatibilityStatus: "UNSUPPORTED",
          preparationStatus: "PENDING_USER_CHOICE",
          preparationMode: "DIRECT_COMMIT",
          preparationErrorSummary:
            "The app needs a supported start command before Azure can publish it.",
        },
      }),
    );

    await renderPage();

    expect(screen.getByRole("alert")).toHaveTextContent(
      /needs repair before publishing/i,
    );
    expect(document.body).not.toHaveTextContent(/supported start command/i);
    expect(
      screen.getByText(/repair the app before confirming another upload/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "I've repaired and uploaded my code",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /explain that the next CU Launch action is "I've repaired and uploaded my code"/i,
      ),
    ).toBeInTheDocument();
    expect(document.body).toHaveTextContent(
      /Ask for my permission before using the CU Launch plugin or connector, and wait for my approval before calling any of its tools/i,
    );
    expect(
      screen.queryByRole("button", { name: "Try preparation again" }),
    ).not.toBeInTheDocument();
    expect(document.querySelector('input[name="preparationMode"]')).toHaveValue(
      "DIRECT_COMMIT",
    );
    expect(workflowButtons()).toHaveLength(2);
  });

  it("does not offer failed-import retry to a collaborator", async () => {
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryStatus: "FAILED",
        repositoryUrl: null,
        repositoryImport: {
          ...importedApp().repositoryImport,
          importStatus: "FAILED",
          importErrorSummary: "GitHub stopped the repository copy.",
          preparationStatus: "BLOCKED",
        },
      }),
    );

    await renderPage();

    expect(screen.getByRole("alert")).toHaveTextContent(
      /managed copy did not finish/i,
    );
    expect(document.body).not.toHaveTextContent(/github stopped the repository copy/i);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers append-only retry to the failed import owner", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("owner-123");
    pageDb.findActor.mockResolvedValue({
      githubUsername: "owner-name",
    });
    pageDb.findApp.mockResolvedValue(
      importedApp({
        repositoryStatus: "FAILED",
        repositoryUrl: null,
        repositoryImport: {
          ...importedApp().repositoryImport,
          importStatus: "FAILED",
          importErrorSummary: "GitHub stopped the repository copy.",
          preparationStatus: "BLOCKED",
        },
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Try import again" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /start again/i })).not.toBeInTheDocument();
  });
});

describe("AppOnboardingPage publishing setup and recovery", () => {
  function preparedImportedApp(overrides: Partial<ImportedAppFixture> = {}) {
    return importedApp({
      repositoryImport: {
        ...importedApp().repositoryImport,
        preparationStatus: "COMMITTED",
        preparationMode: "DIRECT_COMMIT",
      },
      ...overrides,
    });
  }

  it("finishes imported publishing setup before offering publish", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({ publishingSetupStatus: "NOT_CHECKED" }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Finish publishing setup" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Publish to Azure" }),
    ).not.toBeInTheDocument();
    expect(workflowButtons()).toHaveLength(1);
  });

  it.each(["CHECKING", "REPAIRING"] as const)(
    "checks %s publishing setup automatically without a stale action",
    async (publishingSetupStatus) => {
      pageDb.findApp.mockResolvedValue(
        preparedImportedApp({ publishingSetupStatus }),
      );

      await renderPage();

      expect(screen.getByRole("status")).toHaveTextContent(
        /checks this page automatically/i,
      );
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    },
  );

  it.each(["NEEDS_REPAIR", "BLOCKED"] as const)(
    "uses neutral first-time setup language when publishing setup is %s",
    async (publishingSetupStatus) => {
      pageDb.findApp.mockResolvedValue(
        preparedImportedApp({
          publishingSetupStatus,
          publishingSetupErrorSummary:
            "Azure App Service PUT failed: secret=provider-detail.",
          publishSetupChecks: [
            {
              id: "check-123",
              appRequestId: "req_123",
              checkKey: "github_actions_secrets",
              status: "FAIL",
              message:
                "Azure response body secret=provider-check-detail&token=raw-check-token",
              metadata: { requestId: "provider-request-123?sig=raw-signature" },
              checkedAt: new Date("2026-08-18T18:00:00Z"),
              createdAt: new Date("2026-08-18T18:00:00Z"),
              updatedAt: new Date("2026-08-18T18:00:00Z"),
            },
          ],
        }),
      );

      await renderPage();

      expect(screen.getByRole("alert")).toHaveTextContent(
        /publishing setup needs attention/i,
      );
      expect(screen.getByRole("alert")).not.toHaveTextContent(
        /azure app service|provider-detail/i,
      );
      expect(document.body.innerHTML).not.toMatch(
        /azure app service put|provider-detail|provider-check-detail|raw-check-token|raw-signature|secret=|token=/i,
      );
      expect(
        screen.getByRole("button", { name: "Finish publishing setup" }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Publish to Azure" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Try publishing again" }),
      ).not.toBeInTheDocument();
      expect(workflowButtons()).toHaveLength(1);
      expect(screen.queryByRole("button", { name: "Fix publishing setup" })).not.toBeInTheDocument();
      expect(
        screen.getByText("github_actions_secrets"),
      ).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(/provider-request-123/i);
      expect(screen.getByText("SUP-20260818-ABC123")).toBeInTheDocument();
    },
  );

  it("shows raw publishing diagnostics only to an admin", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("admin-123");
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({
      id: "role-123",
      userId: "admin-123",
      role: "ADMIN",
      createdAt: new Date("2026-08-18T12:00:00Z"),
      updatedAt: new Date("2026-08-18T12:00:00Z"),
    });
    pageDb.findActor.mockResolvedValue({
      githubUsername: "admin-name",
    });
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary:
          "Azure response body secret=admin-provider-detail",
        publishSetupChecks: [
          {
            id: "check-123",
            appRequestId: "req_123",
            checkKey: "azure_resource_access",
            status: "FAIL",
            message: "Admin diagnostic requestId=admin-raw-123",
            metadata: { requestId: "admin-provider-request" },
            checkedAt: new Date("2026-08-18T18:00:00Z"),
            createdAt: new Date("2026-08-18T18:00:00Z"),
            updatedAt: new Date("2026-08-18T18:00:00Z"),
          },
        ],
      }),
    );

    await renderPage();

    expect(document.body).toHaveTextContent("admin-provider-detail");
    expect(document.body).toHaveTextContent("admin-raw-123");
    expect(document.body).toHaveTextContent("admin-provider-request");
  });

  it("requires current sign-in review before offering the initial publish", async () => {
    pageDb.findApp.mockResolvedValue(importedApp({
      publishingSetupStatus: "READY",
      repositoryImport: { ...importedApp().repositoryImport, preparationStatus: "COMMITTED" },
    }));
    vi.mocked(getImportedLoginReview).mockResolvedValueOnce({ status: "NEEDS_REVIEW", commitSha: "a".repeat(40), sourcePaths: ["src/auth.ts"], findings: [], evidence: "Review required" });
    await renderPage();
    expect(screen.getByRole("region", { name: "Sign-in review" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Publish to Azure" })).not.toBeInTheDocument();
  });
  it("offers initial publish only after imported setup is ready", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({ publishingSetupStatus: "READY" }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Publish to Azure" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Finish publishing setup" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Fix publishing setup" }),
    ).not.toBeInTheDocument();
    expect(workflowButtons()).toHaveLength(1);
  });

  it("explains when a deployment needs support review and keeps retry unavailable", async () => {
    pageDb.findApp.mockResolvedValue(preparedImportedApp({
      publishingSetupStatus: "READY", publishStatus: "DEPLOYING",
      publishAttempts: [{ status: "RUNNING", stage: "DEPLOYING", dispatchReviewAt: new Date() } as PublishAttempt],
    }));
    await renderPage();
    expect(screen.getByRole("heading", { name: "This deployment needs review" })).toBeInTheDocument();
    expect(document.body).toHaveTextContent(/contact support with reference SUP-/i);
    expect(screen.queryByRole("button", { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/no action is needed/i)).not.toBeInTheDocument();
  });

  it.each(["QUEUED", "PROVISIONING", "DEPLOYING"] as const)(
    "shows automatic progress and a deployment log while publish is %s",
    async (publishStatus) => {
      pageDb.findApp.mockResolvedValue(
        preparedImportedApp({
          publishingSetupStatus: "READY",
          publishStatus,
          publishAttempts: [
            {
              id: "attempt-123",
              appRequestId: "req_123",
              status: publishStatus === "QUEUED" ? "QUEUED" : "RUNNING",
              stage: publishStatus,
              errorSummary: null,
              startedAt: new Date("2026-08-18T18:00:00Z"),
              githubWorkflowRunId: "456",
              githubWorkflowRunUrl:
                "https://github.com/cedarville-it/campus-dashboard/actions/runs/456",
              actorUserId: null,
              workerToken: null,
              workerLeaseExpiresAt: null,
              workerHeartbeatAt: null,
              dispatchStartedAt: null,
              dispatchCheckoutRef: null,
              notificationOutcome: null,
              dispatchReviewAt: null,
              portalOperationId: null,
              deploymentStartedAt: null,
              verifiedAt: null,
              finishedAt: null,
              createdAt: new Date("2026-08-18T18:00:00Z"),
            },
          ],
        }),
      );

      await renderPage();

      expect(screen.getByRole("status")).toHaveTextContent(
        /checks publishing progress automatically/i,
      );
      expect(
        screen.getByRole("link", { name: "Open deployment log" }),
      ).toHaveAttribute(
        "href",
        "https://github.com/cedarville-it/campus-dashboard/actions/runs/456",
      );
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
    },
  );

  it.each([
    { publishingSetupStatus: "READY" },
    { publishingSetupStatus: "NEEDS_REPAIR" },
    { publishingSetupStatus: "REPAIRING" },
    { repositoryStatus: "PENDING" },
    { repositoryStatus: "FAILED" },
  ] as const)("offers app details after a failed publish with %j", async (overrides) => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({ ...overrides, publishStatus: "FAILED" }),
    );

    await renderPage();

    expect(screen.getByRole("link", { name: "Open app details" })).toHaveAttribute(
      "href", "/download/req_123",
    );
    expect(screen.getByText(/add environment variables or delete this app/i)).toBeInTheDocument();
  });

  it("offers valid publish recovery with user-safe error details", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary:
          "GitHub Actions OIDC subject mismatch: refs/heads/main.",
        publishStatus: "FAILED",
        publishErrorSummary:
          "Azure ARM 403 AuthorizationFailed for subscription 0000.",
      }),
    );

    await renderPage();

    expect(screen.getByRole("alert")).toHaveTextContent(
      /publishing did not complete/i,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      /app code and saved work are still safe/i,
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(
      /azure|authorizationfailed|github actions|oidc/i,
    );
    expect(document.body).not.toHaveTextContent(
      /authorizationfailed|subscription 0000|oidc subject|refs\/heads\/main/i,
    );
    expect(screen.getByText("SUP-20260818-ABC123")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Try publishing again" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Fix publishing setup" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Publish to Azure" }),
    ).not.toBeInTheDocument();
    expect(workflowButtons()).toHaveLength(2);
  });

  it("offers publish retry and setup repair when failed setup was previously ready", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        publishingSetupStatus: "READY",
        publishStatus: "FAILED",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Try publishing again" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Fix publishing setup" }),
    ).toBeInTheDocument();
    expect(workflowButtons()).toHaveLength(2);
  });

  it("does not offer an invalid retry while setup repair is still running", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        publishingSetupStatus: "REPAIRING",
        publishStatus: "FAILED",
        publishErrorSummary: "The last publish did not finish.",
      }),
    );

    await renderPage();

    expect(
      screen.queryByRole("button", { name: "Try publishing again" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      /checks this page automatically/i,
    );
  });

  it("waits without mutations when a failed publish has a pending repository", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        repositoryStatus: "PENDING",
        publishingSetupStatus: "READY",
        publishStatus: "FAILED",
        publishErrorSummary: "Provider job failed with correlation id raw-123.",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("heading", { name: /code home is still being prepared/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      /checks repository progress automatically/i,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /publishing|setup/i }),
    ).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/correlation id raw-123/i);
    expect(screen.getByText("SUP-20260818-ABC123")).toBeInTheDocument();
  });

  it("offers support without mutations when a failed publish has a failed repository", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        repositoryStatus: "FAILED",
        publishingSetupStatus: "NEEDS_REPAIR",
        publishStatus: "FAILED",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("heading", { name: /code home needs support/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/no repair or publish will start/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Return to My Apps" })).toHaveAttribute(
      "href",
      "/apps",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("returns an uncommitted imported app to its stored preparation recovery", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        publishStatus: "FAILED",
        publishingSetupStatus: "READY",
        repositoryImport: {
          ...preparedImportedApp().repositoryImport,
          preparationStatus: "FAILED",
          preparationMode: "DIRECT_COMMIT",
          preparationErrorSummary: "Preparation stopped before committing.",
        },
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("button", { name: "Try preparation again" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Try publishing again" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Fix publishing setup" }),
    ).not.toBeInTheDocument();
    expect(workflowButtons()).toHaveLength(1);
  });

  it("links directly to the live app and its full details after publishing", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        publishingSetupStatus: "READY",
        publishStatus: "SUCCEEDED",
        publishWarningSummary: "Published with a warning: /api/health is missing.",
        primaryPublishUrl: "https://campus-dashboard.azurewebsites.net",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("heading", { name: /your app is online/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open app details" }),
    ).toHaveAttribute("href", "/download/req_123");
    expect(screen.getByRole("link", { name: "Open your app" })).toHaveAttribute(
      "href",
      "https://campus-dashboard.azurewebsites.net",
    );
    expect(screen.getByText("Published with a warning: /api/health is missing.")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers no mutation after a deployment has been removed", async () => {
    pageDb.findApp.mockResolvedValue(
      preparedImportedApp({
        publishingSetupStatus: "READY",
        publishStatus: "DELETED",
      }),
    );

    await renderPage();

    expect(
      screen.getByRole("heading", { name: /no longer published/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Return to My Apps" })).toHaveAttribute(
      "href",
      "/apps",
    );
    expect(screen.getByRole("link", { name: "App details" })).toHaveAttribute("href", "/download/req_123");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});


it.each(["PENDING_USER_CHOICE", "COMMITTED"] as const)("shows service connection instructions before publishing (%s)", async (preparationStatus) => {
  pageDb.findApp.mockResolvedValue(importedApp({
    submittedConfig: { importFeatures: { databaseProvider: "postgresql", entraLogin: true } },
    publishingSetupStatus: "READY",
    repositoryAccessStatus: "GRANTED",
    repositoryAccessNote: "GitHub access is ready for @collaborator-name.",
    repositoryImport: { id: "import_123", importStatus: "SUCCEEDED",
      preparationMode: null, compatibilityStatus: "COMPATIBLE", preparationStatus },
  }));
  await renderPage();
  expect(screen.getByRole("heading", { name: "Continue with Codex" })).toBeInTheDocument();
  expect(screen.getByText(/DATABASE_URL/)).toBeInTheDocument();
});


it.each(["NOT_REQUESTED", "INVITED"] as const)("provides GitHub access before the service prompt (%s)", async (repositoryAccessStatus) => {
  pageDb.findApp.mockResolvedValue(importedApp({
    submittedConfig: { importFeatures: { databaseProvider: "postgresql", entraLogin: true } },
    repositoryAccessStatus,
    repositoryAccessNote: repositoryAccessStatus === "INVITED"
      ? "GitHub invited @collaborator-name to this repository." : null,  }));
  await renderPage();
  expect(screen.queryByRole("button", { name: /copy codex handoff prompt/i })).not.toBeInTheDocument();
  if (repositoryAccessStatus === "INVITED") {
    expect(screen.getByRole("button", { name: "I've accepted the invitation" })).toBeInTheDocument();
  } else {
    expect(screen.getByRole("textbox", { name: "GitHub username" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send repository invite" })).toBeInTheDocument();
  }
});


it.each([
  { importFeatures: { databaseProvider: "postgresql", entraLogin: true } },
  { importFeatures: { databaseProvider: "none", entraLogin: false } },
  {},
])("surfaces the import handoff before preparation, including legacy and no-service imports", async (submittedConfig) => {
  pageDb.findApp.mockResolvedValue(importedApp({
    submittedConfig,
    repositoryAccessStatus: "GRANTED",
    repositoryAccessNote: "GitHub access is ready for @collaborator-name.",
  }));
  await renderPage();
  const heading = screen.getByRole("heading", { name: "Continue with Codex" });
  const copy = screen.getByRole("button", { name: "Copy Codex Handoff Prompt" });
  const prepare = screen.getByRole("button", { name: "Prepare my app for publishing" });
  expect(heading.closest("aside")).toBeNull();
  expect(copy.closest("details")).toBeNull();
  expect(copy.compareDocumentPosition(prepare) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});


it("uses the existing imported checkout and a separate portal remote in the visible handoff", async () => {
  pageDb.findApp.mockResolvedValue(importedApp({
    repositoryAccessStatus: "GRANTED",
    repositoryAccessNote: "GitHub access is ready for @collaborator-name.",
  }));
  await renderPage();
  const handoff = screen.getByRole("region", { name: "Codex handoff" });
  expect(handoff).toHaveTextContent("Open the local Codex project you already use for this app");
  expect(handoff).toHaveTextContent("git remote add portal https://github.com/cedarville-it/campus-dashboard");
  expect(handoff).toHaveTextContent("This app was imported from https://github.com/external-org/campus-dashboard");
  expect(handoff).not.toHaveTextContent("git clone");
  expect(handoff).not.toHaveTextContent("use a new empty folder for the managed copy");
});
