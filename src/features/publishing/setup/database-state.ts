import { getTemplateBySlug } from "@/features/templates/catalog";
import { hasActiveMaintenance } from "@/features/app-operations/state";

type DatabaseSelection = {
  sourceOfTruth: string;
  template: { slug: string };
  submittedConfig?: unknown;
};

export type DatabaseStateRecord = DatabaseSelection & {
  maintenanceLeaseToken?: string | null;
  maintenanceLeaseExpiresAt?: Date | null;
  repositoryStatus: string;
  repositoryImport: { preparationStatus: string } | null;
  publishStatus: string;
  publishingSetupStatus: string;
  azureDatabaseName?: string | null;
  azurePostgresServer?: string | null;
  azureResourceGroup?: string | null;
  publishingSetupCheckedAt?: Date | null;
};

export type DatabaseAdditionReason = "CONFIGURATION_INVALID" | "MANAGED_REPOSITORY_REQUIRED"
  | "UNSUPPORTED_RUNTIME" | "REPOSITORY_NOT_READY" | "PREPARATION_NOT_COMMITTED"
  | "PUBLISH_ACTIVE" | "PUBLISH_UNAVAILABLE" | "SETUP_IN_PROGRESS" | "MAINTENANCE_ACTIVE";

export type DatabaseAdditionEligibility = {
  allowed: boolean;
  operation: "PROVISION" | "NO_OP" | "RESUME" | null;
  reason: DatabaseAdditionReason | null;
  nextAction: "add_app_database" | "refresh_app_status" | "get_app_import_status" | "open_portal_for_advanced_management";
};

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Publishing and addition share the same effective selection, including legacy defaults.
export function resolveSelectedDatabaseProvider(app: DatabaseSelection): "none" | "postgresql" | "unknown" {
  if (!object(app.submittedConfig)) return "unknown";
  const selected = app.submittedConfig.databaseProvider;
  if (selected === "none" || selected === "postgresql") return selected;
  if (Object.hasOwn(app.submittedConfig, "databaseProvider")) return "unknown";
  if (app.sourceOfTruth === "IMPORTED_REPOSITORY") return "postgresql";
  if (app.sourceOfTruth !== "PORTAL_MANAGED_REPO") return "unknown";
  return getTemplateBySlug(app.template.slug)?.features.database.defaultProvider ?? "unknown";
}

export function databaseConfigurationIssue(app: DatabaseSelection): DatabaseAdditionReason | null {
  if (!["PORTAL_MANAGED_REPO", "IMPORTED_REPOSITORY"].includes(app.sourceOfTruth)) return "MANAGED_REPOSITORY_REQUIRED";
  const saved = app.submittedConfig;
  if (!object(saved) || resolveSelectedDatabaseProvider(app) === "unknown") return "CONFIGURATION_INVALID";
  if (Object.hasOwn(saved, "entraLogin") && typeof saved.entraLogin !== "boolean") return "CONFIGURATION_INVALID";
  if (app.sourceOfTruth === "IMPORTED_REPOSITORY") {
    if (saved.importFeatures !== undefined && !object(saved.importFeatures)) return "CONFIGURATION_INVALID";
    const features = saved.importFeatures;
    if (object(features) && (
      Object.hasOwn(features, "databaseProvider") && features.databaseProvider !== resolveSelectedDatabaseProvider(app)
      || Object.hasOwn(features, "entraLogin") && (typeof features.entraLogin !== "boolean" || features.entraLogin !== (saved.entraLogin ?? true))
    )) return "CONFIGURATION_INVALID";
    if (!object(saved.importRuntime) || typeof saved.importRuntime.framework !== "string" || !["nextjs", "express", "fastapi"].includes(saved.importRuntime.framework)) return "UNSUPPORTED_RUNTIME";
  } else {
    const template = getTemplateBySlug(app.template.slug);
    if (!template || template.features.database.mode === "unsupported" || !template.features.database.providerOptions.includes("postgresql")) return "UNSUPPORTED_RUNTIME";
  }
  return null;
}

function hasRecordedDatabaseTarget(app: DatabaseStateRecord) {
  return [app.azureDatabaseName, app.azurePostgresServer, app.azureResourceGroup]
    .every(value => typeof value === "string" && value.trim().length > 0);
}

export function getAddAppDatabaseEligibility(app: DatabaseStateRecord): DatabaseAdditionEligibility {
  let reason = databaseConfigurationIssue(app);
  if (!reason && hasActiveMaintenance(app)) reason = "MAINTENANCE_ACTIVE";
  const selected = resolveSelectedDatabaseProvider(app);
  if (!reason && selected === "none" && app.azureDatabaseName) reason = "CONFIGURATION_INVALID";
  if (!reason && app.repositoryStatus !== "READY") reason = "REPOSITORY_NOT_READY";
  if (!reason && app.sourceOfTruth === "IMPORTED_REPOSITORY" && app.repositoryImport?.preparationStatus !== "COMMITTED") reason = "PREPARATION_NOT_COMMITTED";
  if (!reason && ["QUEUED", "PROVISIONING", "DEPLOYING"].includes(app.publishStatus)) reason = "PUBLISH_ACTIVE";
  if (!reason && !["NOT_STARTED", "FAILED", "SUCCEEDED"].includes(app.publishStatus)) reason = "PUBLISH_UNAVAILABLE";
  if (!reason && ["CHECKING", "REPAIRING"].includes(app.publishingSetupStatus)) reason = "SETUP_IN_PROGRESS";
  if (reason) return { allowed: false, operation: null, reason,
    nextAction: reason === "PUBLISH_ACTIVE" ? "refresh_app_status"
      : reason === "PREPARATION_NOT_COMMITTED" || reason === "UNSUPPORTED_RUNTIME" && app.sourceOfTruth === "IMPORTED_REPOSITORY"
        ? "get_app_import_status" : "open_portal_for_advanced_management" };
  return { allowed: true, reason: null, nextAction: "add_app_database",
    operation: selected !== "postgresql" ? "PROVISION"
      : hasRecordedDatabaseTarget(app) && app.publishingSetupStatus === "READY" ? "NO_OP" : "RESUME" };
}

export type AppDatabaseState = {
  lastVerification?: import("@/features/app-operations/last-database-verification").LastDatabaseVerification | null;
  provider: "none" | "postgresql" | "unknown";
  provisioningStatus: "NOT_SELECTED" | "NOT_PROVISIONED" | "PROVISIONING" | "READY" | "NEEDS_REPAIR" | "UNKNOWN";
  evidenceSource: "recorded_setup" | "unknown";
  checkedAt: string | null;
  addDatabase: DatabaseAdditionEligibility;
};

export function resolveAppDatabaseState(app: DatabaseStateRecord): AppDatabaseState {
  const provider = resolveSelectedDatabaseProvider(app);
  const addDatabase = getAddAppDatabaseEligibility(app);
  const invalid = databaseConfigurationIssue(app) !== null || provider === "none" && Boolean(app.azureDatabaseName);
  const provisioningStatus = invalid ? "UNKNOWN"
    : provider === "none" ? "NOT_SELECTED"
    : ["REPAIRING", "CHECKING"].includes(app.publishingSetupStatus) ? "PROVISIONING"
    : ["NEEDS_REPAIR", "BLOCKED"].includes(app.publishingSetupStatus) ? "NEEDS_REPAIR"
    : app.publishingSetupStatus === "READY" ? hasRecordedDatabaseTarget(app) ? "READY" : "UNKNOWN"
    : app.azureDatabaseName ? "UNKNOWN" : "NOT_PROVISIONED";
  return { provider, provisioningStatus, addDatabase,
    evidenceSource: invalid ? "unknown" : "recorded_setup",
    checkedAt: invalid ? null : app.publishingSetupCheckedAt?.toISOString() ?? null };
}
