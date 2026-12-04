import { describe, expect, it } from "vitest";
import type { CreateAppRequestInput } from "@/features/app-requests/types";
import { buildInstructionFiles } from "./instruction-files";
import { buildPublishingFiles } from "./publishing-files";

const input = {
  templateSlug: "web-app",
  appName: "Campus Hub",
  description: "Student services portal",
  hostingTarget: "Azure App Service",
  databaseProvider: "postgresql",
  entraLogin: true,
} satisfies CreateAppRequestInput;

// Exercise an unsupported hosting target to retain runtime fallback coverage.
const vercelInput = {
  templateSlug: "web-app",
  appName: "Campus Hub",
  description: "Student services portal",
  hostingTarget: "Vercel",
  databaseProvider: "none",
  entraLogin: false,
} as unknown as CreateAppRequestInput;

describe("buildPublishingFiles", () => {
  it("returns the publishing docs for the supported GitHub and Azure App Service path", () => {
    const files = buildPublishingFiles(input);

    expect(Object.keys(files).sort()).toEqual([
      "docs/publishing/azure-app-service.md",
      "docs/publishing/lessons-learned.md",
    ]);
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "# Publish to Azure App Service",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "portal-managed GitHub + Azure App Service",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "portal create and track the managed GitHub repository",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "Codex clone, edit, commit, and push",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "Azure Database for PostgreSQL",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "This app is configured for a portal-managed PostgreSQL database.",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "This app is configured for Microsoft Entra login.",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "dispatch the first GitHub Actions workflow run",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "Push-to-deploy is enabled by default",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "Use `.codex/skills/cu-app-portal/SKILL.md`",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "legacy `.codex/skills/publish-to-azure/SKILL.md` skill is only a compatibility redirect",
    );
    expect(files["docs/publishing/lessons-learned.md"]).toContain(
      "# Publishing Lessons Learned",
    );
    expect(files["docs/publishing/lessons-learned.md"]).toContain(
      "supported hosting path",
    );
    expect(files["docs/publishing/lessons-learned.md"]).toContain(
      "Azure App Service",
    );
    expect(files["docs/publishing/lessons-learned.md"]).toContain(
      "DATABASE_URL",
    );
  });

  it("keeps the Azure publishing docs truthful when the selected target is non-Azure", () => {
    const files = buildPublishingFiles(vercelInput);

    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "selected hosting target is Vercel",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "portal-managed GitHub + Azure App Service path",
    );
    expect(files["docs/publishing/azure-app-service.md"]).not.toContain(
      "selected hosting target is Azure App Service",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "This app was generated without a database.",
    );
    expect(files["docs/publishing/azure-app-service.md"]).toContain(
      "This app was generated without built-in login.",
    );
  });
});

describe("buildInstructionFiles", () => {
  it("includes the publishing docs and points users toward them", () => {
    const files = buildInstructionFiles(input);

    expect(Object.keys(files).sort()).toEqual([
      "docs/deployment-guide.md",
      "docs/github-setup.md",
      "docs/publishing/azure-app-service.md",
      "docs/publishing/lessons-learned.md",
    ]);
    expect(files["docs/github-setup.md"]).toContain(
      "docs/publishing/azure-app-service.md",
    );
    expect(files["docs/github-setup.md"]).toContain(
      "docs/publishing/lessons-learned.md",
    );
    expect(files["docs/deployment-guide.md"]).toContain(
      "docs/publishing/azure-app-service.md",
    );
    expect(files["docs/deployment-guide.md"]).toContain(
      "docs/publishing/lessons-learned.md",
    );
    expect(files["docs/deployment-guide.md"]).toContain(
      "This app is configured for a portal-managed PostgreSQL database.",
    );
    expect(files["docs/deployment-guide.md"]).toContain(
      "This app is configured for Microsoft Entra login.",
    );
  });

  it("keeps the instruction docs truthful for a non-Azure hosting target", () => {
    const files = buildInstructionFiles(vercelInput);

    expect(files["docs/github-setup.md"]).toContain(
      "Your selected hosting target is Vercel",
    );
    expect(files["docs/github-setup.md"]).toContain(
      "recommended publishing docs in docs/publishing/",
    );
    expect(files["docs/deployment-guide.md"]).toContain(
      "Your selected hosting target is Vercel",
    );
    expect(files["docs/deployment-guide.md"]).toContain(
      "recommended GitHub + Azure App Service publishing path",
    );
    expect(files["docs/deployment-guide.md"]).toContain(
      "This app was generated without a database.",
    );
    expect(files["docs/deployment-guide.md"]).toContain(
      "This app was generated without built-in login.",
    );
  });
});
