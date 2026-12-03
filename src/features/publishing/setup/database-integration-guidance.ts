import { getTemplateBySlug } from "@/features/templates/catalog";

export type DatabaseIntegrationFramework = "nextjs" | "mcp-server" | "express" | "fastapi" | "unknown";
const supported = new Set(["nextjs", "mcp-server", "express", "fastapi"]);

export function databaseIntegrationFramework(app: { template: { slug: string }; sourceOfTruth: string; submittedConfig?: unknown }): DatabaseIntegrationFramework {
  if (app.sourceOfTruth === "PORTAL_MANAGED_REPO") {
    if (app.template.slug === "mcp-server") return "mcp-server";
    const framework = getTemplateBySlug(app.template.slug)?.appServiceRuntime.framework;
    return framework && supported.has(framework) ? framework as DatabaseIntegrationFramework : "unknown";
  }
  const saved = app.submittedConfig;
  const runtime = saved && typeof saved === "object" && !Array.isArray(saved) && "importRuntime" in saved ? saved.importRuntime : null;
  const framework = runtime && typeof runtime === "object" && !Array.isArray(runtime) && "framework" in runtime ? runtime.framework : null;
  return typeof framework === "string" && supported.has(framework) ? framework as DatabaseIntegrationFramework : "unknown";
}

export function buildDatabaseIntegrationGuidance(input: { framework: string; sourceOfTruth: string }) {
  const framework: DatabaseIntegrationFramework = supported.has(input.framework) ? input.framework as DatabaseIntegrationFramework : "unknown";
  const prisma = framework === "nextjs" || framework === "mcp-server";
  return {
    version: "1" as const, framework,
    status: framework === "unknown" ? "ACTION_REQUIRED" as const : "REVIEW_REQUIRED" as const,
    architectureMigrationRequiresApproval: true,
    inspectFirst: ["existing persistence and package manager", "runtime, startup working directory and production artifacts", "existing migrations, authentication, authorization and app-local instructions"],
    dependencies: { reuseExistingDataLayer: true,
      starterFallbackPackages: prisma ? ["@prisma/client", "prisma"] : framework === "express" ? ["pg"] : framework === "fastapi" ? ["psycopg[binary]"] : [],
      instructions: prisma ? "Reuse a working ORM; for the current starter, match Prisma CLI/client versions, generate the client during build, and retain the CLI in production when startup runs migrations."
        : framework === "express" ? "Retain the app's existing PostgreSQL-capable driver/ORM. Add pg and a versioned migration runner only if needed; ship compiled migrations with the runtime."
        : framework === "fastapi" ? "Retain the app's existing ORM/driver. The generated baseline uses psycopg; use its existing migration tool, Alembic, or a versioned SQL runner when needed."
        : "Inspect or prepare a supported server runtime before adding database integration; do not automatically migrate architecture." },
    migrations: { destructiveChangesAllowed: false, requireLocking: true, startupCommand: prisma ? "prisma migrate deploy" : null,
      instructions: "Check in non-destructive versioned migrations. Use migration locking across instances, an explicit timeout and nonzero failure exit. Never reset a production schema, use production db push, or copy production data into tests." },
    startup: { migrationFailureMustStopStartup: true, workingDirectory: "application root", migrationAssetsRequired: true,
      instructions: prisma ? "Generate the client before building. Run prisma migrate deploy before next start, preserving the existing runtime/authentication and failing startup if migration fails."
        : "Declare and package the production migration command before the existing server command; stop on errors. Verify entrypoint, working directory, dependencies and migration assets in the actual deployed package." },
    manifestChanges: { "defaults.azure.database.provider": "postgresql" as const,
      "environments.production.databaseUrlAppSetting": "DATABASE_URL" as const, addApplicationSettings: ["DATABASE_URL"],
      preserve: ["runtime", "authentication", "existing application settings"] },
    localVerification: ["Use a localhost-only DATABASE_URL and a clean disposable PostgreSQL database.",
      "Install locked dependencies, generate the client if applicable, apply every migration, and start the actual production command.",
      "Exercise authorized application reads/writes, confirm persistence across a separate connection, and verify unauthorized requests are denied.",
      "Update README, .env.example and app-local instructions that still say no database; preserve customized guidance."],
    runtimeVerification: { capability: "opt-in database diagnostic protocol v1", route: "/api/cu-launch/diagnostics/database",
      instructions: "Add the reviewed, machine-authenticated runtime probe and dedicated diagnostics migration before requesting connectivity or optional synthetic persistence verification. Infrastructure readiness and probe success do not verify application workflows." },
    publishPrerequisites: { separatePublishApproval: true, checkDefaultBranchAutoDeploy: true,
      refreshImportReadiness: input.sourceOfTruth === "IMPORTED_REPOSITORY",
      instructions: "Review and test before a separately authorized publish or default-branch push that auto-deploys. Refresh imported readiness and required sign-in review for the changed commit." },
    boundaries: { serverOnlyDatabaseUrl: true, preserveAuthentication: true, preserveMcpTransport: framework === "mcp-server", exposeSqlAsMcpTool: false },
    applicationWorkflowVerified: false as const,
  };
}
