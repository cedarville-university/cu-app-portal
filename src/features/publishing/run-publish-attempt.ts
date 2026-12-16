import { completePublish, PublishObservationSuperseded } from "./complete-publish";
import { McpProbeFailure, type McpProbeEvidence } from "@/features/mcp-servers/verify-deployment";
import { DispatchRejected } from "./dispatch";
import { createKeyVaultClient } from "./azure/key-vault-client";
import type { Prisma } from "@prisma/client";
import { persistPublishProgress, PublishClaimLostError, type PublishWorkerClaim } from "./worker-lease";
import { DefaultAzureCredential } from "@azure/identity";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { createGitHubAppClient } from "@/features/repositories/github-app";
import { loadGitHubAppConfig } from "@/features/repositories/config";
import { prisma } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { createAzureArmClient } from "./azure/arm-client";
import { loadAzurePublishConfig } from "./azure/config";
import { createMicrosoftGraphClient } from "./azure/graph-client";
import { createAzurePublishRuntime } from "./azure/runtime";
import {
  classifyPublishingSetupError,
  type PublishingSetupCheckKey,
} from "./setup/status";

export type ProvisionedPublishTarget = {
  azureResourceGroup: string;
  azureAppServicePlan: string;
  azureWebAppName: string;
  azurePostgresServer: string;
  azureDatabaseName: string | null;
  azureKeyVaultName: string | null;
  azureKeyVaultUri: string | null;
  azureManagedIdentityName: string;
  azureManagedIdentityClientId: string;
  azureDefaultHostName: string;
  primaryPublishUrl: string;
};

export type DeploymentRun = {
  publishUrl: string;
  githubWorkflowRunId: string;
  githubWorkflowRunUrl: string;
};

export type AuthorizeProviderMutation = () => Promise<void>;

export type ProvisionInfrastructureOptions = {
  authorizeProviderMutation?: AuthorizeProviderMutation;
  onTargetCreated?: (target: Partial<ProvisionedPublishTarget>) => Promise<void>;
  onSetupStep?: (step: PublishingSetupCheckKey) => void;
};

export type DeployRepositoryOptions = {
  authorizeProviderMutation?: AuthorizeProviderMutation;
  onSetupStep?: (step: PublishingSetupCheckKey) => void;
  onWorkflowDispatched?: () => void;
  onWorkflowRunIdentified?: (deployment: DeploymentRun) => Promise<void>;
  attemptId?: string;
  onWorkflowDispatching?: (checkoutRef?: string) => Promise<void>;
};

export type VerificationResult = {
  verifiedAt: Date;
  mcpProbe?: McpProbeEvidence;
  warningSummary?: string;
};

export type PublishRuntime = {
  provisionInfrastructure: (
    appRequestId: string,
    options?: ProvisionInfrastructureOptions,
  ) => Promise<ProvisionedPublishTarget>;
  deployRepository: (
    appRequestId: string,
    options?: DeployRepositoryOptions,
  ) => Promise<DeploymentRun>;
  verifyDeployment: (publishUrl: string) => Promise<VerificationResult>;
};

function createAzureTokenProvider(scope: string) {
  const credential = new DefaultAzureCredential();

  return async () => {
    const token = await credential.getToken(scope);

    if (!token?.token) {
      throw new Error(`Azure token was not available for scope ${scope}.`);
    }

    return token.token;
  };
}

function createDefaultRuntime() {
  const config = loadAzurePublishConfig();
  const githubConfig = loadGitHubAppConfig();
  const installationId =
    githubConfig.installationIdsByOrg[githubConfig.defaultOrg];

  if (!installationId) {
    throw new Error(
      `No GitHub App installation is configured for org "${githubConfig.defaultOrg}".`,
    );
  }

  return createAzurePublishRuntime({
    config,
    prisma,
    arm: createAzureArmClient({
      subscriptionId: config.azureSubscriptionId,
      tokenProvider: createAzureTokenProvider(
        "https://management.azure.com/.default",
      ),
    }),
    createKeyVaultClient: (vaultUri) =>
      createKeyVaultClient({
        vaultUri,
        tokenProvider: createAzureTokenProvider("https://vault.azure.net/.default"),
      }),
    graph: createMicrosoftGraphClient({
      tokenProvider: createAzureTokenProvider(
        "https://graph.microsoft.com/.default",
      ),
    }),
    github: createGitHubAppClient({
      appId: githubConfig.appId,
      privateKey: githubConfig.privateKey,
      installationId,
    }),
  });
}

function logPublishWorker(event: string, details: Record<string, unknown>) {
  console.info("[publish-worker]", event, details);
}

const PUBLISH_AUTHORIZATION_FAILURE_SUMMARY =
  "Publishing stopped because app access could not be confirmed.";
const POST_DISPATCH_FAILURE_SUMMARY =
  "Publishing failed after deployment started. Try again or share the support reference with the portal support team.";

class PublishAuthorizationError extends Error {
  constructor() {
    super(PUBLISH_AUTHORIZATION_FAILURE_SUMMARY);
    this.name = "PublishAuthorizationError";
  }
}

function guardedAuthorization(
  authorizeProviderMutation?: AuthorizeProviderMutation,
): AuthorizeProviderMutation | undefined {
  if (!authorizeProviderMutation) {
    return undefined;
  }

  return async () => {
    try {
      await authorizeProviderMutation();
    } catch (error) {
      if (error instanceof PublishClaimLostError) throw error;
      throw new PublishAuthorizationError();
    }
  };
}

export async function runPublishAttempt(
  attemptId: string,
  runtime?: PublishRuntime,
  authorizeProviderMutation?: AuthorizeProviderMutation,
  workerClaim?: PublishWorkerClaim,
) {
  const attempt = await prisma.publishAttempt.findUnique({
    where: { id: attemptId },
    include: {
      appRequest: true,
    },
  });

  if (!attempt) {
    throw new Error(`Publish attempt "${attemptId}" was not found.`);
  }

  const persist = async (
    attemptData: Prisma.PublishAttemptUpdateManyMutationInput,
    appData?: Prisma.AppRequestUpdateManyMutationInput,
  ) => {
    if (workerClaim) {
      await persistPublishProgress(workerClaim, attempt.appRequestId, attemptData, appData);
    } else {
      await prisma.publishAttempt.update({ where: { id: attemptId }, data: attemptData });
      if (appData) await prisma.appRequest.update({ where: { id: attempt.appRequestId }, data: appData });
    }
  };

  await persist(
    { status: "RUNNING", stage: "PROVISIONING", startedAt: attempt.startedAt ?? new Date() },
    { publishStatus: "PROVISIONING", publishErrorSummary: null },
  );

  logPublishWorker("started", {
    publishAttemptId: attemptId,
    requestId: attempt.appRequestId,
  });

  let completing = false;
  let deploymentDispatchMayHaveStarted = false;
  let currentSetupStep: PublishingSetupCheckKey = "azure_resource_access";
  const authorizeMutation = guardedAuthorization(authorizeProviderMutation);

  try {
    const effectiveRuntime = runtime ?? createDefaultRuntime();

    logPublishWorker("provisioning started", {
      publishAttemptId: attemptId,
      requestId: attempt.appRequestId,
    });

    await authorizeMutation?.();
    const publishTarget = await effectiveRuntime.provisionInfrastructure(
      attempt.appRequestId,
      { authorizeProviderMutation: authorizeMutation, onTargetCreated: async (target) => { await persist({}, target); }, onSetupStep: (step) => { currentSetupStep = step; } },
    );

    logPublishWorker("provisioning completed", {
      publishAttemptId: attemptId,
      requestId: attempt.appRequestId,
      azureResourceGroup: publishTarget.azureResourceGroup,
      azureWebAppName: publishTarget.azureWebAppName,
      primaryPublishUrl: publishTarget.primaryPublishUrl,
    });

    // A first secret save can provision a vault after the settings lock is released.
    const { azureKeyVaultName, azureKeyVaultUri, ...target } = publishTarget;
    await persist({}, { ...target, ...(azureKeyVaultName && azureKeyVaultUri ? { azureKeyVaultName, azureKeyVaultUri } : {}) });
    await persist({ stage: "DEPLOYING" }, { publishStatus: "DEPLOYING" });

    logPublishWorker("deployment started", {
      publishAttemptId: attemptId,
      requestId: attempt.appRequestId,
    });

    await authorizeMutation?.();
    const deployment = await effectiveRuntime.deployRepository(
      attempt.appRequestId,
      {
        authorizeProviderMutation: authorizeMutation,
        onSetupStep: (step) => {
          currentSetupStep = step;
        },
        attemptId,
        onWorkflowDispatching: async (dispatchCheckoutRef) => {
          await persist({ dispatchStartedAt: new Date(), dispatchCheckoutRef });
          deploymentDispatchMayHaveStarted = true;
        },
        onWorkflowDispatched: () => {
          deploymentDispatchMayHaveStarted = true;
        },
        onWorkflowRunIdentified: async (deployment) => {
          attempt.githubWorkflowRunId = deployment.githubWorkflowRunId;
          await persist({
            githubWorkflowRunId: deployment.githubWorkflowRunId,
            githubWorkflowRunUrl: deployment.githubWorkflowRunUrl,
            deploymentStartedAt: new Date(),
          });
        },
      },
    );

    deploymentDispatchMayHaveStarted = true;

    logPublishWorker("deployment completed", {
      publishAttemptId: attemptId,
      requestId: attempt.appRequestId,
      publishUrl: deployment.publishUrl,
      githubWorkflowRunId: deployment.githubWorkflowRunId,
      githubWorkflowRunUrl: deployment.githubWorkflowRunUrl,
    });

    await persist({
      githubWorkflowRunId: deployment.githubWorkflowRunId,
      githubWorkflowRunUrl: deployment.githubWorkflowRunUrl,
      deploymentStartedAt: new Date(),
    });
    attempt.githubWorkflowRunId = deployment.githubWorkflowRunId;
    await persist({ stage: "VERIFYING" });

    logPublishWorker("verification started", {
      publishAttemptId: attemptId,
      requestId: attempt.appRequestId,
      publishUrl: deployment.publishUrl,
    });

    const verification = await effectiveRuntime.verifyDeployment(
      deployment.publishUrl,
    );

    logPublishWorker("verification completed", {
      publishAttemptId: attemptId,
      requestId: attempt.appRequestId,
      verifiedAt: verification.verifiedAt,
    });

    completing = true;
    await completePublish({
      attempt: { ...attempt, appRequest: { ...attempt.appRequest, ...publishTarget } },
      claim: workerClaim, publishing: true,
      outcome: { status: "SUCCEEDED", url: deployment.publishUrl, verification },
    });

    logPublishWorker("succeeded", {
      publishAttemptId: attemptId,
      requestId: attempt.appRequestId,
      publishUrl: deployment.publishUrl,
    });

    await recordAuditEvent("PUBLISH_SUCCEEDED", {
      actorUserId: attempt.actorUserId,
      requestId: attempt.appRequestId,
      publishAttemptId: attemptId,
      publishUrl: deployment.publishUrl,
    });
  } catch (error) {
    if (completing || error instanceof PublishClaimLostError || error instanceof PublishObservationSuperseded) throw error;
    // A provider timeout can occur after GitHub accepted the dispatch. Keep the
    // durable attempt active so recovery can inspect its run rather than allow
    // another deployment to be dispatched immediately.
    if (workerClaim && deploymentDispatchMayHaveStarted && !(error instanceof DispatchRejected)) throw error;
    const authorizationFailed = error instanceof PublishAuthorizationError;
    const setupFailure = deploymentDispatchMayHaveStarted || authorizationFailed
      ? null
      : classifyPublishingSetupError({
          step: currentSetupStep,
          error,
        });
    const safeErrorSummary = error instanceof DispatchRejected
      ? "GitHub rejected the deployment request. Check the workflow and permissions before retrying."
      : authorizationFailed
      ? PUBLISH_AUTHORIZATION_FAILURE_SUMMARY
      : setupFailure
        ? `Publishing setup failed: ${setupFailure.summary}`
        : POST_DISPATCH_FAILURE_SUMMARY;
    console.error("[publish-worker]", "failed", {
      publishAttemptId: attemptId,
      requestId: attempt.appRequestId,
      errorSummary: safeErrorSummary,
    });

    await completePublish({
      attempt, claim: workerClaim, publishing: true,
      outcome: {
        status: "FAILED", reason: safeErrorSummary,
        failedProbe: error instanceof McpProbeFailure ? error.evidence : undefined,
        setup: setupFailure ? {
          publishingSetupStatus: setupFailure.setupStatus,
          publishingSetupErrorSummary: setupFailure.summary,
        } : undefined,
      },
    });

    await recordAuditEvent("PUBLISH_FAILED", {
      actorUserId: attempt.actorUserId,
      requestId: attempt.appRequestId,
      publishAttemptId: attemptId,
      error: safeErrorSummary,
    });
    if (setupFailure?.setupStatus === "NEEDS_REPAIR") {
      await safeNotifyAppEvent({
        appRequestId: attempt.appRequestId,
        eventKey: "PUBLISHING_SETUP_NEEDS_REPAIR",
      });
    }

    if (setupFailure?.setupStatus === "BLOCKED") {
      await safeNotifyAppEvent({
        appRequestId: attempt.appRequestId,
        eventKey: "PUBLISHING_SETUP_BLOCKED",
      });
    }

    throw new Error(safeErrorSummary);
  }
}
