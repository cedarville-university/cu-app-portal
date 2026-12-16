import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PublicAppsPage from "./page";

vi.mock("@/features/app-requests/current-user", () => ({
  getCurrentUserIdOrNull: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    appRequest: { findMany: vi.fn() },
  },
}));

import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { prisma } from "@/lib/db";

const findPublicApps = vi.mocked(prisma.appRequest.findMany<{
  select: {
    id: true;
    appName: true;
    submittedConfig: true;
    publishStatus: true;
    publishUrl: true;
    primaryPublishUrl: true;
    user: { select: { displayName: true; email: true } };
  };
}>);

beforeEach(() => {
  vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PublicAppsPage", () => {
  it("lists public apps with name, description, app button, and owner email", async () => {
    findPublicApps.mockResolvedValue([
      {
        id: "req-1",
        appName: "Campus Dashboard",
        submittedConfig: { description: "Live campus stats." },
        publishStatus: "SUCCEEDED",
        publishUrl: "https://dashboard.example.edu",
        primaryPublishUrl: null,
        user: { displayName: "Jordan Lee", email: "jlee@example.edu" },
      },
    ]);

    render(await PublicAppsPage());

    expect(prisma.appRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isPubliclyListed: true, publishStatus: { not: "DELETED" } },
      }),
    );

    const appCard = screen
      .getByRole("heading", { name: /campus dashboard/i })
      .closest("li") as HTMLElement;
    expect(appCard).not.toBeNull();
    expect(
      within(appCard).getByText("Live campus stats."),
    ).toBeInTheDocument();
    expect(
      within(appCard).getByRole("link", {
        name: "Go to app",
      }),
    ).toHaveAttribute("href", "https://dashboard.example.edu");
    expect(within(appCard).getByText("By:")).toBeInTheDocument();
    expect(
      within(appCard).getByRole("link", { name: "Jordan Lee" }),
    ).toHaveAttribute("href", "mailto:jlee@example.edu");
  });

  it("renders apps without a description or link gracefully", async () => {
    findPublicApps.mockResolvedValue([
      {
        id: "req-2",
        appName: "Intramural Scores",
        submittedConfig: null,
        publishStatus: "SUCCEEDED",
        publishUrl: null,
        primaryPublishUrl: null,
        user: { displayName: "Taylor Reed", email: "treed@example.edu" },
      },
    ]);

    render(await PublicAppsPage());

    const appCard = screen
      .getByRole("heading", { name: /intramural scores/i })
      .closest("li") as HTMLElement;
    expect(
      within(appCard).queryByRole("link", { name: "Go to app" }),
    ).not.toBeInTheDocument();
    expect(within(appCard).getByText(/not published yet/i)).toBeInTheDocument();
  });

  it("shows an empty state when no apps are listed publicly", async () => {
    findPublicApps.mockResolvedValue(
      [],
    );

    render(await PublicAppsPage());

    expect(screen.getByText(/no public apps yet/i)).toBeInTheDocument();
  });
});
