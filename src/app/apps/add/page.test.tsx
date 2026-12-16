import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AddExistingAppPage from "./page";

const mockUseFormStatus = vi.hoisted(() => vi.fn());
const mockRedirect = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
);

vi.mock("react-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom")>();

  return {
    ...actual,
    useFormStatus: mockUseFormStatus,
  };
});

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}));

vi.mock("@/features/app-requests/current-user", () => ({
  getCurrentUserIdOrNull: vi.fn(),
}));

vi.mock("@/features/repository-imports/actions", () => ({
  addExistingAppFormAction: vi.fn(),
}));

import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";

const emptyPageProps = {
  searchParams: Promise.resolve({}),
};

beforeEach(() => {
  mockUseFormStatus.mockReturnValue({ pending: false });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AddExistingAppPage", () => {
  it("redirects unauthenticated users home", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue(null);

    await expect(AddExistingAppPage(emptyPageProps)).rejects.toThrow("redirect:/");
    expect(mockRedirect).toHaveBeenCalledWith("/");
  });

  it("renders breadcrumb navigation and only the GitHub repository form by default", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");

    const page = await AddExistingAppPage(emptyPageProps);
    render(page);

    const breadcrumb = screen.getByRole("navigation", {
      name: /breadcrumb/i,
    });
    expect(within(breadcrumb).getByRole("link", { name: /home/i })).toHaveAttribute(
      "href",
      "/",
    );
    expect(
      within(breadcrumb).getByRole("link", { name: /my apps/i }),
    ).toHaveAttribute("href", "/apps");
    expect(
      within(breadcrumb).getByText("Add Existing App"),
    ).toHaveAttribute("aria-current", "page");

    expect(
      screen.getByRole("heading", { name: /add existing app/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/help you put it online when you.re ready/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Cedarville org/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/github repository url/i)).toHaveAttribute(
      "type",
      "url",
    );
    expect(screen.getByLabelText(/github repository url/i)).toHaveAttribute(
      "required",
    );
    expect(screen.getByLabelText(/github repository url/i)).toHaveAttribute(
      "placeholder",
      "https://github.com/owner/repo",
    );
    expect(screen.getByLabelText(/^app name$/i)).toHaveAttribute("type", "text");
    expect(screen.getByLabelText(/^app name$/i)).toHaveAttribute("required");
    expect(screen.getByLabelText(/^description$/i)).toHaveAttribute("rows", "4");
    expect(
      screen.getByRole("button", { name: /start import/i }),
    ).toHaveAttribute("type", "submit");
    expect(
      screen.queryByRole("heading", { name: /only on my computer/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: /app setup progress/i }))
      .toHaveTextContent("StartDevelopPreparePublish");
  });

  it("shows compatibility guidance instead of explaining GitHub", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");

    render(await AddExistingAppPage(emptyPageProps));

    expect(screen.queryByText("What is GitHub?")).not.toBeInTheDocument();
    expect(screen.getByText(/what kinds of apps can i add/i)).toBeInTheDocument();
  });

  it("keeps compatibility jargon inside optional help", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");

    render(await AddExistingAppPage(emptyPageProps));

    const technicalHelp = screen.getByText(/what kinds of apps can i add/i).closest("details");

    expect(technicalHelp).not.toBeNull();
    expect(technicalHelp).not.toHaveAttribute("open");
    expect(
      screen.getByText(/starting an import copies its code and Git history/i),
    ).toBeInTheDocument();
  });

  it("renders a local app path that creates an online home first", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");

    const page = await AddExistingAppPage({
      searchParams: Promise.resolve({ source: "local" }),
    });
    render(page);

    expect(
      screen.getByRole("heading", { name: /only on my computer/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/CU Launch will create a managed GitHub repository/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Add a database")).toHaveValue("none");
    expect(screen.getByLabelText("Require Cedarville login")).toHaveValue("true");
    expect(
      screen.getByRole("button", { name: /create online home/i }),
    ).toHaveAttribute("type", "submit");
    expect(screen.queryByText("What is GitHub?")).not.toBeInTheDocument();
    expect(screen.getByText(/what kinds of apps can i add/i)).toBeInTheDocument();

    const form = new FormData(screen.getByLabelText("Local App Name").closest("form")!);
    expect(form.get("source")).toBe("local");
    expect(form.get("idempotencyKey")).toMatch(/^[a-f0-9-]{36}$/);
  });

  it("renders only the GitHub form when selected", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");

    render(
      await AddExistingAppPage({
        searchParams: Promise.resolve({ source: "github" }),
      }),
    );

    expect(screen.getByRole("heading", { name: /already on github/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /only on my computer/i }),
    ).not.toBeInTheDocument();
  });

  it("prefills a failed import restart from the original request values", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");

    render(
      await AddExistingAppPage({
        searchParams: Promise.resolve({
          source: "github",
          repositoryUrl:
            "https://github.com/external-org/campus-dashboard",
          appName: "Campus Dashboard",
        }),
      }),
    );

    expect(screen.getByLabelText(/github repository url/i)).toHaveValue(
      "https://github.com/external-org/campus-dashboard",
    );
    expect(screen.getByLabelText(/^app name$/i)).toHaveValue(
      "Campus Dashboard",
    );
  });

  it("renders only the computer-only form when selected", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");

    render(
      await AddExistingAppPage({
        searchParams: Promise.resolve({ source: "local" }),
      }),
    );

    expect(
      screen.getByRole("heading", { name: /only on my computer/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /already on github/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/github repository url/i)).not.toBeInTheDocument();
  });

  it("disables repository analysis and shows live status while pending", async () => {
    mockUseFormStatus.mockReturnValue({ pending: true });
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");

    render(await AddExistingAppPage(emptyPageProps));

    expect(
      screen.getByRole("button", { name: /starting import/i }),
    ).toBeDisabled();
    expect(
      screen
        .getAllByRole("status")
        .some((status) =>
          /starting your import/i.test(
            status.textContent ?? "",
          ),
        ),
    ).toBe(true);
  });
});


it("offers database and login selections for local imports", async () => {
  vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("user-123");
  render(await AddExistingAppPage({ searchParams: Promise.resolve({ source: "local" }) }));
  expect(screen.getByLabelText("Add a database")).toHaveValue("none");
  expect(screen.getByLabelText("Require Cedarville login")).toHaveValue("true");
});
