import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  check: vi.fn(),
  redirect: vi.fn((url: string): never => {
    throw new Error(`redirect:${url}`);
  }),
}));
vi.mock("next-auth", () => ({
  default: () => ({ auth: mocks.auth, signIn: vi.fn(), signOut: vi.fn() }),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  cache: (fn: unknown) => fn,
}));
vi.mock("@/auth/config", () => ({ authConfig: vi.fn() }));
vi.mock("./service", () => ({ checkPortalAccess: mocks.check }));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: () => {
    throw new Error("notFound");
  },
}));
vi.mock("@/features/admin/admin-nav", () => ({ AdminNav: () => null }));
import CreateLayout from "@/app/create/layout";
import OnboardingLayout from "@/app/onboarding/layout";
import AppsLayout from "@/app/apps/layout";
import DownloadLayout from "@/app/download/layout";
import AdminLayout from "@/app/admin/layout";
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({
    user: { id: "existing", entraOid: "oid", email: "existing@cedarville.edu" },
  });
  mocks.check.mockResolvedValue({ allowed: false, reason: "denied" });
});
describe("protected page layouts with a still-valid cookie", () => {
  it.each([
    CreateLayout,
    OnboardingLayout,
    AppsLayout,
    DownloadLayout,
    AdminLayout,
  ])(
    "redirects a revoked session before rendering protected page content",
    async (layout) => {
      await expect(layout({ children: <p>Protected page</p> })).rejects.toThrow(
        "redirect:/access-denied",
      );
    },
  );
  it("distinguishes unavailable verification from a denied identity", async () => {
    mocks.check.mockResolvedValue({ allowed: false, reason: "unavailable" });
    await expect(CreateLayout({ children: <p>Protected</p> })).rejects.toThrow(
      "redirect:/access-denied?reason=unavailable",
    );
  });
});

vi.mock("@/features/create-app/template-form", () => ({
  TemplateForm: () => null,
}));
import CreatePage from "@/app/create/page";
import TemplatePage from "@/app/create/[templateSlug]/page";
import OnboardingPage from "@/app/onboarding/page";
it.each([
  () => CreatePage(),
  () => TemplatePage({ params: Promise.resolve({ templateSlug: "web-app" }) }),
  () => OnboardingPage({ searchParams: Promise.resolve({}) }),
])(
  "checks eligibility inside every formerly cookie-only page even when a parent layout is reused",
  async (renderPage) => {
    await expect(renderPage()).rejects.toThrow("redirect:/access-denied");
  },
);
