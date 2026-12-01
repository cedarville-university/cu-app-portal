import type {
  GenerationStatus,
  PublishAttemptStage,
  PublishAttemptStatus,
  PublishStatus,
  PublishingSetupStatus,
  RepositoryAccessStatus,
  RepositoryPreparationStatus,
  RepositoryStatus,
  SourceOfTruth,
} from "@prisma/client";
import {
  getPublishEligibility,
  getPublishingSetupRepairEligibility,
} from "@/features/publishing/eligibility";
import { getEffectivePublishingSetupStatus } from "@/features/publishing/setup/status";
import type { ActorRepositoryAccess } from "@/features/repositories/actor-access";
import { buildMcpConnectionSummary, type McpConnectionSummary } from "@/features/mcp-servers/connection-summary";
import type { McpIdentityRecord } from "@/features/mcp-servers/types";
import { needsImportedLoginReview } from "@/features/repository-imports/login-review";
import { resolveAppDatabaseState, type AppDatabaseState } from "@/features/publishing/setup/database-state";
import { databaseIntegrationFramework, type DatabaseIntegrationFramework } from "@/features/publishing/setup/database-integration-guidance";

export type PortalNextAction =
  | "add_app_database"
  | "refresh_app_status"
  | "get_app_import_status"
  | "review_imported_app_login"
  | "prepare_imported_app"
  | "verify_imported_app"
  | "request_github_access"
  | "publish_app_to_azure"
  | "get_publish_status"
  | "repair_publishing_setup"
  | "retry_publish"
  | "open_portal_for_advanced_management";

export type PortalPublishAttemptSummary = {
  id: string;
  appId: string;
  status: PublishAttemptStatus;
  stage: PublishAttemptStage;
  workflowUrl: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
};

export type PortalAppSummary = {
  integrationFramework?: DatabaseIntegrationFramework;
  database: AppDatabaseState;
  mcp?: McpConnectionSummary | null;
  id: string;
  appName: string;
  template: { slug: string; name: string };
  sourceOfTruth: SourceOfTruth;
  generationStatus: GenerationStatus;
  repositoryStatus: RepositoryStatus;
  publishingSetupStatus: PublishingSetupStatus;
  publishStatus: PublishStatus;
  publishWarningSummary?: string | null;
  repositoryAccess: {
    status: RepositoryAccessStatus;
    note: string | null;
  };
  repository: { url: string | null; defaultBranch: string | null };
  supportReference: string;
  latestAttempt: PortalPublishAttemptSummary | null;
  liveUrl: string | null;
  allowedNextActions: PortalNextAction[];
};

type PortalAppReadRecord = {
  azureDatabaseName?: string | null;
  azurePostgresServer?: string | null;
  azureResourceGroup?: string | null;
  publishingSetupCheckedAt?: Date | null;
  mcpConfiguration?: McpIdentityRecord | null;
  submittedConfig?: unknown;
  lastPublishedAt?: Date | null;
  publishedAt?: Date | null;
  id: string;
  appName: string;
  sourceOfTruth: SourceOfTruth;
  generationStatus: GenerationStatus;
  repositoryStatus: RepositoryStatus;
  repositoryAccessStatus: RepositoryAccessStatus;
  repositoryAccessNote: string | null;
  repositoryUrl: string | null;
  repositoryDefaultBranch: string | null;
  publishStatus: PublishStatus;
  publishWarningSummary?: string | null;
  publishingSetupStatus: PublishingSetupStatus;
  publishUrl: string | null;
  primaryPublishUrl: string | null;
  supportReference: string;
  template: { slug: string; name: string };
  repositoryImport: { preparationStatus: RepositoryPreparationStatus } | null;
  publishAttempts: PortalPublishAttemptSummaryInput[];
};

type PortalPublishAttemptSummaryInput = Omit<PortalPublishAttemptSummary, "appId" | "workflowUrl"> & {
  githubWorkflowRunUrl: string | null;
};

export function summarizePortalPublishAttempt(
  attempt: PortalPublishAttemptSummaryInput,
  appId: string,
): PortalPublishAttemptSummary {
  return {
    id: attempt.id,
    appId,
    status: attempt.status,
    stage: attempt.stage,
    workflowUrl: attempt.githubWorkflowRunUrl,
    startedAt: attempt.startedAt,
    finishedAt: attempt.finishedAt,
  };
}

function allowedNextActions(
  app: PortalAppReadRecord,
  repositoryAccess: ActorRepositoryAccess,
): PortalNextAction[] {
  if (app.sourceOfTruth !== "PORTAL_MANAGED_REPO" && app.sourceOfTruth !== "IMPORTED_REPOSITORY") {
    return ["open_portal_for_advanced_management"];
  }

  const actions: PortalNextAction[] = [];
  if (app.sourceOfTruth === "IMPORTED_REPOSITORY") {
    actions.push("get_app_import_status");
    if (needsImportedLoginReview(app)) actions.push("review_imported_app_login");
    const status = app.repositoryImport?.preparationStatus;
    if (app.repositoryStatus === "READY" && repositoryAccess.status === "GRANTED" &&
      (status === "PENDING_USER_CHOICE" || status === "FAILED" || status === "BLOCKED" || (status === "COMMITTED" && needsImportedLoginReview(app)))) actions.push("prepare_imported_app");
    if (status === "PULL_REQUEST_OPENED") actions.push("verify_imported_app");
  }
  const eligibilityInput = {
    sourceOfTruth: app.sourceOfTruth,
    repositoryStatus: app.repositoryStatus,
    preparationStatus: app.repositoryImport?.preparationStatus,
    publishingSetupStatus: app.publishingSetupStatus,
    publishStatus: app.publishStatus,
  } as const;

  if (
    app.repositoryStatus === "READY" &&
    repositoryAccess.status !== "GRANTED"
  ) {
    actions.push("request_github_access");
  }

  if (getPublishEligibility(eligibilityInput, {
    allowedPublishStatuses: ["NOT_STARTED", "SUCCEEDED"],
  }).eligible) {
    actions.push("publish_app_to_azure");
  }

  if (getPublishingSetupRepairEligibility(eligibilityInput).eligible) {
    actions.push("repair_publishing_setup");
  }

  if (getPublishEligibility(eligibilityInput, {
    allowedPublishStatuses: ["FAILED"],
    allowFailedSetupRetry: true,
  }).eligible) {
    actions.push("retry_publish");
  }

  if (app.publishStatus !== "NOT_STARTED") {
    actions.push("get_publish_status");
    actions.push("refresh_app_status");
  }

  if (resolveAppDatabaseState(app).addDatabase.allowed) actions.push("add_app_database");

  actions.push("open_portal_for_advanced_management");
  return actions;
}

export function summarizePortalApp(
  app: PortalAppReadRecord,
  repositoryAccess: ActorRepositoryAccess,
): PortalAppSummary {
  const latestAttempt = app.publishAttempts[0]
    ? summarizePortalPublishAttempt(app.publishAttempts[0], app.id)
    : null;

  return {
    id: app.id,
    database: resolveAppDatabaseState(app),
    integrationFramework: databaseIntegrationFramework(app),
    mcp: app.template.slug === "mcp-server" ? buildMcpConnectionSummary(app.mcpConfiguration, {published:app.publishStatus === "SUCCEEDED"}) : null,
    appName: app.appName,
    template: app.template,
    sourceOfTruth: app.sourceOfTruth,
    generationStatus: app.generationStatus,
    repositoryStatus: app.repositoryStatus,
    publishingSetupStatus: getEffectivePublishingSetupStatus({
      publishStatus: app.publishStatus,
      publishingSetupStatus: app.publishingSetupStatus,
    }),
    publishStatus: app.publishStatus,
    publishWarningSummary: app.publishStatus === "SUCCEEDED" ? app.publishWarningSummary ?? null : null,
    repositoryAccess,
    repository: {
      url: app.repositoryUrl,
      defaultBranch: app.repositoryDefaultBranch,
    },
    supportReference: app.supportReference,
    latestAttempt,
    liveUrl: app.publishUrl ?? app.primaryPublishUrl,
    allowedNextActions: allowedNextActions(app, repositoryAccess),
  };
}
