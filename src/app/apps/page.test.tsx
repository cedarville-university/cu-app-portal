import type { AppRequest, Prisma } from "@prisma/client";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MyAppsPage from "./page";

type ListedAppFixture = Pick<AppRequest,
  "id" | "appName" | "updatedAt" | "publishStatus" | "publishingSetupStatus" |
  "publishUrl" | "primaryPublishUrl" | "repositoryUrl"
> & Partial<AppRequest> & {
  launchAlias?: { alias: string } | null;
  repositoryImport?: Partial<Prisma.RepositoryImportGetPayload<object>> | null;
  publishAttempts?: Array<{ githubWorkflowRunUrl: string }>;
  publishSetupChecks?: Array<{ checkKey: string; status: string; message: string }>;
};

// These page tests provide the fields rendered by My Apps, including its alias relation.
const findApps = vi.hoisted(() => vi.fn<() => Promise<ListedAppFixture[]>>());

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
  enablePushToDeployAction: vi.fn(),
  publishToAzureAction: vi.fn(),
  retryPublishAction: vi.fn(),
}));

vi.mock("@/features/publishing/setup/actions", () => ({
  repairPublishingSetupAction: vi.fn(),
}));

vi.mock("@/features/app-deletion/actions", () => ({
  deleteAppAction: vi.fn(),
}));

vi.mock("@/features/auth/logout", () => ({
  logoutAction: vi.fn(),
}));

vi.mock("@/features/repositories/actions", () => ({
  retryRepositoryBootstrapAction: vi.fn(),
  saveGitHubUsernameAndGrantAccessAction: vi.fn(),
}));

vi.mock("@/features/repository-imports/actions", () => ({
  prepareExistingAppAction: vi.fn(),
  verifyExistingAppPreparationAction: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
    userRole: {
      findFirst: vi.fn(),
    },
    appRequest: {
      findMany: findApps,
    },
    auditLog: {
      findFirst: vi.fn(),
    },
  },
}));

import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { prisma } from "@/lib/db";

beforeEach(() => {
  mockUseFormStatus.mockReturnValue({ pending: false });
  vi.mocked(prisma.userRole.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.auditLog.findFirst).mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("My Apps short URLs", () => {
  const app = {
    template: { slug: "web-app" }, azureWebAppName: "rooms",
    id: "short-app", appName: "Room Reservations", createdAt: new Date(), updatedAt: new Date(),
    publishStatus: "SUCCEEDED" as const, publishingSetupStatus: "READY" as const, publishUrl: "https://rooms.azurewebsites.net",
    primaryPublishUrl: null, repositoryUrl: null, launchAlias: { alias: "room-reservations" },
  };

  it("does not advertise provisional or removed deployments", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue([{ ...app, publishStatus: "DELETED", lastPublishedAt: new Date() },
      { ...app, id: "new-app", publishStatus: "NOT_STARTED" }]);
    render(await MyAppsPage());
    expect(screen.getByText("Deployment removed")).toBeVisible();
    expect(screen.queryByLabelText("Published app URL")).toBeNull();
    expect(screen.queryByRole("button", { name: /copy short/i })).toBeNull();
    expect(screen.getAllByText("Continue Setup")).toHaveLength(1);
  });

  it.each(["https://launch.cedarville.edu/launch", "https://www.cedarville.edu/launch"])("shows and copies the saved alias using %s", async prefix => {
    vi.stubEnv("LAUNCH_SHARE_BASE_URL", prefix);
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue([
      app,
      { ...app, id: "second-app", appName: "Campus Calendar", launchAlias: { alias: "campus-calendar" } },
      { ...app, id: "no-alias", appName: "Unshared App", launchAlias: null },
    ]);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(await MyAppsPage());

    expect(screen.getByRole("link", { name: "Short URL for Room Reservations" })).toHaveAttribute("href", `${prefix}/room-reservations`);
    const calendar = within(screen.getByRole("heading", { name: "Campus Calendar" }).closest("li")!);
    expect(calendar.getByRole("link", { name: "Published app URL" })).toHaveAttribute("href", "https://rooms.azurewebsites.net");
    fireEvent.click(calendar.getByRole("button", { name: "Copy short URL for Campus Calendar" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${prefix}/campus-calendar`));
    expect(calendar.getByRole("status")).toHaveTextContent(/copied/i);
    const unshared = within(screen.getByRole("heading", { name: "Unshared App" }).closest("li")!);
    expect(unshared.queryByRole("button", { name: /copy/i })).not.toBeInTheDocument();
    expect(unshared.queryByText("Short URL:")).not.toBeInTheDocument();
    expect(prisma.appRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ launchAlias: { select: { alias: true } } }) }));
  });

  it("selects the absolute short URL for manual copying if clipboard access is unavailable", async () => {
    vi.stubEnv("LAUNCH_SHARE_BASE_URL", "");
    vi.stubEnv("PORTAL_APP_URL", "");
    vi.stubEnv("AUTH_URL", "");
    vi.stubEnv("NEXTAUTH_URL", "");
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue([{ ...app, lastPublishedAt: new Date(), publishStatus: "FAILED" }]);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    render(await MyAppsPage());
    fireEvent.click(screen.getByRole("button", { name: "Copy short URL for Room Reservations" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/selected/i));
    expect(screen.getByRole("link", { name: "Short URL for Room Reservations" })).toHaveFocus();
    expect(window.getSelection()?.toString()).toBe("http://localhost:3000/launch/room-reservations");
  });
});

describe("MyAppsPage", () => {
  it("shows a queued external import as in setup without provider details", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue([
      {
        id: "req_pending_import",
        appName: "Queued Existing App",
        createdAt: new Date("2025-05-01T12:00:00.000Z"),
        updatedAt: new Date("2025-05-12T12:00:00.000Z"),
        generationStatus: "SUCCEEDED",
        sourceOfTruth: "IMPORTED_REPOSITORY",
        repositoryStatus: "PENDING",
        repositoryAccessStatus: "NOT_REQUESTED",
        repositoryAccessNote: null,
        publishStatus: "NOT_STARTED",
        publishingSetupStatus: "NOT_CHECKED",
        repositoryUrl: null,
        publishUrl: null,
        primaryPublishUrl: null,
        repositoryImport: {
          importStatus: "PENDING",
          importErrorSummary: "provider token=must-not-render",
          compatibilityStatus: "NOT_SCANNED",
          preparationStatus: "NOT_STARTED",
          preparationErrorSummary: null,
        },
      },
    ]);

    render(await MyAppsPage());

    const row = screen
      .getByRole("heading", { name: "Queued Existing App" })
      .closest("li")!;
    expect(within(row).getByText("In setup")).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: /continue setup/i })).toHaveAttribute(
      "href",
      "/onboarding/req_pending_import",
    );
    expect(row).not.toHaveTextContent(/provider token|must-not-render/i);
  });

  it("offers the shared launch flow for an empty app list", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue(
      [],
    );
    render(await MyAppsPage());

    expect(screen.getByRole("heading", { name: "My Apps" })).toBeInTheDocument();
    expect(screen.getByText("No apps yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Launch Your App" })).toHaveAttribute(
      "href",
      "/onboarding",
    );
  });

  it("renders a compact app row with setup status and management links", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue([
      {
        id: "req_123",
        appName: "Campus Dashboard",
        createdAt: new Date("2025-05-01T12:00:00.000Z"),
        updatedAt: new Date("2025-05-12T12:00:00.000Z"),
        generationStatus: "SUCCEEDED",
        sourceOfTruth: "IMPORTED_REPOSITORY",
        repositoryStatus: "READY",
        repositoryAccessStatus: "GRANTED",
        repositoryAccessNote: "GitHub access is ready for @portalstaff.",
        publishStatus: "FAILED",
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary:
          "Publishing credentials are out of date and need to be refreshed.",
        repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        repositoryDefaultBranch: "main",
        lastPublishedAt: new Date(), publishUrl: "https://dashboard.example.edu",
        primaryPublishUrl:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
        azureWebAppName: "app-campus-dashboard-clx9abc1",
        azureDatabaseName: "db_campus_dashboard_clx9abc1",
        repositoryImport: {
          sourceRepositoryUrl: "https://github.com/example/source-dashboard",
          importStatus: "FAILED",
          importErrorSummary:
            "Repository import failed while cloning source repository.",
          compatibilityStatus: "CONFLICTED",
          preparationStatus: "BLOCKED",
          preparationErrorSummary:
            "Repository has publishing file conflicts.",
        },
        publishAttempts: [
          {
            githubWorkflowRunUrl:
              "https://github.com/cedarville-it/campus-dashboard/actions/runs/123",
          },
        ],
        publishSetupChecks: [
          {
            checkKey: "github_actions_secrets",
            status: "FAIL",
            message: "Required GitHub Actions secrets are missing.",
          },
        ],
      },
    ]);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: "portalstaff",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    render(await MyAppsPage());

    const appCard = screen
      .getByRole("heading", { name: /campus dashboard/i })
      .closest("li");
    expect(appCard).not.toBeNull();

    const card = appCard as HTMLElement;
    expect(within(card).getByText("Needs attention")).toBeInTheDocument();
    expect(within(card).getByText(/updated may 12, 2025/i)).toBeInTheDocument();
    fireEvent.click(
      within(card).getByLabelText("More options for Campus Dashboard"),
    );
    expect(
      within(card).getByRole("link", { name: "GitHub repository" }),
    ).toHaveAttribute(
      "href",
      "https://github.com/cedarville-it/campus-dashboard",
    );
    expect(
      within(card).getByRole("link", { name: "Published app URL" }),
    ).toHaveAttribute("href", "https://dashboard.example.edu");
    expect(
      within(card).getByRole("link", { name: /continue setup/i }),
    ).toHaveAttribute("href", "/onboarding/req_123");
    expect(
      within(card).getByRole("link", { name: "App details" }),
    ).toHaveAttribute("href", "/download/req_123");

    expect(
      within(card).queryByRole("button", { name: /retry publish/i }),
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByRole("button", { name: /repair publishing setup/i }),
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByRole("button", { name: /copy codex handoff prompt/i }),
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByRole("button", { name: /delete selected resources/i }),
    ).not.toBeInTheDocument();
    expect(within(card).queryByText(/deployment log/i)).not.toBeInTheDocument();
    expect(
      within(card).queryByText(/required github actions secrets are missing/i),
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByText(/repository import failed while cloning/i),
    ).not.toBeInTheDocument();
    expect(
      within(card).queryByText(/app-campus-dashboard-clx9abc1/i),
    ).not.toBeInTheDocument();
  });

  it("shows a live link and published state for successfully published apps", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue([
      {
        id: "req_actor_access",
        appName: "Actor Access App",
        createdAt: new Date("2025-05-01T12:00:00.000Z"),
        updatedAt: new Date("2025-05-08T12:00:00.000Z"),
        generationStatus: "SUCCEEDED",
        sourceOfTruth: "PORTAL_MANAGED_REPO",
        repositoryStatus: "READY",
        repositoryAccessStatus: "NOT_REQUESTED",
        repositoryAccessNote: null,
        publishStatus: "SUCCEEDED",
        publishWarningSummary: "Published with a warning: /api/health is missing.",
        publishingSetupStatus: "NOT_CHECKED",
        repositoryUrl:
          "https://github.com/cedarville-it/actor-access-app",
        publishUrl: "https://actor-access.example.edu",
        primaryPublishUrl: null,
        repositoryImport: null,
      },
    ]);

    render(await MyAppsPage());

    const appCard = screen
      .getByRole("heading", { name: "Actor Access App" })
      .closest("li");

    expect(appCard).not.toBeNull();
    expect(within(appCard as HTMLElement).getByText("Published with a warning: /api/health is missing.")).toBeInTheDocument();
    expect(within(appCard as HTMLElement).getByText("Live")).toBeInTheDocument();
    expect(
      within(appCard as HTMLElement).getByRole("link", { name: "Open app" }),
    ).toHaveAttribute("href", "https://actor-access.example.edu");
  });

  it("fetches apps scoped to the signed-in owner and collaborators", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue(
      [],
    );
    render(await MyAppsPage());

    expect(prisma.appRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { userId: "user-123" },
            {
              collaborators: {
                some: { userId: "user-123" },
              },
            },
          ],
        },
      }),
    );
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("does not widen my apps results just because the user is an admin", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("admin-123");
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({
      id: "role-123",
      userId: "admin-123",
      role: "ADMIN",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    findApps.mockResolvedValue(
      [],
    );

    render(await MyAppsPage());

    expect(prisma.appRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { userId: "admin-123" },
            {
              collaborators: {
                some: { userId: "admin-123" },
              },
            },
          ],
        },
      }),
    );
  });

  it("shows legacy published apps as live when setup has not been checked", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
    findApps.mockResolvedValue([
      {
        id: "req_legacy_published",
        appName: "Campus Dashboard",
        createdAt: new Date("2025-05-01T12:00:00.000Z"),
        updatedAt: new Date("2025-05-08T12:00:00.000Z"),
        generationStatus: "SUCCEEDED",
        sourceOfTruth: "PORTAL_MANAGED_REPO",
        repositoryStatus: "READY",
        repositoryAccessStatus: "GRANTED",
        publishStatus: "SUCCEEDED",
        publishingSetupStatus: "NOT_CHECKED",
        repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
        publishUrl: "https://app-campus-dashboard.azurewebsites.net",
        primaryPublishUrl: "https://app-campus-dashboard.azurewebsites.net",
        repositoryImport: null,
      },
    ]);

    render(await MyAppsPage());

    const appCard = screen
      .getByRole("heading", { name: /campus dashboard/i })
      .closest("li");

    expect(appCard).not.toBeNull();
    expect(
      within(appCard as HTMLElement).getByRole("link", {
        name: /open app/i,
      }),
    ).toHaveAttribute("href", "https://app-campus-dashboard.azurewebsites.net");
    expect(
      within(appCard as HTMLElement).getByRole("link", {
        name: "Campus Dashboard",
      }),
    ).toHaveAttribute("href", "/download/req_legacy_published");
    expect(within(appCard as HTMLElement).getByText("Live")).toBeInTheDocument();
  });
});
