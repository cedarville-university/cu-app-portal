import { McpSetupRequired } from "@/features/mcp-servers/identity-service";

export type PublishingSetupStatus =
  | "NOT_CHECKED"
  | "CHECKING"
  | "READY"
  | "NEEDS_REPAIR"
  | "REPAIRING"
  | "BLOCKED";

export type PublishSetupCheckStatus = "PASS" | "WARN" | "FAIL" | "UNKNOWN";

export type PublishingSetupCheckKey =
  | "mcp_identity"
  | "azure_resource_access"
  | "azure_app_settings"
  | "entra_redirect_uri"
  | "github_federated_credential"
  | "github_actions_secrets"
  | "github_workflow_file"
  | "github_workflow_dispatch";

export type PublishingSetupCheckResult = {
  checkKey: PublishingSetupCheckKey;
  status: PublishSetupCheckStatus;
  message: string;
  metadata: Record<string, unknown>;
};

export function getEffectivePublishingSetupStatus({
  publishStatus,
  publishingSetupStatus,
}: {
  publishStatus?: string | null;
  publishingSetupStatus?: PublishingSetupStatus | string | null;
}): PublishingSetupStatus {
  const status = (publishingSetupStatus ?? "NOT_CHECKED") as PublishingSetupStatus;

  if (publishStatus === "SUCCEEDED" && status === "NOT_CHECKED") {
    return "READY";
  }

  return status;
}

export type PublishingSetupErrorClassification = {
  setupStatus: Extract<PublishingSetupStatus, "NEEDS_REPAIR" | "BLOCKED">;
  summary: string;
  operatorDetail: string;
  providerRequestId: string | null;
};

type ClassificationInput = {
  step: PublishingSetupCheckKey;
  error: unknown;
  repairWasReplacingPortalManagedCredential?: boolean;
};

const STALE_CREDENTIAL_SUMMARY =
  "Publishing credentials are out of date and need to be refreshed.";
const STALE_CREDENTIAL_DETAIL =
  "Update the portal's configured Azure and Entra credential values if needed, then run Repair Publishing Setup.";
const GRAPH_PERMISSION_SUMMARY =
  "Microsoft Graph permission is missing for Entra publishing setup.";
const GRAPH_PERMISSION_DETAIL =
  "Grant the portal runtime identity permission to update the shared app registration redirect URIs, then run Repair Publishing Setup.";
const AZURE_PERMISSION_SUMMARY =
  "Azure permission is missing for publishing setup.";
const AZURE_PERMISSION_DETAIL =
  "Grant the portal runtime identity Contributor, Key Vault Secrets Officer, and the constrained Role Based Access Control Administrator role (allowing Key Vault Secrets User and Website Contributor) on the publish resource group, then run Repair Publishing Setup.";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function parseGraphErrorPayload(message: string) {
  const jsonStart = message.indexOf("{");

  if (jsonStart === -1) {
    return null;
  }

  try {
    return JSON.parse(message.slice(jsonStart)) as {
      error?: {
        code?: string;
        innerError?: {
          "request-id"?: string;
          requestId?: string;
        };
      };
    };
  } catch {
    return null;
  }
}

function getProviderRequestId(payload: ReturnType<typeof parseGraphErrorPayload>) {
  return (
    payload?.error?.innerError?.["request-id"] ??
    payload?.error?.innerError?.requestId ??
    null
  );
}

function isAzurePublishingForbidden(message: string) {
  return message.includes("Azure ARM request failed: 403") || message.includes("Azure Key Vault request failed: 403");
}

function isGraphAuthorizationDenied(message: string) {
  const payload = parseGraphErrorPayload(message);

  return (
    message.includes("Microsoft Graph request failed: 403") &&
    (message.includes("Authorization_RequestDenied") ||
      payload?.error?.code === "Authorization_RequestDenied")
  );
}

export function classifyPublishingSetupError({
  step,
  error,
  repairWasReplacingPortalManagedCredential = false,
}: ClassificationInput): PublishingSetupErrorClassification {
  const message = errorMessage(error);
  if (step === "mcp_identity" && error instanceof McpSetupRequired) {
    if (error.failureCode === "MCP_OWNER_ENROLLMENT_ACTION_REQUIRED") return {
      setupStatus: "BLOCKED",
      summary: "Owner access could not be verified. Retry publishing setup in a few minutes.",
      operatorDetail: "Check the isolated enrollment worker, the registered owner and any unexpected Entra assignments.",
      providerRequestId: null,
    };
    if (error.failureCode === "MCP_SERVICE_PRINCIPAL_HTTP_403") return {
      setupStatus: "BLOCKED",
      summary: "Microsoft Entra denied enterprise application setup. Contact IT with the support reference.",
      operatorDetail: "Check the Graph request ID in MCP identity logs. Verify the server registration and provision its enterprise application with assignment required before enrolling the approved client.",
      providerRequestId: null,
    };
    if (error.failureCode === "MCP_CLIENT_ENROLLMENT_REQUIRED") return {
      setupStatus: "BLOCKED",
      summary: "An administrator must verify MCP access and enroll the approved client before publishing.",
      operatorDetail: "Verify assignment is required, confirm intended users, and check approved client preauthorization for this server's mcp.access scope. Then repair publishing setup.",
      providerRequestId: null,
    };
  }
  if (step === "mcp_identity") return { setupStatus: "BLOCKED", summary: "MCP identity setup requires operator action.", operatorDetail: "Review the per-server registration, client enrollment, guest admission, and approved pilot configuration. Do not change the shared browser-login application.", providerRequestId: null };
  const graphPayload = parseGraphErrorPayload(message);

  if (isGraphAuthorizationDenied(message)) {
    if (
      repairWasReplacingPortalManagedCredential ||
      step === "github_federated_credential" ||
      step === "github_actions_secrets"
    ) {
      return {
        setupStatus: "NEEDS_REPAIR",
        summary: STALE_CREDENTIAL_SUMMARY,
        operatorDetail: STALE_CREDENTIAL_DETAIL,
        providerRequestId: getProviderRequestId(graphPayload),
      };
    }

    return {
      setupStatus: "BLOCKED",
      summary: GRAPH_PERMISSION_SUMMARY,
      operatorDetail: GRAPH_PERMISSION_DETAIL,
      providerRequestId: getProviderRequestId(graphPayload),
    };
  }

  if (isAzurePublishingForbidden(message)) {
    return {
      setupStatus: "BLOCKED",
      summary: AZURE_PERMISSION_SUMMARY,
      operatorDetail: AZURE_PERMISSION_DETAIL,
      providerRequestId: null,
    };
  }

  return {
    setupStatus: "NEEDS_REPAIR",
    summary: "Publishing setup needs to be repaired.",
    operatorDetail:
      "Run Repair Publishing Setup to refresh Azure, Entra, and GitHub publishing prerequisites.",
    providerRequestId: null,
  };
}

export function summarizePublishingSetupChecks(
  checks: PublishingSetupCheckResult[],
): {
  setupStatus: Extract<
    PublishingSetupStatus,
    "READY" | "NEEDS_REPAIR" | "BLOCKED"
  >;
  errorSummary: string | null;
} {
  const failed = checks.filter((check) => check.status === "FAIL");
  const blocked = failed.find((check) => check.metadata.repairable === false);

  if (blocked) {
    return {
      setupStatus: "BLOCKED",
      errorSummary: blocked.message,
    };
  }

  if (failed.length > 0 || checks.some((check) => check.status === "UNKNOWN")) {
    return {
      setupStatus: "NEEDS_REPAIR",
      errorSummary:
        failed[0]?.message ??
        checks.find((check) => check.status === "UNKNOWN")?.message ??
        "Publishing setup needs to be repaired.",
    };
  }

  return {
    setupStatus: "READY",
    errorSummary: null,
  };
}
