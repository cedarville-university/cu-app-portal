import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAdminUserIdOrNull } from "@/features/admin/guard";
import { prisma } from "@/lib/db";
import AdminAppsPage from "./page";

vi.mock("@/features/admin/guard", () => ({
  getAdminUserIdOrNull: vi.fn(),
  AdminNotAuthorized: () => <div>Not Authorized</div>,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    appRequest: {
      count: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

function mockApps(alias: string | null = "campus-dashboard") {
  vi.mocked(prisma.appRequest.count).mockResolvedValue(1);
  vi.mocked(prisma.appRequest.findMany).mockResolvedValue([
    {
      id: "app-1",
      appName: "Campus Dashboard",
      launchAlias: alias ? { alias } : null,
      generationStatus: "SUCCEEDED",
      repositoryStatus: "READY",
      publishStatus: "SUCCEEDED",
      createdAt: new Date("2026-02-01T12:00:00"),
      user: {
        id: "user-1",
        displayName: "Ada Admin",
        email: "ada@cedarville.edu",
      },
    },
  ] as unknown as Awaited<ReturnType<typeof prisma.appRequest.findMany>>);
}

describe("AdminAppsPage", () => {
  beforeEach(() => {
    vi.stubEnv("LAUNCH_SHARE_BASE_URL", "https://www.cedarville.edu/launch");
    vi.mocked(getAdminUserIdOrNull).mockResolvedValue("admin-1");
    vi.mocked(prisma.appRequest.count).mockReset();
    vi.mocked(prisma.appRequest.findMany).mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("renders the not authorized state for non-admins", async () => {
    vi.mocked(getAdminUserIdOrNull).mockResolvedValue(null);

    render(await AdminAppsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText("Not Authorized")).toBeInTheDocument();
  });

  it.each(["campus-dashboard", null])("renders apps with owner, status badges, and alias %s", async (alias) => {
    mockApps(alias);

    render(await AdminAppsPage({ searchParams: Promise.resolve({}) }));

    expect(
      screen.getByRole("link", { name: "Campus Dashboard" }),
    ).toHaveAttribute("href", "/admin/apps/app-1");
    expect(screen.getByText(/Ada Admin/)).toBeInTheDocument();
    expect(screen.getByText("Generation: succeeded")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Check Dependabot settings" })).toHaveAttribute("href", "/admin/apps/app-1");
    expect(screen.getByRole("columnheader", { name: "Alias" })).toBeInTheDocument();
    if (alias) {
      expect(screen.getByRole("link", { name: alias })).toHaveAttribute(
        "href", `https://www.cedarville.edu/launch/${alias}`,
      );
    } else {
      expect(screen.getByText("Not set")).toBeInTheDocument();
    }
    expect(prisma.appRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ launchAlias: { select: { alias: true } } }),
      }),
    );
  });

  it("filters by app name and owner", async () => {
    mockApps();

    render(
      await AdminAppsPage({ searchParams: Promise.resolve({ q: "dash" }) }),
    );

    expect(vi.mocked(prisma.appRequest.count)).toHaveBeenCalledWith({
      where: {
        OR: [
          { appName: { contains: "dash", mode: "insensitive" } },
          { user: { displayName: { contains: "dash", mode: "insensitive" } } },
          { user: { email: { contains: "dash", mode: "insensitive" } } },
        ],
      },
    });
  });

  it.each([
    { sort: "owner", label: "Owner", direction: "asc", orderBy: { user: { displayName: "asc" } } },
    { sort: "alias", label: "Alias", direction: "asc", orderBy: { launchAlias: { alias: "asc" } } },
    { sort: "alias", label: "Alias", direction: "desc", orderBy: { launchAlias: { alias: "desc" } } },
  ])("sorts by $sort $direction and preserves search and paging", async ({ sort, label, direction, orderBy }) => {
    mockApps();
    vi.mocked(prisma.appRequest.count).mockResolvedValue(75);

    render(
      await AdminAppsPage({
        searchParams: Promise.resolve({ q: "dash", sort, direction, page: "2" }),
      }),
    );

    expect(prisma.appRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy, skip: 25, take: 25 }),
    );
    expect(screen.getByRole("link", { name: `${label} ${direction === "asc" ? "↑" : "↓"}` })).toHaveAttribute(
      "href",
      `/admin/apps?q=dash&sort=${sort}&direction=${direction === "asc" ? "desc" : "asc"}`,
    );
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href", `/admin/apps?q=dash&sort=${sort}&direction=${direction}&page=3`,
    );
    expect(screen.getByRole("link", { name: "Previous" })).toHaveAttribute(
      "href", `/admin/apps?q=dash&sort=${sort}&direction=${direction}&page=1`,
    );
  });

  it("shows an empty state when no apps match", async () => {
    vi.mocked(prisma.appRequest.count).mockResolvedValue(0);
    vi.mocked(prisma.appRequest.findMany).mockResolvedValue([]);

    render(
      await AdminAppsPage({ searchParams: Promise.resolve({ q: "zz" }) }),
    );

    expect(screen.getByText("No apps match your search.")).toBeInTheDocument();
  });
});
