import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  LEGACY_PUBLISH_SKILL_PATH,
  PORTAL_SKILL_PATH,
  buildLegacyPublishToAzureStub,
  buildManagedAppPortalSkill,
  buildManagedMcpAppPortalSkill,
  isCanonicalManagedAppPortalSkill,
} from "./portal-skill";
import {
  buildImmediatelyPreviousManagedAppPortalSkillForTest,
  buildPreviousManagedAppPortalSkillForTest,
} from "./portal-skill.test-fixtures";

it("keeps prior MCP skills recognizable and protects customized guidance when adding PostgreSQL", () => {
  const old = readFileSync("src/features/generation/fixtures/managed-mcp-app-portal-skill-before-postgresql.md", "utf8");
  expect(isCanonicalManagedAppPortalSkill(old)).toBe(true);
  expect(isCanonicalManagedAppPortalSkill(`${old}\nCustom instructions`)).toBe(false);
  expect(buildManagedMcpAppPortalSkill()).toContain("PostgreSQL is optional and defaults to no database");
  expect(buildManagedMcpAppPortalSkill()).toContain("Never put database credentials in chat, plugin archives, or MCP responses");
});

describe("portal skill generation", () => {
  it("uses stable generated skill paths", () => {
    expect(PORTAL_SKILL_PATH).toBe(".codex/skills/cu-app-portal/SKILL.md");
    expect(LEGACY_PUBLISH_SKILL_PATH).toBe(
      ".codex/skills/publish-to-azure/SKILL.md",
    );
  });

  it("builds a portal-first managed app skill", () => {
    const skill = buildManagedAppPortalSkill();

    expect(skill).toContain("name: cu-app-portal");
    expect(skill).toContain("app-portal/deployment-manifest.json");
    expect(skill).toContain(
      "may not exist yet during the first upload of a local app",
    );
    expect(skill).toContain("CU Launch-managed GitHub repository");
    expect(skill).toContain("Prefer CU Launch");
    expect(skill).toContain("Repair Publishing Setup");
    expect(skill).toContain("Add Existing App");
    expect(skill).toContain("Do not create unrelated Azure resources");
    expect(skill).toContain("direct Azure CLI publishing as a recovery path");
    expect(skill).toContain("load_workspace_dependencies");
    expect(skill).toContain("bundled workspace runtimes");
    expect(skill).toContain("## App Compatibility and Safe Migration");
    expect(skill).toContain("root Next.js");
    expect(skill).toContain("Express");
    expect(skill).toContain("FastAPI");
    expect(skill).toContain("root `index.html`");
    expect(skill).toContain("A root `index.html` alone is not enough");
    expect(skill).toContain(
      "no `package.json`, `requirements.txt`, or `pyproject.toml`",
    );
    expect(skill).toContain(
      "If `package.json` exists but declares neither Next.js nor Express",
    );
    expect(skill).toContain(
      "Do not create `app-portal/http_server_start.py` before CU Launch prepares the repository",
    );
    expect(skill).toContain("smallest safe migration");
    expect(skill).toContain("preserve the app's user-visible behavior");
    expect(skill).toContain("ask exactly one plain-language question");
    expect(skill).toContain("Do not upload a migration whose relevant tests fail");
    expect(skill).toContain("Keep the exact `GET /api/health` endpoint public");
    expect(skill).toContain("Never protect, remove, rename, or make that endpoint depend on an allow list");
    expect(skill).toContain("For an imported app that lacks this endpoint, add it before publishing");
    expect(skill).toContain("Use the app's existing supported server or framework");
    expect(skill).toContain("For a plain static import, use the portal-provided runner only after the portal has prepared the repository");
    expect(skill).toContain("Treat a request to limit the app audience as an authentication change");
    expect(skill).toContain("Cedarville Microsoft Entra login screen");
    expect(skill).toContain("Do not rely on a standalone allow list or client-side-only check");
    expect(skill).toContain("When adding a custom sign-in route");
    expect(skill).toContain('pages: { signIn: "/login" }');
    expect(skill).toContain("server action");
    expect(skill).toContain("Do not collect passwords");
    expect(skill).toContain("must not depend on that route's path for deployment verification");
    expect(skill).toContain(
      "Ask the user for permission before using the CU Launch plugin or connector",
    );
    expect(skill).toContain("wait for approval before calling any of its tools");
    expect(skill).toContain("Browser, Computer Use, and Chrome may access and operate CU Launch when the user asks for that method");
    expect(skill).toContain("Do not infer authorization for those actions from repository setup or code changes alone");
    expect(skill).not.toContain("Human-Only");
    expect(skill).not.toContain("Do not open or operate CU Launch");
    expect(skill).not.toContain("Never use Browser");
    expect(skill).not.toContain(
      "Return to the portal for scan, publishing setup, repair, and publish actions",
    );
  });

  it("builds a legacy publish-to-azure stub that redirects to the portal skill", () => {
    const stub = buildLegacyPublishToAzureStub();

    expect(stub).toContain("name: publish-to-azure");
    expect(stub).toContain("Use the `cu-app-portal` skill");
    expect(stub).toContain("CU Launch-managed app");
    expect(stub).toContain("not the default path");
    expect(stub).toContain("wait for approval before calling any of its tools");
    expect(stub).toContain(
      "Ask the user for permission before using the CU Launch plugin or connector",
    );
  });

  it("recognizes the immediately previous generated skill but not a customized copy", () => {
    const beforeAccessUpdate = readFileSync("src/features/generation/fixtures/managed-app-portal-skill-before-access-update-2026-10-28.md", "utf8");
    expect(isCanonicalManagedAppPortalSkill(beforeAccessUpdate)).toBe(true);
    expect(isCanonicalManagedAppPortalSkill(`${beforeAccessUpdate}\nCustom changes`)).toBe(false);
    const beforeLogin = readFileSync("src/features/generation/fixtures/managed-app-portal-skill-2026-10-28.md", "utf8");
    expect(isCanonicalManagedAppPortalSkill(beforeLogin)).toBe(true);
    expect(isCanonicalManagedAppPortalSkill(`${beforeLogin}\nCustom changes`)).toBe(false);
    const previousSkill = buildPreviousManagedAppPortalSkillForTest();
    const immediatelyPreviousSkill =
      buildImmediatelyPreviousManagedAppPortalSkillForTest();

    expect(isCanonicalManagedAppPortalSkill(previousSkill)).toBe(true);
    expect(isCanonicalManagedAppPortalSkill(immediatelyPreviousSkill)).toBe(
      true,
    );
    expect(
      isCanonicalManagedAppPortalSkill(`${previousSkill}\nCustomized locally.\n`),
    ).toBe(false);
  });
});


describe("WebJob guidance delivery", () => {
  it.each([
    ["app", buildManagedAppPortalSkill],
    ["mcp", buildManagedMcpAppPortalSkill],
  ] as const)("includes the tested setup and pause recipe in %s skills", (kind, build) => {
    const skill = build();
    expect(skill).toContain("## Azure WebJobs and user-defined schedules");
    expect(skill).toContain("/home/site/jobs/triggered/");
    expect(skill).toContain("WEBSITE_SKIP_RUNNING_KUDUAGENT=false");
    expect(skill).toContain("Schedule - 0 * * * * *");
    expect(skill).toContain("WEBJOBS_DISABLE_SCHEDULE=1");
    expect(skill).toContain("replace the installed job's settings.job with {}");
    expect(skill).toContain("America/New_York");
    expect(skill).toContain("five consecutive");
    const old = readFileSync(`src/features/generation/fixtures/managed-${kind}-portal-skill-before-webjobs.md`, "utf8");
    expect(isCanonicalManagedAppPortalSkill(old)).toBe(true);
    expect(isCanonicalManagedAppPortalSkill(`${old}\nCustom instructions`)).toBe(false);
  });
});
