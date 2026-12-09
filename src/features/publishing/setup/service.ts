import { DefaultAzureCredential } from "@azure/identity";
import { buildAppDirectorySettings } from "@/features/app-directory/config";
import type { Prisma, PrismaClient } from "@prisma/client";
import { maintenanceAvailableWhere } from "@/features/app-operations/state";

import { loadGitHubAppConfig } from "@/features/repositories/config";
import { createGitHubAppClient } from "@/features/repositories/github-app";
import {
  buildGitHubFederatedCredentialSubject,
  type GitHubOidcRepositoryIdentity,
} from "@/features/publishing/github-oidc";
import { getTemplateBySlug } from "@/features/templates/catalog";
import { resolveSelectedDatabaseProvider } from "./database-state";
import type { DatabaseProvider, PortalTemplate } from "@/features/templates/types";
import {
  WEBSITE_CONTRIBUTOR_ROLE_DEFINITION_ID,
  createAzureArmClient,
} from "@/features/publishing/azure/arm-client";
import {
  applyAppServiceDeploymentSettings,
  appServiceDeploymentSettings,
  forbiddenAppServiceDeploymentSettingNames,
} from "@/features/publishing/azure/app-settings";
import {
  type AzurePublishConfig,
  loadAzurePublishConfig,
} from "@/features/publishing/azure/config";
import { createMicrosoftGraphClient } from "@/features/publishing/azure/graph-client";
import {
  buildPublishResourceTags,
  resolvePublishTargetNames,
  withPersistedAzureScope,
  type StablePublishIdentity,
  type PersistedAzureScope,
} from "@/features/publishing/azure/naming";
import { prisma } from "@/lib/db";
import { ensureDefaultMcpIdentity, getMcpIdentitySettings } from "@/features/mcp-servers/default-identity";
import { createKeyVaultClient } from "@/features/publishing/azure/key-vault-client";
import { keyVaultReference } from "@/features/env-vars/settings";
import {
  configureAppSecretStore,
  managedSecretValues,
  MANAGED_SECRET_SETTING_NAMES,
  type AppSecretStoreDeps,
} from "@/features/publishing/azure/managed-secrets";
import {
  persistPublishingSetupChecks,
  replacePublishingSetupChecks,
} from "./checks";
import {
  classifyPublishingSetupError,
  summarizePublishingSetupChecks,
  type PublishingSetupCheckKey,
  type PublishingSetupCheckResult,
} from "./status";

const WORKFLOW_PATH = ".github/workflows/deploy-azure-app-service.yml";
const STARTUP_COMMAND = "npm start";
const NEXT_ENTRA_CALLBACK_PATH = "/api/auth/callback/microsoft-entra-id";
const FASTAPI_ENTRA_CALLBACK_PATH = "/auth/callback";
const IMPORTED_WEB_APP_TEMPLATE_SLUG = "imported-web-app";
const REQUIRED_PORTAL_MANAGED_SECRETS = [
  "AZURE_CLIENT_ID",
  "AZURE_TENANT_ID",
  "AZURE_SUBSCRIPTION_ID",
  "AZURE_WEBAPP_NAME",
] as const;
const REQUIRED_PORTAL_MANAGED_APP_SETTINGS = [
  "DATABASE_URL",
  "AUTH_URL",
  "NEXTAUTH_URL",
  "AUTH_SECRET",
  "AUTH_MICROSOFT_ENTRA_ID_ID",
  "AUTH_MICROSOFT_ENTRA_ID_SECRET",
  "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
  "NODE_ENV",
] as const;

type SetupDb = Pick<
  PrismaClient,
  "$transaction" | "appRequest" | "publishSetupCheck"
>;

type ClaimedRepairAttempt = {
  attemptClaimedAt: Date;
};

type RepairPublishingSetupOptions =
  ({
      statusAlreadyClaimed?: false;
      attemptClaimedAt?: never;
    }
  | {
      statusAlreadyClaimed: true;
      attemptClaimedAt: Date;
    }) & {
    authorizeProviderMutation?: () => Promise<void>;
  };

export class StalePublishingSetupRepairAttemptError extends Error {
  constructor() {
    super("This publishing setup repair attempt is no longer current.");
    this.name = "StalePublishingSetupRepairAttemptError";
  }
}

type SetupAppRequest = StablePublishIdentity & PersistedAzureScope & {
  id: string;
  appName: string;
  userId: string;
  supportReference: string;
  repositoryOwner: string | null;
  repositoryName: string | null;
  repositoryDefaultBranch: string | null;
  repositoryStatus: string;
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

export type PublishingSetupServiceDeps = {
  ensureMcpIdentity?: typeof ensureDefaultMcpIdentity;
  getMcpIdentitySettings?: typeof getMcpIdentitySettings;
  createKeyVaultClient: AppSecretStoreDeps["createKeyVaultClient"];
  config: AzurePublishConfig;
  prisma?: SetupDb;
  arm: AppSecretStoreDeps["arm"] & {
    appServicePlanId(resourceGroup: string, name: string): string;
    getAppSettings(input: {
      resourceGroup: string;
      name: string;
    }): Promise<{ exists: boolean; settings: Record<string, string> }>;
    putPostgresDatabase(input: {
      resourceGroup: string;
      serverName: string;
      databaseName: string;
      tags: Record<string, string>;
    }): Promise<void>;
    putWebApp(input: {
      resourceGroup: string;
      name: string;
      location: string;
      appServicePlanId: string;
      runtimeStack: string;
      startupCommand: string;
      tags: Record<string, string>;
    }): Promise<{ properties?: { defaultHostName?: string } }>;
    putAppSettings(input: {
      resourceGroup: string;
      name: string;
      settings: Record<string, string>;
    }): Promise<void>;
    webAppId(resourceGroup: string, name: string): string;
    putUserAssignedIdentity(input: {
      resourceGroup: string;
      name: string;
      location: string;
      tags: Record<string, string>;
    }): Promise<{ clientId: string; principalId: string }>;
    getUserAssignedIdentity(input: {
      resourceGroup: string;
      name: string;
    }): Promise<
      | { exists: false }
      | { exists: true; clientId: string; principalId: string }
    >;
    putRoleAssignment(input: {
      scope: string;
      roleDefinitionId: string;
      principalId: string;
    }): Promise<void>;
    listFederatedIdentityCredentials(input: {
      resourceGroup: string;
      identityName: string;
    }): Promise<Array<{ name: string; subject: string }>>;
    ensureFederatedIdentityCredential(input: {
      resourceGroup: string;
      identityName: string;
      name: string;
      subject: string;
    }): Promise<void>;
  };
  graph: {
    hasRedirectUri(input: {
      applicationObjectId: string;
      redirectUri: string;
    }): Promise<{ exists: boolean }>;
    ensureRedirectUri(input: {
      applicationObjectId: string;
      redirectUri: string;
    }): Promise<void>;
  };
  github: {
    getRepositoryOidcIdentity(input: {
      owner: string;
      name: string;
    }): Promise<GitHubOidcRepositoryIdentity>;
    readRepositoryTextFiles(input: {
      owner: string;
      name: string;
      ref: string;
      paths: string[];
    }): Promise<Record<string, string>>;
    getActionsSecret(input: {
      owner: string;
      name: string;
      secretName: string;
    }): Promise<{ exists: boolean }>;
    deleteActionsSecret(input: {
      owner: string;
      name: string;
      secretName: string;
    }): Promise<void>;
    setActionsSecret(input: {
      owner: string;
      name: string;
      secretName: string;
      secretValue: string;
    }): Promise<void>;
  };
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

function createDefaultSetupDeps(): PublishingSetupServiceDeps {
  const config = loadAzurePublishConfig();
  const githubConfig = loadGitHubAppConfig();
  const installationId =
    githubConfig.installationIdsByOrg[githubConfig.defaultOrg];

  if (!installationId) {
    throw new Error(
      `No GitHub App installation is configured for org "${githubConfig.defaultOrg}".`,
    );
  }

  return {
    config,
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
  };
}

async function loadSetupRequest(
  appRequestId: string,
  db: SetupDb,
): Promise<SetupAppRequest> {
  const appRequest = await db.appRequest.findUnique({
    where: { id: appRequestId },
    include: { template: true, user: true },
  });

  if (
    !appRequest?.repositoryOwner ||
    !appRequest.repositoryName ||
    !appRequest.repositoryDefaultBranch ||
    appRequest.repositoryStatus !== "READY"
  ) {
    throw new Error("Managed repository is not ready for publishing setup.");
  }

  return {
    id: appRequest.id,
    appName: appRequest.appName,
    infrastructureName: appRequest.infrastructureName,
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

function resolveSetupTemplate(appRequest: SetupAppRequest): PortalTemplate | null {
  return getTemplateBySlug(appRequest.template.slug);
}

function isImportedAppRequest(appRequest: SetupAppRequest) {
  return appRequest.template.slug === IMPORTED_WEB_APP_TEMPLATE_SLUG;
}

function requireSetupTemplate(appRequest: SetupAppRequest): PortalTemplate {
  const template = resolveSetupTemplate(appRequest);

  if (template) {
    return template;
  }

  throw new Error(
    `Template "${appRequest.template.slug}" is not configured for publishing setup.`,
  );
}

function submittedConfigObject(
  appRequest: SetupAppRequest,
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

function selectedDatabaseProvider(appRequest: SetupAppRequest): DatabaseProvider {
  // Legacy setup records can predate submittedConfig. Preserve their repair
  // default; addition and summaries still flag absent configuration for review.
  if (!isImportedAppRequest(appRequest) && submittedConfigObject(appRequest)?.databaseProvider == null) requireSetupTemplate(appRequest);
  const provider = resolveSelectedDatabaseProvider({ ...appRequest,
    submittedConfig: appRequest.submittedConfig == null ? {} : appRequest.submittedConfig,
    sourceOfTruth: isImportedAppRequest(appRequest) ? "IMPORTED_REPOSITORY" : "PORTAL_MANAGED_REPO" });
  if (provider === "unknown") throw new Error("The app database selection needs support review.");
  return provider;
}

function selectedEntraLogin(appRequest: SetupAppRequest): boolean {
  if (appRequest.template.slug === "mcp-server") return false;
  const value = submittedConfigObject(appRequest)?.entraLogin;

  if (typeof value === "boolean") {
    return value;
  }

  return (
    (isImportedAppRequest(appRequest)
      ? null
      : requireSetupTemplate(appRequest)
    )?.features.entraLogin.defaultEnabled ?? true
  );
}

function importedRuntimeFromSubmittedConfig(appRequest: SetupAppRequest) {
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
  appRequest: SetupAppRequest,
  config: AzurePublishConfig,
): SelectedAppServiceRuntime {
  return (
    importedRuntimeFromSubmittedConfig(appRequest) ??
    (isImportedAppRequest(appRequest)
      ? null
      : requireSetupTemplate(appRequest)
    )?.appServiceRuntime ?? {
      azureRuntimeStack: config.runtimeStack,
      startupCommand: STARTUP_COMMAND,
    }
  );
}

function selectedEntraCallbackPath(
  appRequest: SetupAppRequest,
  config: AzurePublishConfig,
) {
  return selectedAppServiceRuntime(appRequest, config).framework === "fastapi"
    ? FASTAPI_ENTRA_CALLBACK_PATH
    : NEXT_ENTRA_CALLBACK_PATH;
}

const DATABASE_APP_SETTINGS = ["DATABASE_URL"] as const;
const ENTRA_APP_SETTINGS = [
  "AUTH_URL",
  "NEXTAUTH_URL",
  "AUTH_SECRET",
  "AUTH_MICROSOFT_ENTRA_ID_ID",
  "AUTH_MICROSOFT_ENTRA_ID_SECRET",
  "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
] as const;

function ownerUsername(appRequest: SetupAppRequest) {
  return (
    appRequest.user.githubUsername ??
    appRequest.user.displayName ??
    appRequest.user.email
  );
}

function targetNames(appRequest: SetupAppRequest) {
  return resolvePublishTargetNames(appRequest);
}

function repository(appRequest: SetupAppRequest) {
  if (
    !appRequest.repositoryOwner ||
    !appRequest.repositoryName ||
    !appRequest.repositoryDefaultBranch
  ) {
    throw new Error("Managed repository is not ready for publishing setup.");
  }

  return {
    owner: appRequest.repositoryOwner,
    name: appRequest.repositoryName,
    branch: appRequest.repositoryDefaultBranch,
    fullName: `${appRequest.repositoryOwner}/${appRequest.repositoryName}`,
  };
}

function publishUrlFor(appRequest: SetupAppRequest) {
  return appRequest.primaryPublishUrl ?? targetNames(appRequest).primaryPublishUrl;
}

function federatedCredentialName(appRequest: SetupAppRequest) {
  return targetNames(appRequest).federatedCredentialName;
}

function buildSecretValues(
  config: AzurePublishConfig,
  webAppName: string,
  deployIdentityClientId: string,
) {
  return {
    AZURE_CLIENT_ID: deployIdentityClientId,
    AZURE_TENANT_ID: config.azureTenantId,
    AZURE_SUBSCRIPTION_ID: config.azureSubscriptionId,
    AZURE_WEBAPP_NAME: webAppName,
  };
}

function buildRepairAppSettings({
  existingSettings,
  config,
  secretSettings,
  databaseProvider,
  publishUrl,
  entraLogin,
  runtime,
}: {
  existingSettings: Record<string, string>;
  config: AzurePublishConfig;
  secretSettings: Record<string, string>;
  databaseProvider: DatabaseProvider;
  publishUrl: string;
  entraLogin: boolean;
  runtime: SelectedAppServiceRuntime;
}) {
  const settings = applyAppServiceDeploymentSettings(
    existingSettings,
    runtime,
  );

  if (databaseProvider !== "postgresql") {
    for (const settingName of DATABASE_APP_SETTINGS) {
      delete settings[settingName];
    }
  }

  if (!entraLogin) {
    for (const settingName of ENTRA_APP_SETTINGS) {
      delete settings[settingName];
    }
  }

  Object.assign(settings, secretSettings);

  if (entraLogin) {
    settings.AUTH_URL = publishUrl;
    settings.NEXTAUTH_URL = publishUrl;
    settings.AUTH_MICROSOFT_ENTRA_ID_ID = config.entraClientId;
    settings.AUTH_MICROSOFT_ENTRA_ID_ISSUER = config.entraIssuer;
  }

  settings.NODE_ENV = "production";

  return settings;
}

function pass(
  checkKey: PublishingSetupCheckKey,
  message: string,
  metadata: Record<string, unknown> = {},
): PublishingSetupCheckResult {
  return { checkKey, status: "PASS", message, metadata };
}

function warn(
  checkKey: PublishingSetupCheckKey,
  message: string,
  metadata: Record<string, unknown> = {},
): PublishingSetupCheckResult {
  return { checkKey, status: "WARN", message, metadata };
}

function fail(
  checkKey: PublishingSetupCheckKey,
  message: string,
  metadata: Record<string, unknown> = {},
): PublishingSetupCheckResult {
  return { checkKey, status: "FAIL", message, metadata };
}

function unknown(
  checkKey: PublishingSetupCheckKey,
  message: string,
  metadata: Record<string, unknown> = {},
): PublishingSetupCheckResult {
  return { checkKey, status: "UNKNOWN", message, metadata };
}

async function recordChecks({
  appRequestId,
  checks,
  db,
  claimedRepairAttempt,
}: {
  appRequestId: string;
  checks: PublishingSetupCheckResult[];
  db: SetupDb;
  claimedRepairAttempt?: ClaimedRepairAttempt;
}) {
  const checkedAt = new Date();
  const summary = summarizePublishingSetupChecks(checks);

  if (claimedRepairAttempt) {
    const persisted = await db.$transaction(async (transaction) => {
      const completed = await transaction.appRequest.updateMany({
        where: {
          id: appRequestId,
          publishingSetupStatus: "REPAIRING",
          updatedAt: claimedRepairAttempt.attemptClaimedAt,
        },
        data: {
          publishingSetupStatus: summary.setupStatus,
          publishingSetupCheckedAt: checkedAt,
          publishingSetupErrorSummary: summary.errorSummary,
        },
      });

      if (completed.count !== 1) {
        return false;
      }

      await replacePublishingSetupChecks({
        prisma: transaction,
        appRequestId,
        checks,
        checkedAt,
      });
      return true;
    });

    if (!persisted) {
      throw new StalePublishingSetupRepairAttemptError();
    }

    return {
      checks,
      ...summary,
    };
  }

  const updateStatusOperation = db.appRequest.update({
    where: { id: appRequestId },
    data: {
      publishingSetupStatus: summary.setupStatus,
      publishingSetupCheckedAt: checkedAt,
      publishingSetupErrorSummary: summary.errorSummary,
    },
  });

  await persistPublishingSetupChecks({
    prisma: db,
    appRequestId,
    checks,
    checkedAt,
    additionalOperations: [updateStatusOperation],
  });

  return {
    checks,
    ...summary,
  };
}

async function persistRepairAppRequestWrite({
  appRequestId,
  db,
  claimedRepairAttempt,
  data,
  preserveAttemptIdentity = false,
}: {
  appRequestId: string;
  db: SetupDb;
  claimedRepairAttempt?: ClaimedRepairAttempt;
  data: Prisma.AppRequestUpdateManyMutationInput;
  preserveAttemptIdentity?: boolean;
}) {
  if (!claimedRepairAttempt) {
    await db.appRequest.update({
      where: { id: appRequestId },
      data,
    });
    return;
  }

  const updated = await db.appRequest.updateMany({
    where: {
      id: appRequestId,
      publishingSetupStatus: "REPAIRING",
      updatedAt: claimedRepairAttempt.attemptClaimedAt,
    },
    data: {
      ...data,
      ...(preserveAttemptIdentity
        ? { updatedAt: claimedRepairAttempt.attemptClaimedAt }
        : {}),
    },
  });

  if (updated.count !== 1) {
    throw new StalePublishingSetupRepairAttemptError();
  }
}

async function checkWorkflowFile({
  deps,
  owner,
  name,
  branch,
}: {
  deps: PublishingSetupServiceDeps;
  owner: string;
  name: string;
  branch: string;
}) {
  const files = await deps.github.readRepositoryTextFiles({
    owner,
    name,
    ref: branch,
    paths: [WORKFLOW_PATH],
  });

  const workflow = files[WORKFLOW_PATH] ?? null;

  return {
    workflow,
    check: workflow
      ? pass("github_workflow_file", "Deployment workflow exists.", {
          workflowPath: WORKFLOW_PATH,
          branch,
        })
      : fail("github_workflow_file", "Deployment workflow is missing.", {
          workflowPath: WORKFLOW_PATH,
          branch,
          repairable: false,
        }),
  };
}

async function checkActionsSecrets({
  deps,
  owner,
  name,
}: {
  deps: PublishingSetupServiceDeps;
  owner: string;
  name: string;
}) {
  const secretChecks = await Promise.all(
    REQUIRED_PORTAL_MANAGED_SECRETS.map((secretName) =>
      deps.github.getActionsSecret({ owner, name, secretName }),
    ),
  );
  const missingSecretNames = REQUIRED_PORTAL_MANAGED_SECRETS.filter(
    (_secretName, index) => !secretChecks[index].exists,
  );

  if (missingSecretNames.length === 0) {
    return pass(
      "github_actions_secrets",
      "Required GitHub Actions secrets are present.",
      { secretNames: [...REQUIRED_PORTAL_MANAGED_SECRETS] },
    );
  }

  return fail(
    "github_actions_secrets",
    "Required GitHub Actions secrets are missing.",
    { missingSecretNames, repairable: true },
  );
}

function requiredAppSettings({
  databaseProvider,
  entraLogin,
  runtime,
}: {
  databaseProvider: DatabaseProvider;
  entraLogin: boolean;
  runtime: SelectedAppServiceRuntime;
}) {
  const featureSettingNames = REQUIRED_PORTAL_MANAGED_APP_SETTINGS.filter(
    (settingName) => {
      if (databaseProvider !== "postgresql" && settingName === "DATABASE_URL") {
        return false;
      }

      if (
        !entraLogin &&
        [
          "AUTH_URL",
          "NEXTAUTH_URL",
          "AUTH_SECRET",
          "AUTH_MICROSOFT_ENTRA_ID_ID",
          "AUTH_MICROSOFT_ENTRA_ID_SECRET",
          "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
        ].includes(settingName)
      ) {
        return false;
      }

      return true;
    },
  );

  return [
    ...featureSettingNames,
    ...Object.keys(appServiceDeploymentSettings(runtime)),
  ];
}

function expectedPublicAppSettings({
  config,
  publishUrl,
  entraLogin,
  runtime,
}: {
  config: AzurePublishConfig;
  publishUrl: string;
  entraLogin: boolean;
  runtime: SelectedAppServiceRuntime;
}) {
  return {
    ...(entraLogin
      ? {
          AUTH_URL: publishUrl,
          NEXTAUTH_URL: publishUrl,
          AUTH_MICROSOFT_ENTRA_ID_ID: config.entraClientId,
          AUTH_MICROSOFT_ENTRA_ID_ISSUER: config.entraIssuer,
        }
      : {}),
    NODE_ENV: "production",
    ...appServiceDeploymentSettings(runtime),
  };
}

function mismatchedPublicAppSettingNames({
  settings,
  expected,
}: {
  settings: Record<string, string>;
  expected: Record<string, string>;
}) {
  return Object.entries(expected)
    .filter(([settingName, expectedValue]) => {
      if (MANAGED_SECRET_SETTING_NAMES.has(settingName)) {
        return false;
      }

      return settings[settingName] !== expectedValue;
    })
    .map(([settingName]) => settingName);
}

function isAzureArmForbidden(error: unknown) {
  return (
    error instanceof Error && error.message.includes("Azure ARM request failed: 403")
  );
}

async function checkAzureAppSettings({
  vaultUri,
  deps,
  webAppName,
  publishUrl,
  databaseProvider,
  entraLogin,
  runtime,
}: {
  vaultUri: string | null;
  deps: PublishingSetupServiceDeps;
  webAppName: string;
  publishUrl: string;
  databaseProvider: DatabaseProvider;
  entraLogin: boolean;
  runtime: SelectedAppServiceRuntime;
}) {
  try {
    const appSettings = await deps.arm.getAppSettings({
      resourceGroup: deps.config.resourceGroup,
      name: webAppName,
    });

    if (!appSettings.exists) {
      return fail("azure_app_settings", "Azure App Service is missing.", {
        webAppName,
        repairable: true,
      });
    }

    const requiredSettingNames = requiredAppSettings({
      databaseProvider,
      entraLogin,
      runtime,
    });
    const missingSettingNames = requiredSettingNames.filter(
      (settingName) => !(settingName in appSettings.settings),
    );

    if (missingSettingNames.length > 0) {
      return fail(
        "azure_app_settings",
        "Required Azure App Service settings are missing.",
        { webAppName, missingSettingNames, repairable: true },
      );
    }

    const mismatchedSettingNames = mismatchedPublicAppSettingNames({
      settings: appSettings.settings,
      expected: expectedPublicAppSettings({
        config: deps.config,
        publishUrl,
        entraLogin,
        runtime,
      }),
    });

    mismatchedSettingNames.push(
      ...requiredSettingNames.filter(
        (name) => MANAGED_SECRET_SETTING_NAMES.has(name) &&
          (!vaultUri || appSettings.settings[name] !== keyVaultReference(vaultUri, name)),
      ),
    );

    mismatchedSettingNames.push(
      ...forbiddenAppServiceDeploymentSettingNames(runtime).filter(
        (name) => name in appSettings.settings,
      ),
    );

    if (mismatchedSettingNames.length > 0) {
      return fail(
        "azure_app_settings",
        "Azure App Service settings need to be refreshed.",
        { webAppName, mismatchedSettingNames, repairable: true },
      );
    }

    return pass(
      "azure_app_settings",
      "Required Azure App Service settings are present.",
      { webAppName, settingNames: requiredSettingNames },
    );
  } catch (error) {
    if (!isAzureArmForbidden(error)) {
      return unknown(
        "azure_app_settings",
        "Azure App Service settings could not be read.",
        { webAppName, repairable: true },
      );
    }

    return fail(
      "azure_app_settings",
      "Azure App Service settings could not be read.",
      {
        webAppName,
        repairable: false,
        statusCode: 403,
      },
    );
  }
}

function checkWorkflowDispatch({
  workflow,
  branch,
}: {
  workflow: string | null;
  branch: string;
}) {
  if (workflow && hasTopLevelWorkflowDispatchTrigger(workflow)) {
    return pass(
      "github_workflow_dispatch",
      "Workflow dispatch can be attempted from the default branch.",
      { workflowPath: WORKFLOW_PATH, branch },
    );
  }

  return fail(
    "github_workflow_dispatch",
    "Deployment workflow is missing a workflow_dispatch trigger.",
    { workflowPath: WORKFLOW_PATH, branch, repairable: false },
  );
}

function countIndent(line: string) {
  return line.match(/^\s*/)?.[0].length ?? 0;
}

function stripYamlComment(line: string) {
  let quote: "'" | '"' | null = null;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const previous = line[index - 1];

    if ((char === "'" || char === '"') && previous !== "\\") {
      quote = quote === char ? null : quote ?? char;
    }

    if (char === "#" && !quote && (index === 0 || /\s/.test(previous))) {
      return line.slice(0, index);
    }
  }

  return line;
}

function inlineOnValueHasWorkflowDispatch(value: string) {
  const trimmed = value.trim();
  const unquoted = trimmed.replace(/^["']|["']$/g, "");

  if (unquoted === "workflow_dispatch") {
    return true;
  }

  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .some(
        (item) =>
          item.trim().replace(/^["']|["']$/g, "") === "workflow_dispatch",
      );
  }

  return false;
}

function directOnChildIsWorkflowDispatch(trimmed: string) {
  const item = trimmed.replace(/^-\s*/, "").replace(/\s*:\s*$/, "");

  return item.replace(/^["']|["']$/g, "") === "workflow_dispatch";
}

function hasTopLevelWorkflowDispatchTrigger(workflow: string) {
  const lines = workflow.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = stripYamlComment(lines[index]);

    if (!line.trim()) {
      continue;
    }

    if (countIndent(line) !== 0) {
      continue;
    }

    const onMatch = line.match(/^(?:"on"|'on'|on)\s*:\s*(.*)$/);

    if (!onMatch) {
      continue;
    }

    if (inlineOnValueHasWorkflowDispatch(onMatch[1])) {
      return true;
    }

    if (onMatch[1].trim()) {
      return false;
    }

    let directChildIndent: number | null = null;

    for (let nestedIndex = index + 1; nestedIndex < lines.length; nestedIndex += 1) {
      const nestedLine = stripYamlComment(lines[nestedIndex]);
      const trimmed = nestedLine.trim();

      if (!trimmed) {
        continue;
      }

      const indent = countIndent(nestedLine);

      if (indent === 0) {
        return false;
      }

      directChildIndent ??= indent;

      if (indent < directChildIndent) {
        return false;
      }

      if (indent > directChildIndent) {
        continue;
      }

      if (directOnChildIsWorkflowDispatch(trimmed)) {
        return true;
      }
    }

    return false;
  }

  return false;
}

async function checkDeployIdentityCredential({
  deps,
  managedIdentityName,
  credentialName,
  expectedSubject,
}: {
  deps: PublishingSetupServiceDeps;
  managedIdentityName: string;
  credentialName: string;
  expectedSubject: string;
}) {
  const metadata = {
    managedIdentityName,
    credentialName,
    subject: expectedSubject,
  };
  const identity = await deps.arm.getUserAssignedIdentity({
    resourceGroup: deps.config.resourceGroup,
    name: managedIdentityName,
  });

  if (!identity.exists) {
    return fail("github_federated_credential", "Deployment identity is missing.", {
      ...metadata,
      repairable: true,
    });
  }

  const credentials = await deps.arm.listFederatedIdentityCredentials({
    resourceGroup: deps.config.resourceGroup,
    identityName: managedIdentityName,
  });
  const credential = credentials.find(
    (item) => item.subject === expectedSubject,
  );

  if (credential) {
    return pass(
      "github_federated_credential",
      "GitHub OIDC federated credential is present.",
      { ...metadata, credentialName: credential.name },
    );
  }

  return fail(
    "github_federated_credential",
    "GitHub OIDC federated credential is missing or stale.",
    { ...metadata, repairable: true },
  );
}

async function runPreflightChecks(
  appRequest: SetupAppRequest,
  deps: PublishingSetupServiceDeps,
) {
  const repo = repository(appRequest);
  const names = targetNames(appRequest);
  const databaseProvider = selectedDatabaseProvider(appRequest);
  const entraLogin = selectedEntraLogin(appRequest);
  const appServiceRuntime = selectedAppServiceRuntime(appRequest, deps.config);
  const redirectUri = `${publishUrlFor(appRequest)}${selectedEntraCallbackPath(
    appRequest,
    deps.config,
  )}`;
  const oidcIdentity = await deps.github.getRepositoryOidcIdentity({
    owner: repo.owner,
    name: repo.name,
  });
  const expectedSubject = buildGitHubFederatedCredentialSubject({
    identity: oidcIdentity,
    branch: repo.branch,
  });
  const checks: PublishingSetupCheckResult[] = [];
  if (appRequest.template.slug === "mcp-server") {
    try {
      const expected = await (deps.getMcpIdentitySettings ?? getMcpIdentitySettings)(appRequest.id);
      const actual = await deps.arm.getAppSettings({resourceGroup:deps.config.resourceGroup,name:names.webAppName});
      const matches=actual.exists && Object.entries(expected).every(([key,value])=>actual.settings[key]===value);
      checks.push(matches ? pass("mcp_identity", "MCP resource identity settings match.") : fail("mcp_identity", "MCP resource settings need repair.", {repairable:true}));
    } catch { checks.push(fail("mcp_identity", "MCP identity and administrator client enrollment are required.", {repairable:false})); }
  }

  const workflowFile = await checkWorkflowFile({
    deps,
    owner: repo.owner,
    name: repo.name,
    branch: repo.branch,
  });

  checks.push(workflowFile.check);
  checks.push(
    await checkActionsSecrets({
      deps,
      owner: repo.owner,
      name: repo.name,
    }),
  );

  if (entraLogin) {
    const redirect = await deps.graph.hasRedirectUri({
      applicationObjectId: deps.config.entraAppObjectId,
      redirectUri,
    });
    checks.push(
      redirect.exists
        ? pass("entra_redirect_uri", "Entra redirect URI is registered.", {
            redirectUri,
          })
        : fail("entra_redirect_uri", "Entra redirect URI is missing.", {
            redirectUri,
            repairable: true,
          }),
    );
  }

  checks.push(
    await checkDeployIdentityCredential({
      deps,
      managedIdentityName: names.managedIdentityName,
      credentialName: federatedCredentialName(appRequest),
      expectedSubject,
    }),
  );

  checks.push(
    pass("azure_resource_access", "Azure target names can be derived.", {
      resourceGroup: deps.config.resourceGroup,
      webAppName: names.webAppName,
      ...(databaseProvider === "postgresql"
        ? { databaseName: names.databaseName }
        : {}),
    }),
  );
  checks.push(
    await checkAzureAppSettings({
      vaultUri: appRequest.azureKeyVaultUri,
      deps,
      webAppName: names.webAppName,
      publishUrl: publishUrlFor(appRequest),
      databaseProvider,
      entraLogin,
      runtime: appServiceRuntime,
    }),
  );
  checks.push(
    checkWorkflowDispatch({ workflow: workflowFile.workflow, branch: repo.branch }),
  );

  return checks;
}

export async function preflightPublishingSetup(
  appRequestId: string,
  providedDeps?: PublishingSetupServiceDeps,
  options: { attemptClaimedAt?: Date } = {},
) {
  const baseDeps = providedDeps ?? createDefaultSetupDeps();
  const db = baseDeps.prisma ?? prisma;
  const appRequest = await loadSetupRequest(appRequestId, db);
  const deps = { ...baseDeps, config: withPersistedAzureScope(baseDeps.config, appRequest) };
  const checks = await runPreflightChecks(appRequest, deps);

  return recordChecks({
    appRequestId,
    checks,
    db,
    ...(options.attemptClaimedAt
      ? {
          claimedRepairAttempt: {
            attemptClaimedAt: options.attemptClaimedAt,
          },
        }
      : {}),
  });
}

export async function repairPublishingSetup(
  appRequestId: string,
  providedDeps?: PublishingSetupServiceDeps,
  options: RepairPublishingSetupOptions = {},
) {
  const baseDeps = providedDeps ?? createDefaultSetupDeps();
  const db = baseDeps.prisma ?? prisma;
  const appRequest = await loadSetupRequest(appRequestId, db);
  const deps = { ...baseDeps, config: withPersistedAzureScope(baseDeps.config, appRequest) };
  const repo = repository(appRequest);
  const names = targetNames(appRequest);
  const databaseProvider = selectedDatabaseProvider(appRequest);
  const entraLogin = selectedEntraLogin(appRequest);
  const appServiceRuntime = selectedAppServiceRuntime(appRequest, deps.config);
  const tags = buildPublishResourceTags({
    requestId: appRequest.id,
    appName: appRequest.appName,
    templateSlug: appRequest.template.slug,
    repositoryOwner: repo.owner,
    repositoryName: repo.name,
    ownerUserId: appRequest.userId,
    ownerUsername: ownerUsername(appRequest),
    supportReference: appRequest.supportReference,
  });
  let repairStep: PublishingSetupCheckKey = "azure_resource_access";
  const claimedRepairAttempt = options.statusAlreadyClaimed
    ? { attemptClaimedAt: options.attemptClaimedAt }
    : undefined;

  if (!options.statusAlreadyClaimed) {
    const claimed = await db.appRequest.updateMany({
      where: { id: appRequestId, ...maintenanceAvailableWhere(), publishingSetupStatus: { notIn: ["REPAIRING", "CHECKING"] }, publishStatus: { notIn: ["QUEUED", "PROVISIONING", "DEPLOYING"] } },
      data: {
        publishingSetupStatus: "REPAIRING",
        publishingSetupErrorSummary: null,
      },
    });
    if (claimed.count !== 1) throw new Error("Publishing, setup or maintenance is active.");
  }

  try {
    repairStep = "azure_resource_access";
    if (databaseProvider === "postgresql") {
      await options.authorizeProviderMutation?.();
      await deps.arm.putPostgresDatabase({
        resourceGroup: deps.config.resourceGroup,
        serverName: deps.config.postgresServer,
        databaseName: names.databaseName,
        tags,
      });
      // Keep the target for cleanup and retry even if a later setup step fails.
      await persistRepairAppRequestWrite({
        appRequestId, db, claimedRepairAttempt, preserveAttemptIdentity: true,
        data: {
          azureResourceGroup: deps.config.resourceGroup,
          azurePostgresServer: deps.config.postgresServer,
          azureDatabaseName: names.databaseName,
        },
      });
    }

    repairStep = "azure_resource_access";
    await options.authorizeProviderMutation?.();
    const webApp = await deps.arm.putWebApp({
      resourceGroup: deps.config.resourceGroup,
      name: names.webAppName,
      location: deps.config.location,
      appServicePlanId: deps.arm.appServicePlanId(
        deps.config.resourceGroup,
        deps.config.appServicePlan,
      ),
      runtimeStack: appServiceRuntime.azureRuntimeStack,
      startupCommand: appServiceRuntime.startupCommand,
      tags,
    });
    const azureDefaultHostName =
      webApp.properties?.defaultHostName ?? names.azureDefaultHostName;
    const azurePublishUrl = `https://${azureDefaultHostName}`;
    const effectivePublishUrl = appRequest.primaryPublishUrl ?? appRequest.publishUrl ?? azurePublishUrl;
    let mcpSettings: Record<string,string> = {};
    if (appRequest.template.slug === "mcp-server") {
      repairStep = "mcp_identity";
      if (effectivePublishUrl !== azurePublishUrl) throw new Error("MCP custom-domain migration requires operator review.");
      await persistRepairAppRequestWrite({appRequestId,db,claimedRepairAttempt,preserveAttemptIdentity:true,data:{azureResourceGroup:deps.config.resourceGroup,azureAppServicePlan:deps.config.appServicePlan,azureWebAppName:names.webAppName,azureDefaultHostName,primaryPublishUrl:azurePublishUrl}});
      mcpSettings = await (deps.ensureMcpIdentity ?? ensureDefaultMcpIdentity)({ appId:appRequest.id,endpointUrl:`${azurePublishUrl}/api/mcp`,tenantId:deps.config.azureTenantId,authorizeProviderMutation:options.authorizeProviderMutation });
    }

    await options.authorizeProviderMutation?.();
    const deployIdentity = await deps.arm.putUserAssignedIdentity({
      resourceGroup: deps.config.resourceGroup,
      name: names.managedIdentityName,
      location: deps.config.location,
      tags,
    });
    await options.authorizeProviderMutation?.();
    await deps.arm.putRoleAssignment({
      scope: deps.arm.webAppId(deps.config.resourceGroup, names.webAppName),
      roleDefinitionId: WEBSITE_CONTRIBUTOR_ROLE_DEFINITION_ID,
      principalId: deployIdentity.principalId,
    });

    repairStep = "azure_app_settings";
    const existingAppSettings = await deps.arm.getAppSettings({
      resourceGroup: deps.config.resourceGroup,
      name: names.webAppName,
    });
    const secretStore = await configureAppSecretStore({
      deps,
      appRequest,
      webAppName: names.webAppName,
      tags,
      secrets: managedSecretValues(deps.config, {
        databaseProvider,
        databaseName: names.databaseName,
        entraLogin,
      }),
      authorizeProviderMutation: options.authorizeProviderMutation,
      onVaultReady: async (metadata) => {
        await persistRepairAppRequestWrite({
          appRequestId,
          db,
          claimedRepairAttempt,
          preserveAttemptIdentity: true,
          data: metadata,
        });
      },
    });
    await options.authorizeProviderMutation?.();
    await deps.arm.putAppSettings({
      resourceGroup: deps.config.resourceGroup,
      name: names.webAppName,
      settings: { ...buildRepairAppSettings({
        existingSettings: existingAppSettings.exists
          ? existingAppSettings.settings
          : {},
        config: deps.config,
        secretSettings: secretStore.settings,
        databaseProvider,
        publishUrl: effectivePublishUrl,
        entraLogin,
        runtime: appServiceRuntime,
      }), ...mcpSettings, CU_LAUNCH_APP_ID: appRequest.id, ...buildAppDirectorySettings(appRequest.id, entraLogin) },
    });

    if (entraLogin) {
      repairStep = "entra_redirect_uri";
      await options.authorizeProviderMutation?.();
      await deps.graph.ensureRedirectUri({
        applicationObjectId: deps.config.entraAppObjectId,
        redirectUri: `${effectivePublishUrl}${selectedEntraCallbackPath(
          appRequest,
          deps.config,
        )}`,
      });
    }
    repairStep = "github_federated_credential";
    const oidcIdentity = await deps.github.getRepositoryOidcIdentity({
      owner: repo.owner,
      name: repo.name,
    });
    await options.authorizeProviderMutation?.();
    await deps.arm.ensureFederatedIdentityCredential({
      resourceGroup: deps.config.resourceGroup,
      identityName: names.managedIdentityName,
      name: federatedCredentialName(appRequest),
      subject: buildGitHubFederatedCredentialSubject({
        identity: oidcIdentity,
        branch: repo.branch,
      }),
    });

    const secretValues = buildSecretValues(
      deps.config,
      names.webAppName,
      deployIdentity.clientId,
    );

    repairStep = "github_actions_secrets";
    for (const secretName of REQUIRED_PORTAL_MANAGED_SECRETS) {
      await options.authorizeProviderMutation?.();
      await deps.github.deleteActionsSecret({
        owner: repo.owner,
        name: repo.name,
        secretName,
      });
      await options.authorizeProviderMutation?.();
      await deps.github.setActionsSecret({
        owner: repo.owner,
        name: repo.name,
        secretName,
        secretValue: secretValues[secretName],
      });
    }

    await persistRepairAppRequestWrite({
      appRequestId,
      db,
      claimedRepairAttempt,
      preserveAttemptIdentity: true,
      data: {
        azureResourceGroup: deps.config.resourceGroup,
        azureAppServicePlan: deps.config.appServicePlan,
        azureWebAppName: names.webAppName,
        azurePostgresServer: deps.config.postgresServer,
        azureDatabaseName:
          databaseProvider === "postgresql" ? names.databaseName : null,
        azureManagedIdentityName: names.managedIdentityName,
        azureManagedIdentityClientId: deployIdentity.clientId,
        azureDefaultHostName,
        primaryPublishUrl: effectivePublishUrl,
        publishingSetupRepairedAt: new Date(),
      },
    });

    return preflightPublishingSetup(appRequestId, deps, {
      ...(claimedRepairAttempt
        ? { attemptClaimedAt: claimedRepairAttempt.attemptClaimedAt }
        : {}),
    });
  } catch (error) {
    if (error instanceof StalePublishingSetupRepairAttemptError) {
      throw error;
    }

    const classification = classifyPublishingSetupError({
      step: repairStep,
      error,
      repairWasReplacingPortalManagedCredential:
        repairStep === "github_federated_credential",
    });

    await persistRepairAppRequestWrite({
      appRequestId,
      db,
      claimedRepairAttempt,
      data: {
        publishingSetupStatus: classification.setupStatus,
        publishingSetupErrorSummary: classification.summary,
      },
    });

    throw error;
  }
}
