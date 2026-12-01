import { describe, expect, it } from "vitest";
import { buildDatabaseIntegrationGuidance, databaseIntegrationFramework } from "./database-integration-guidance";

describe("stack-specific PostgreSQL handoffs", () => {
  it.each([
    ["nextjs", ["@prisma/client", "prisma"], "prisma migrate deploy"],
    ["mcp-server", ["@prisma/client", "prisma"], "prisma migrate deploy"],
    ["express", ["pg"], null],
    ["fastapi", ["psycopg[binary]"], null],
  ] as const)("returns an inspection-led %s integration contract", (framework, packages, migrationCommand) => {
    const result = buildDatabaseIntegrationGuidance({ framework, sourceOfTruth: "IMPORTED_REPOSITORY" });
    expect(result).toMatchObject({ version: "1", framework, status: "REVIEW_REQUIRED",
      dependencies: { reuseExistingDataLayer: true, starterFallbackPackages: [...packages] },
      migrations: { destructiveChangesAllowed: false, startupCommand: migrationCommand, requireLocking: true },
      manifestChanges: { "defaults.azure.database.provider": "postgresql",
        "environments.production.databaseUrlAppSetting": "DATABASE_URL", addApplicationSettings: ["DATABASE_URL"] },
      publishPrerequisites: { separatePublishApproval: true, checkDefaultBranchAutoDeploy: true },
      applicationWorkflowVerified: false });
    expect(result.inspectFirst).toContain("existing persistence and package manager");
    expect(result.startup).toMatchObject({ migrationFailureMustStopStartup: true, workingDirectory: "application root", migrationAssetsRequired: true });
  });

  it("preserves the MCP resource boundary and existing data-layer choices", () => {
    const result = buildDatabaseIntegrationGuidance({ framework: "mcp-server", sourceOfTruth: "PORTAL_MANAGED_REPO" });
    expect(result.boundaries).toMatchObject({ preserveAuthentication: true, preserveMcpTransport: true,
      exposeSqlAsMcpTool: false, serverOnlyDatabaseUrl: true });
  });

  it.each(["http-server", "unknown", "unexpected"])("does not propose automatic architecture migration for %s", framework => {
    expect(buildDatabaseIntegrationGuidance({ framework, sourceOfTruth: "IMPORTED_REPOSITORY" })).toMatchObject({
      status: "ACTION_REQUIRED", framework: "unknown", dependencies: { starterFallbackPackages: [] },
      architectureMigrationRequiresApproval: true });
  });

  it("resolves generated presets and imported frameworks without trusting arbitrary config", () => {
    expect(databaseIntegrationFramework({ template: { slug: "web-app" }, sourceOfTruth: "PORTAL_MANAGED_REPO" })).toBe("nextjs");
    expect(databaseIntegrationFramework({ template: { slug: "mcp-server" }, sourceOfTruth: "PORTAL_MANAGED_REPO" })).toBe("mcp-server");
    expect(databaseIntegrationFramework({ template: { slug: "imported-web-app" }, sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig: { importRuntime: { framework: "express" } } })).toBe("express");
    expect(databaseIntegrationFramework({ template: { slug: "imported-web-app" }, sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig: { importRuntime: { framework: ["express"] } } })).toBe("unknown");
  });
});
