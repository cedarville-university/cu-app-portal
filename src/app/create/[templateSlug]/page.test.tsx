vi.mock("@/features/portal-access/page-guard", () => ({ requirePortalPageAccess: vi.fn() }));
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import TemplatePage from "./page";

afterEach(cleanup);

const mockNotFound = vi.hoisted(() => vi.fn(() => {
  throw new Error("notFound");
}));

const mockGetActiveTemplateBySlug = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  notFound: mockNotFound,
}));

vi.mock("@/app/create/actions", () => ({
  createAppAction: vi.fn(),
}));

vi.mock("@/features/auth/logout", () => ({
  logoutAction: vi.fn(),
}));

vi.mock("@/features/templates/catalog", () => ({
  getActiveTemplateBySlug: mockGetActiveTemplateBySlug,
}));

const webAppTemplate = {
  id: "web-app-v1",
  slug: "web-app",
  name: "Web App Starter",
  description:
    "A Cedarville-styled web application starter with Entra setup guidance.",
  decisionSummary:
    "Choose this when you need pages, forms, server-side logic, and Cedarville-styled UI in one project.",
  bestFor: ["Staff-facing web apps", "Forms and dashboards"],
  hostingTarget: "Azure App Service",
  appServiceRuntime: {
    family: "node",
    framework: "nextjs",
    displayName: "Node.js 24 / Next.js",
    azureRuntimeStack: "NODE|24-lts",
    startupCommand: "npm start",
    workflowFileName: "deploy-azure-app-service.yml",
  },
  features: {
    database: {
      mode: "optional",
      providerOptions: ["postgresql"],
      defaultProvider: "postgresql",
    },
    entraLogin: {
      mode: "optional",
      defaultEnabled: true,
    },
  },
  version: "1.0.0",
  status: "ACTIVE",
  fields: [
    { name: "appName", label: "App Name", type: "text", required: true },
  ],
};

describe("TemplatePage", () => {
  it("describes a Cedarville-only template without offering public access", async () => {
    mockGetActiveTemplateBySlug.mockReturnValue({
      ...webAppTemplate,
      audience: { cedarville: true, public: false },
    });
    render(await TemplatePage({ params: Promise.resolve({ templateSlug: "web-app" }) }));
    expect(screen.getByText("Access: Cedarville sign-in required")).toBeInTheDocument();
    expect(screen.queryByText("Access: Choose sign-in or public")).not.toBeInTheDocument();
  });
  it("renders the selected template form", async () => {
    mockGetActiveTemplateBySlug.mockReturnValue(webAppTemplate);

    render(
      await TemplatePage({
        params: Promise.resolve({ templateSlug: "web-app" }),
      }),
    );
    const breadcrumb = screen.getByRole("navigation", {
      name: "Breadcrumb",
    });
    expect(
      within(breadcrumb).getByRole("link", { name: "Launch New App" }),
    ).toHaveAttribute("href", "/create");
    expect(
      screen.getByRole("heading", { name: /web app starter/i }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/app name/i)).toBeInTheDocument();
    expect(
      screen.getByText(
        /choose this when you need pages, forms, server-side logic/i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Node.js 24 / Next.js")).not.toBeInTheDocument();
    expect(screen.getByText("Staff-facing web apps")).toBeInTheDocument();
    expect(screen.getByText(/database: optional/i)).toBeInTheDocument();
    expect(screen.getByText(/access: choose sign-in or public/i)).toBeInTheDocument();
    expect(
      screen.getByText(/launch the starter now/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("list", { name: /app setup progress/i }))
      .toHaveTextContent("StartDevelopPreparePublish");
  });

  it("treats disabled templates as not found", async () => {
    mockGetActiveTemplateBySlug.mockReturnValue(null);

    await expect(
      TemplatePage({
        params: Promise.resolve({ templateSlug: "legacy-web-app" }),
      }),
    ).rejects.toThrow("notFound");
  });

  it("treats unknown templates as not found", async () => {
    mockGetActiveTemplateBySlug.mockReturnValue(null);

    await expect(
      TemplatePage({
        params: Promise.resolve({ templateSlug: "missing" }),
      }),
    ).rejects.toThrow("notFound");
  });
});

vi.mock("@/app/create/name-availability-action", () => ({ checkAppNameAvailability: vi.fn().mockResolvedValue(true) }));
