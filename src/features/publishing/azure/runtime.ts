import {
  AZURE_DEPLOY_WORKFLOW_PATH,
  enablePushTriggerForAzureWorkflow,
  supportsReviewedCommitCheckout,
  supportsDispatchCorrelation,
} from "../workflow-triggers";
import type { createGitHubAppClient } from "@/features/repositories/github-app";
import type { PrismaClient } from "@prisma/client";
import { assertImportedLoginReviewForFirstPublish, needsImportedLoginReview } from "@/features/repository-imports/login-review";

import type {
  DeployRepositoryOptions,
  DeploymentRun,
  ProvisionedPublishTarget,
  ProvisionInfrastructureOptions,
  PublishRuntime,
  VerificationResult,
} from "../run-publish-attempt";
import { getTemplateBySlug } from "@/features/templates/catalog";
import type {
  DatabaseProvider,
  PortalTemplate,
} from "@/features/templates/types";
import type { AzurePublishConfig } from "./config";
import { buildPublishResourceTags, resolvePublishTargetNames, withPersistedAzureScope, type StablePublishIdentity, type PersistedAzureScope } from "./naming";
import { verifyPublishedUrl as defaultVerifyPublishedUrl } from "./verify-deployment";
import { provisionAzureTarget, type ProvisioningDeps } from "./provision";
import {
  buildGitHubFederatedCredentialSubject,
  type GitHubOidcRepositoryIdentity,
} from "../github-oidc";
import { verifyMcpDeployment } from "@/features/mcp-servers/verify-deployment";

type RuntimeDeps = ProvisioningDeps & {
  verifyMcpDeployment?: typeof verifyMcpDeployment;
  assertImportedLoginReviewForFirstPublish?: typeof assertImportedLoginReviewForFirstPublish;
  prisma: Pick<PrismaClient, "appRequest" | "appEnvironmentVariable">;
  workflowRunPollAttempts?: number;
  workflowRunPollIntervalMs?: number;
  workflowCompletionPollAttempts?: number;
  workflowCompletionPollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  verifyPublishedUrl?: typeof defaultVerifyPublishedUrl;
  arm: ProvisioningDeps["arm"] & {
    getUserAssignedIdentity(input: {
      resourceGroup: string;
      name: string;
    }): Promise<
      | { exists: false }
      | { exists: true; clientId: string; principalId: string }
    >;
    ensureFederatedIdentityCredential(input: {
      appRequestId: string;
      resourceGroup: string;
      identityName: string;
      name: string;
      subject: string;
    }): Promise<void>;
  };
  graph: {
    ensureRedirectUri(input: {
      authorizeMutation?: () => Promise<void>;
      applicationObjectId: string;
      redirectUri: string;
    }): Promise<void>;
  };
  github: Pick<
    ReturnType<typeof createGitHubAppClient>,
    "readRepositoryTextFiles" | "getBranchHead" | "commitFiles"
  > & {
    getRepositoryOidcIdentity(input: {
      owner: string;
      name: string;
    }): Promise<GitHubOidcRepositoryIdentity>;
    setActionsSecret(input: {
      owner: string;
      name: string;
      secretName: string;
      secretValue: string;
    }): Promise<void>;
    dispatchWorkflow(input: {
      owner: string;
      name: string;
      workflowFileName: string;
      ref: string;
      inputs?: Record<string, string>;
    }): Promise<{ id: string; url: string } | void>;
    getLatestWorkflowRun(input: {
      attemptId: string;
      owner: string;
      name: string;
      workflowFileName: string;
      branch: string;
    }): Promise<{ id: string; url: string }>;
    getWorkflowRun(input: {
      owner: string;
      name: string;
      runId: string;
    }): Promise<{
      status: string;
      conclusion: string | null;
      url: string;
    }>;
  };
};

type PublishableAppRequest = StablePublishIdentity & PersistedAzureScope & {
  sourceOfTruth: string;
  lastPublishedAt: Date | null;
  publishedAt: Date | null;
  deploymentTriggerMode: "PUSH_TO_DEPLOY" | "PORTAL_DISPATCH";
  id: string;
  appName: string;
  userId: string;
  supportReference: string;
  repositoryOwner: string;
  repositoryName: string;
  repositoryDefaultBranch: string;
  repositoryStatus: "READY";
  primaryPublishUrl: string | null;
  azureKeyVaultName: string | null;
  azureKeyVaultUri: string | null;
  user: {
    githubUsername: string | null;
    displayName: string;
    email: string;
  };
  template: { slug: string };
  submittedConfig: unknown;
};

type SelectedAppServiceRuntime = {
  framework?: string;
  azureRuntimeStack: string;
  startupCommand: string;
};

const WORKFLOW_FILE_NAME = "deploy-azure-app-service.yml";
const STARTUP_COMMAND = "npm start";
const NEXT_ENTRA_CALLBACK_PATH = "/api/auth/callback/microsoft-entra-id";
const FASTAPI_ENTRA_CALLBACK_PATH = "/auth/callback";
const IMPORTED_WEB_APP_TEMPLATE_SLUG = "imported-web-app";
const DEFAULT_WORKFLOW_RUN_POLL_ATTEMPTS = 60;
const DEFAULT_WORKFLOW_RUN_POLL_INTERVAL_MS = 2000;
const DEFAULT_WORKFLOW_COMPLETION_POLL_ATTEMPTS = 30;
const DEFAULT_WORKFLOW_COMPLETION_POLL_INTERVAL_MS = 10_000;

async function loadPublishableRequest(
  deps: RuntimeDeps,
  appRequestId: string,
): Promise<PublishableAppRequest> {
  const appRequest = await deps.prisma.appRequest.findUnique({
    where: { id: appRequestId },
    include: { template: true, user: true },
  });

  if (
    !appRequest?.repositoryOwner ||
    !appRequest.repositoryName ||
    !appRequest.repositoryDefaultBranch ||
    appRequest.repositoryStatus !== "READY"
  ) {
    throw new Error("Managed repository is not ready for Azure publishing.");
  }

  return {
    sourceOfTruth: appRequest.sourceOfTruth,
    lastPublishedAt: appRequest.lastPublishedAt,
    publishedAt: appRequest.publishedAt,
    deploymentTriggerMode: appRequest.deploymentTriggerMode,
    id: appRequest.id,
    appName: appRequest.appName,
    infrastructureName: appRequest.infrastructureName,
    azureNameSuffix: appRequest.azureNameSuffix,
    azureResourceGroup: appRequest.azureResourceGroup,
    azureAppServicePlan: appRequest.azureAppServicePlan,
    azurePostgresServer: appRequest.azurePostgresServer,
    azureWebAppName: appRequest.azureWebAppName,
    azureDatabaseName: appRequest.azureDatabaseName,
    azureManagedIdentityName: appRequest.azureManagedIdentityName,
    azureDefaultHostName: appRequest.azureDefaultHostName,
    userId: appRequest.userId,
    supportReference: appRequest.supportReference,
    repositoryOwner: appRequest.repositoryOwner,
    repositoryName: appRequest.repositoryName,
    repositoryDefaultBranch: appRequest.repositoryDefaultBranch,
    repositoryStatus: appRequest.repositoryStatus,
    primaryPublishUrl: appRequest.primaryPublishUrl,
    publishUrl: appRequest.publishUrl,
    azureKeyVaultName: appRequest.azureKeyVaultName ?? null,
    azureKeyVaultUri: appRequest.azureKeyVaultUri ?? null,
    user: {
      githubUsername: appRequest.user.githubUsername,
      displayName: appRequest.user.displayName,
      email: appRequest.user.email,
    },
    template: { slug: appRequest.template.slug },
    submittedConfig: appRequest.submittedConfig,
  };
}

function resolvePublishTemplate(
  appRequest: PublishableAppRequest,
): PortalTemplate | null {
  return getTemplateBySlug(appRequest.template.slug);
}

function isImportedAppRequest(appRequest: PublishableAppRequest) {
  return appRequest.template.slug === IMPORTED_WEB_APP_TEMPLATE_SLUG;
}

function requirePublishTemplate(
  appRequest: PublishableAppRequest,
): PortalTemplate {
  const template = resolvePublishTemplate(appRequest);

  if (template) {
    return template;
  }

  throw new Error(
    `Template "${appRequest.template.slug}" is not configured for Azure publishing.`,
  );
}

function submittedConfigObject(
  appRequest: PublishableAppRequest,
): Record<string, unknown> | null {
  if (
    !appRequest.submittedConfig ||
    typeof appRequest.submittedConfig !== "object" ||
    Array.isArray(appRequest.submittedConfig)
  ) {
    return null;
  }

  return appRequest.submittedConfig as Record<string, unknown>;
}

function selectedDatabaseProvider(
  appRequest: PublishableAppRequest,
): DatabaseProvider {
  const value = submittedConfigObject(appRequest)?.databaseProvider;

  if (value === "postgresql" || value === "none") {
    return value;
  }

  return (
    (isImportedAppRequest(appRequest)
      ? null
      : requirePublishTemplate(appRequest)
    )?.features.database.defaultProvider ?? "postgresql"
  );
}

function selectedEntraLogin(appRequest: PublishableAppRequest): boolean {
  if (appRequest.template.slug === "mcp-server") return false;
  const value = submittedConfigObject(appRequest)?.entraLogin;

  if (typeof value === "boolean") {
    return value;
  }

  return (
    (isImportedAppRequest(appRequest)
      ? null
      : requirePublishTemplate(appRequest)
    )?.features.entraLogin.defaultEnabled ?? true
  );
}

function importedRuntimeFromSubmittedConfig(appRequest: PublishableAppRequest) {
  if (!isImportedAppRequest(appRequest)) {
    return null;
  }

  const runtime = submittedConfigObject(appRequest)?.importRuntime;

  if (
    runtime &&
    typeof runtime === "object" &&
    !Array.isArray(runtime) &&
    "azureRuntimeStack" in runtime &&
    "startupCommand" in runtime &&
    typeof runtime.azureRuntimeStack === "string" &&
    typeof runtime.startupCommand === "string"
  ) {
    return {
      framework:
        "framework" in runtime && typeof runtime.framework === "string"
          ? runtime.framework
          : undefined,
      azureRuntimeStack: runtime.azureRuntimeStack,
      startupCommand: runtime.startupCommand,
    };
  }

  return null;
}

function selectedAppServiceRuntime(
  appRequest: PublishableAppRequest,
  config: AzurePublishConfig,
): SelectedAppServiceRuntime {
  return (
    importedRuntimeFromSubmittedConfig(appRequest) ??
    (isImportedAppRequest(appRequest)
      ? null
      : requirePublishTemplate(appRequest)
    )?.appServiceRuntime ?? {
      azureRuntimeStack: config.runtimeStack,
      startupCommand: STARTUP_COMMAND,
    }
  );
}

function selectedEntraCallbackPath(
  appRequest: PublishableAppRequest,
  config: AzurePublishConfig,
) {
  return selectedAppServiceRuntime(appRequest, config).framework === "fastapi"
    ? FASTAPI_ENTRA_CALLBACK_PATH
    : NEXT_ENTRA_CALLBACK_PATH;
}

function ownerUsername(appRequest: PublishableAppRequest) {
  return (
    appRequest.user.githubUsername ??
    appRequest.user.displayName ??
    appRequest.user.email
  );
}

function isEmptyWorkflowRunError(error: unknown) {
  return (
    error instanceof Error &&
    error.message.includes("No GitHub workflow runs found")
  );
}

async function defaultSleep(ms: number) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// A secret PUT replaces the same managed value. Never retry workflow dispatch.
export async function writeManagedSecret(write:()=>Promise<void>, sleep=defaultSleep) {
  try { await write(); }
  catch(error) {
    const status=Number(error && typeof error==="object" && "status" in error ? error.status : 0);
    if(![502,503,504].includes(status)) throw error;
    await sleep(750);
    await write();
  }
}

export function createAzurePublishRuntime(deps: RuntimeDeps): PublishRuntime {
  let mcpAppId: string | null = null;
  let lastDeploymentRun:
    | {
        owner: string;
        name: string;
        runId: string;
        firstPublish?: { appId: string; branch: string; commitSha: string; authorize?: () => Promise<void> };
      }
    | null = null;

  function workflowRunPollingConfig() {
    return {
      attempts: deps.workflowRunPollAttempts ?? DEFAULT_WORKFLOW_RUN_POLL_ATTEMPTS,
      intervalMs:
        deps.workflowRunPollIntervalMs ?? DEFAULT_WORKFLOW_RUN_POLL_INTERVAL_MS,
      sleep: deps.sleep ?? defaultSleep,
    };
  }

  function workflowCompletionPollingConfig() {
    return {
      attempts:
        deps.workflowCompletionPollAttempts ??
        DEFAULT_WORKFLOW_COMPLETION_POLL_ATTEMPTS,
      intervalMs:
        deps.workflowCompletionPollIntervalMs ??
        DEFAULT_WORKFLOW_COMPLETION_POLL_INTERVAL_MS,
      sleep: deps.sleep ?? defaultSleep,
    };
  }

  async function waitForDispatchedRun(input: {
    owner: string; name: string; workflowFileName: string; branch: string; attemptId: string;
  }) {
    const { attempts, intervalMs, sleep } = workflowRunPollingConfig();
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await deps.github.getLatestWorkflowRun(input);
      } catch (error) {
        if (!isEmptyWorkflowRunError(error) || attempt === attempts - 1) throw error;
        await sleep(intervalMs);
      }
    }
    throw new Error("GitHub did not return a matching dispatch.");
  }

  async function waitForSuccessfulWorkflowRun(input: {
    owner: string;
    name: string;
    runId: string;
  }) {
    const { attempts, intervalMs, sleep } = workflowCompletionPollingConfig();

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const run = await deps.github.getWorkflowRun(input);

      if (run.status !== "completed") {
        if (attempt < attempts - 1) {
          await sleep(intervalMs);
          continue;
        }

        throw new Error(
          `Deployment workflow did not complete in time. Run id: ${input.runId}`,
        );
      }

      if (run.conclusion === "success") {
        return;
      }

      throw new Error(`Deployment workflow failed. See ${run.url}`);
    }

    throw new Error(
      `Deployment workflow did not complete in time. Run id: ${input.runId}`,
    );
  }

  return {
    async provisionInfrastructure(
      appRequestId: string,
      options?: ProvisionInfrastructureOptions,
    ): Promise<ProvisionedPublishTarget> {
      const appRequest = await loadPublishableRequest(deps, appRequestId);
      const config = withPersistedAzureScope(deps.config, appRequest);
      const appServiceRuntime = selectedAppServiceRuntime(
        appRequest,
        config,
      );
      const tags = buildPublishResourceTags({
        requestId: appRequest.id,
        appName: appRequest.appName,
        templateSlug: appRequest.template.slug,
        repositoryOwner: appRequest.repositoryOwner,
        repositoryName: appRequest.repositoryName,
        ownerUserId: appRequest.userId,
        ownerUsername: ownerUsername(appRequest),
        supportReference: appRequest.supportReference,
      });

      const entraLogin = selectedEntraLogin(appRequest);
      const target = await provisionAzureTarget({
        deps: { ...deps, config },
        appRequest,
        runtime: appServiceRuntime,
        tags,
        entraLogin,
        databaseProvider: selectedDatabaseProvider(appRequest),
        ...options,
        onTargetCreated: options?.onTargetCreated ?? (async data => {
          await options?.authorizeProviderMutation?.();
          await deps.prisma.appRequest.update({ where: { id: appRequestId }, data });
        }),
      });

      if (entraLogin) {
        await options?.authorizeProviderMutation?.();
        await deps.graph.ensureRedirectUri({
          applicationObjectId: config.entraAppObjectId,
          ...(options?.authorizeProviderMutation ? { authorizeMutation: options.authorizeProviderMutation } : {}),
          redirectUri: `${target.primaryPublishUrl}${selectedEntraCallbackPath(appRequest, config)}`,
        });
      }
      return target;
    },
    async deployRepository(
      appRequestId: string,
      options?: DeployRepositoryOptions,
    ): Promise<DeploymentRun> {
      const appRequest = await loadPublishableRequest(deps, appRequestId);
      const config = withPersistedAzureScope(deps.config, appRequest);
      mcpAppId = appRequest.template.slug === "mcp-server" ? appRequest.id : null;
      const names = resolvePublishTargetNames(appRequest);
      const owner = appRequest.repositoryOwner;
      const name = appRequest.repositoryName;
      const branch = appRequest.repositoryDefaultBranch;

      const reviewedCommit = needsImportedLoginReview(appRequest)
        ? await (deps.assertImportedLoginReviewForFirstPublish ?? assertImportedLoginReviewForFirstPublish)(appRequestId)
        : null;
      let dispatchWorkflow: string | undefined;
      if (reviewedCommit) {
        const head = await deps.github.getBranchHead({ owner, name, branch });
        if (head.sha !== reviewedCommit) throw new Error("The app code changed after sign-in review. Review its current commit before publishing.");
        const files = await deps.github.readRepositoryTextFiles({ owner, name, ref: head.sha, paths: [AZURE_DEPLOY_WORKFLOW_PATH] });
        const workflow = files[AZURE_DEPLOY_WORKFLOW_PATH] ?? "";
        dispatchWorkflow = workflow;
        if (!supportsReviewedCommitCheckout(workflow, true)) {
          throw new Error("Update this app's publishing preparation to support the reviewed commit before its first publish.");
        }
      }

      options?.onSetupStep?.("github_federated_credential");
      const oidcIdentity = await deps.github.getRepositoryOidcIdentity({
        owner,
        name,
      });
      await options?.authorizeProviderMutation?.();
      await deps.arm.ensureFederatedIdentityCredential({
        appRequestId,
        resourceGroup: config.resourceGroup,
        identityName: names.managedIdentityName,
        name: names.federatedCredentialName,
        subject: buildGitHubFederatedCredentialSubject({
          identity: oidcIdentity,
          branch,
        }),
      });
      const deployIdentity = await deps.arm.getUserAssignedIdentity({
        resourceGroup: config.resourceGroup,
        name: names.managedIdentityName,
      });

      if (!deployIdentity.exists) {
        throw new Error(
          `Deployment identity ${names.managedIdentityName} is missing. Run Repair Publishing Setup.`,
        );
      }

      options?.onSetupStep?.("github_actions_secrets");
      const managedSecrets = {
        AZURE_CLIENT_ID: deployIdentity.clientId,
        AZURE_TENANT_ID: config.azureTenantId,
        AZURE_SUBSCRIPTION_ID: config.azureSubscriptionId,
        AZURE_WEBAPP_NAME: names.webAppName,
      };
      for (const [secretName, secretValue] of Object.entries(managedSecrets)) {
        await writeManagedSecret(async()=>{
          await options?.authorizeProviderMutation?.();
          await deps.github.setActionsSecret({owner,name,secretName,secretValue});
        }, deps.sleep);
      }

      // Stage generated workflows until the user explicitly requests first publish.
      // Skipping CI on this commit avoids a push run racing the manual dispatch.
      const currentRequest = await deps.prisma.appRequest.findUnique({
        where: { id: appRequestId },
        select: { deploymentTriggerMode: true },
      });
      if (currentRequest?.deploymentTriggerMode === "PUSH_TO_DEPLOY" && !reviewedCommit) {
        const head = await deps.github.getBranchHead({ owner, name, branch });
        const files = await deps.github.readRepositoryTextFiles({
          owner,
          name,
          ref: head.sha,
          paths: [AZURE_DEPLOY_WORKFLOW_PATH],
        });
        const workflow = files[AZURE_DEPLOY_WORKFLOW_PATH];
        if (!workflow) {
          throw new Error("Deployment workflow was not found in the managed repository.");
        }
        const patched = enablePushTriggerForAzureWorkflow(workflow, branch);
        dispatchWorkflow = patched.content;
        if (patched.changed) {
          await options?.authorizeProviderMutation?.();
          await deps.github.commitFiles({
            owner,
            name,
            branch,
            expectedHeadSha: head.sha,
            message: "Enable push-to-deploy [skip ci]",
            files: { [AZURE_DEPLOY_WORKFLOW_PATH]: patched.content },
          });
        }
      }

      // Existing workflows may lack the optional input. They can still use
      // GitHub's exact dispatch response, never an unrelated latest run.
      if (options?.attemptId && dispatchWorkflow === undefined) {
        const head = await deps.github.getBranchHead({ owner, name, branch });
        const files = await deps.github.readRepositoryTextFiles({ owner, name, ref: head.sha, paths: [AZURE_DEPLOY_WORKFLOW_PATH] });
        dispatchWorkflow = files[AZURE_DEPLOY_WORKFLOW_PATH];
      }
      const attemptId = supportsDispatchCorrelation(dispatchWorkflow ?? "") ? options?.attemptId : undefined;
      const inputs = {
        ...(attemptId ? { cu_launch_attempt_id: attemptId } : {}),
        ...(reviewedCommit ? { cu_launch_commit_sha: reviewedCommit } : {}),
      };
      await options?.authorizeProviderMutation?.();
      if (reviewedCommit && (await deps.github.getBranchHead({ owner, name, branch })).sha !== reviewedCommit) {
        throw new Error("The app code changed after sign-in review. Review its current commit before publishing.");
      }
      await options?.onWorkflowDispatching?.(reviewedCommit ?? "github.sha");
      const dispatchedRun = await deps.github.dispatchWorkflow({
        owner, name, workflowFileName: WORKFLOW_FILE_NAME, ref: branch,
        ...(Object.keys(inputs).length ? { inputs } : {}),
      });
      options?.onWorkflowDispatched?.();
      if (!dispatchedRun && !attemptId) throw new Error("GitHub accepted the deployment without a run ID. Administrator review is required.");
      const run = dispatchedRun || await waitForDispatchedRun({
        owner, name, workflowFileName: WORKFLOW_FILE_NAME, branch, attemptId: attemptId!,
      });
      lastDeploymentRun = { owner, name, runId: run.id, ...(reviewedCommit ? { firstPublish: { appId: appRequestId, branch, commitSha: reviewedCommit, authorize: options?.authorizeProviderMutation } } : {}) };

      const deployment = {
        publishUrl: appRequest.primaryPublishUrl ?? names.primaryPublishUrl,
        githubWorkflowRunId: run.id,
        githubWorkflowRunUrl: run.url,
      };
      // Save correlation before returning to the orchestrator or waiting for
      // workflow completion, so recovery can inspect this exact accepted run.
      await options?.onWorkflowRunIdentified?.(deployment);
      return deployment;
    },
    async verifyDeployment(publishUrl: string): Promise<VerificationResult> {
      if (!lastDeploymentRun) {
        throw new Error(
          "Deployment verification requires a deployment workflow run.",
        );
      }

      await waitForSuccessfulWorkflowRun(lastDeploymentRun);
      if (mcpAppId) return (deps.verifyMcpDeployment ?? verifyMcpDeployment)(mcpAppId, publishUrl);

      const verifyPublishedUrl =
        deps.verifyPublishedUrl ?? defaultVerifyPublishedUrl;

      const verification = await verifyPublishedUrl(publishUrl);
      const initial = lastDeploymentRun.firstPublish;
      if (initial) {
        try {
          const current = await deps.prisma.appRequest.findUnique({ where: { id: initial.appId }, select: { deploymentTriggerMode: true } });
          if (current?.deploymentTriggerMode === "PUSH_TO_DEPLOY") {
            const target = { owner: lastDeploymentRun.owner, name: lastDeploymentRun.name, branch: initial.branch };
            const head = await deps.github.getBranchHead(target);
            if (head.sha !== initial.commitSha) throw new Error("App code changed during the first publish.");
            const files = await deps.github.readRepositoryTextFiles({ owner: target.owner, name: target.name, ref: head.sha, paths: [AZURE_DEPLOY_WORKFLOW_PATH] });
            const patched = enablePushTriggerForAzureWorkflow(files[AZURE_DEPLOY_WORKFLOW_PATH] ?? "", initial.branch);
            if (patched.changed) {
              await initial.authorize?.();
              // Re-read the saved preference at the mutation boundary.
              const latest = await deps.prisma.appRequest.findUnique({ where: { id: initial.appId }, select: { deploymentTriggerMode: true } });
              if (latest?.deploymentTriggerMode === "PUSH_TO_DEPLOY") await deps.github.commitFiles({ ...target, expectedHeadSha: head.sha, message: "Enable push-to-deploy after verified first publish [skip ci]", files: { [AZURE_DEPLOY_WORKFLOW_PATH]: patched.content } });
            }
          }
        } catch {
          verification.warningSummary = [verification.warningSummary, "The reviewed app was published, but automatic updates could not be enabled. After checking the app code, disable and re-enable auto-deploy in app details."].filter(Boolean).join(" ");
        }
      }
      return verification;
    },
  };
}
