import type { Prisma, SourceOfTruth } from "@prisma/client";
import { PortalApiError } from "@/features/portal-api/errors";
import { databaseConfigurationIssue, resolveSelectedDatabaseProvider } from "./database-state";

// Produce a new configuration only; the caller must save it atomically with
// the publishing setup claim before invoking any provider mutations.
export function databaseAdditionConfig(app: {
  sourceOfTruth: SourceOfTruth;
  template: { slug: string };
  submittedConfig: Prisma.JsonValue;
}): { config: Prisma.InputJsonObject; alreadySelected: boolean } {
  const saved = app.submittedConfig;
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    throw new PortalApiError("ACTION_REQUIRED", "The app configuration needs support review before adding a database.");
  }
  const issue = databaseConfigurationIssue(app);
  if (issue) throw new PortalApiError("ACTION_REQUIRED", `Database addition requires action: ${issue}. Inspect get_app for next steps.`);
  const importFeatures = saved.importFeatures;
  if (app.sourceOfTruth === "IMPORTED_REPOSITORY" && importFeatures !== undefined &&
    (!importFeatures || typeof importFeatures !== "object" || Array.isArray(importFeatures))) {
    throw new PortalApiError("ACTION_REQUIRED", "The imported app configuration needs support review before adding a database.");
  }
  return {
    alreadySelected: resolveSelectedDatabaseProvider(app) === "postgresql",
    config: {
      ...saved,
      databaseProvider: "postgresql",
      ...(app.sourceOfTruth === "IMPORTED_REPOSITORY" ? {
        importFeatures: {
          ...(importFeatures as Prisma.JsonObject | undefined),
          databaseProvider: "postgresql",
          // Mirror publishing's effective selection, including the legacy
          // default, rather than letting later preparation infer new defaults.
          entraLogin: typeof saved.entraLogin === "boolean" ? saved.entraLogin : true,
        },
      } : {}),
    },
  };
}
