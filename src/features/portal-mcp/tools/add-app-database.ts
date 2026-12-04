import { z } from "zod/v3";
import { PortalApiError } from "@/features/portal-api/errors";
import { portalMcpInputSchema, portalToolFailure, portalToolSuccess } from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";
import { buildDatabaseIntegrationGuidance } from "@/features/publishing/setup/database-integration-guidance";

export const addAppDatabaseToolInputSchema = z.object({
  appId: z.string().min(1).max(128),
  idempotencyKey: z.string().uuid(),
}).strict();

const applicationGuidance = [
  "Use the managed DATABASE_URL only in server-side application code. Never request, print, or commit production credentials.",
  "Inspect the existing app stack and persistence first. Add a PostgreSQL client, application tables, versioned non-destructive migrations, and data access checks. Provisioning does not add these to the repository or migrate existing data.",
  "Update app-portal/deployment-manifest.json to declare defaults.azure.database.provider as postgresql and environments.production.databaseUrlAppSetting as DATABASE_URL, and include DATABASE_URL in applicationSettings. Preserve runtime and authentication choices. Imported app readiness checks require the manifest to match the selected services.",
  "Update local development instructions and test with a local database. Reconcile any app-local instructions that still describe no database. Do not copy production data.",
  "Review and test the code changes before a separately authorized publish. A default-branch push to an already published app can auto-deploy. For imported apps, refresh import status and any required sign-in review for the new commit before first publish.",
];

export function registerAddAppDatabaseTool(server: PortalMcpServer, context: PortalMcpToolContext) {
  server.registerTool("add_app_database", {
    title: "Add App Database",
    description: "Add managed PostgreSQL to an existing accessible CU Launch app after an explicit user request. Provisions database and secure DATABASE_URL through publishing setup; no code deployment, tables, or data migration. A live app may briefly restart. Ready existing databases are preserved. Accepts only appId and a stable idempotency UUID; never supply credentials. Reuse identical inputs and UUID after an uncertain response.",
    inputSchema: portalMcpInputSchema(addAppDatabaseToolInputSchema),
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, async (rawInput: z.infer<typeof addAppDatabaseToolInputSchema>) => {
    try {
      const parsed = addAppDatabaseToolInputSchema.safeParse(rawInput);
      if (!parsed.success) throw new PortalApiError("INVALID_INPUT", "Provide an app ID and a valid idempotency UUID only.");
      const input = parsed.data;
      // Cached mutation results must not outlive the actor's app access.
      const app = await context.getAccessibleAppSummary(context.actor, input.appId);
      const envelope = await context.executeIdempotentMutationWithMetadata({
        actorUserId: context.actor.userId,
        operation: "add_app_database",
        idempotencyKey: input.idempotencyKey,
        input: { appId: input.appId },
        expiresInSeconds: 604800,
        claimRateLimit: () => context.claimPortalRateLimit(context.actor.userId, "add_app_database"),
        execute: () => context.addAppDatabaseForActor({
          requestId: input.appId,
          actorUserId: context.actor.userId,
          source: "codex-mcp",
          portalOperation: "add_app_database",
          idempotencyKey: input.idempotencyKey,
        }),
        resultReferences: () => ({ appRequestId: input.appId }),
      });
      const result = envelope.value;
      const additionOutcome = result.additionOutcome ?? null;
      const outcomeSummary = additionOutcome === "ALREADY_ENABLED" ? "Managed PostgreSQL was already enabled; no provider changes were made."
        : additionOutcome === "PROVISIONED" ? "Managed PostgreSQL setup was newly enabled."
        : additionOutcome === "REPAIRED" ? "Previously selected PostgreSQL setup was completed."
        : additionOutcome === "INCOMPLETE" ? "Database setup was not confirmed complete; inspect get_app before a separately requested repair."
        : "This older result did not record whether setup was new or already enabled; inspect get_app for current recorded state.";
      return portalToolSuccess({
        appId: input.appId,
        databaseProvider: "postgresql",
        publishingSetupStatus: result.status,
        additionOutcome,
        operation: envelope.operation,
        deploymentDispatched: false,
        applicationChangesRequired: true,
        applicationGuidance,
        integrationGuidance: buildDatabaseIntegrationGuidance({ framework: app.integrationFramework ?? "unknown", sourceOfTruth: app.sourceOfTruth }),
      }, `${envelope.operation.execution === "REPLAYED" ? `Cached result from ${envelope.operation.completedAt}; this is not a fresh check. ` : ""}${outcomeSummary} Setup status: ${result.status}. No deployment was dispatched. Review applicationGuidance to connect and test the app.`);
    } catch (error) { return portalToolFailure(error); }
  });
}
