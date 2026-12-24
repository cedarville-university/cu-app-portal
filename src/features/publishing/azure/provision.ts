import { prisma } from "@/lib/db";
import { createEnvironmentLock, type EnvironmentLock, type EnvironmentLockDatabase } from "@/features/env-vars/lock";
import { createDatabase, provisionDatabaseLogin } from "./postgres";
import { buildUserAppSettings, keyVaultReference } from "@/features/env-vars/settings";
import { buildAppDirectorySettings } from "@/features/app-directory/config";
import { ensureDefaultMcpIdentity } from "@/features/mcp-servers/default-identity";
import type { DatabaseProvider } from "@/features/templates/types";
import type { ProvisionedPublishTarget, ProvisionInfrastructureOptions } from "../run-publish-attempt";
import type { AzurePublishConfig } from "./config";
import { WEBSITE_CONTRIBUTOR_ROLE_DEFINITION_ID, type createAzureArmClient } from "./arm-client";
import { applyAppServiceDeploymentSettings } from "./app-settings";
import { configureAppSecretStore, managedSecretValues, type AppSecretStoreDeps } from "./managed-secrets";
import { resolvePublishTargetNames, type StablePublishIdentity } from "./naming";

export type ProvisioningDeps = AppSecretStoreDeps & {
  arm: Pick<ReturnType<typeof createAzureArmClient>,
    "assertOwnedWebApp" | "appServicePlanId" | "webAppId" | "putWebApp" | "putAppSettings" | "getAppSettings" |
    "putPostgresDatabase" | "putUserAssignedIdentity">;
  config: AzurePublishConfig;
  provisionLogin?: typeof provisionDatabaseLogin;
  withEnvironmentLock?: EnvironmentLock;
  ensureMcpIdentity?: typeof ensureDefaultMcpIdentity;
};

type SelectedAppServiceRuntime = {
  framework?: string;
  azureRuntimeStack: string;
  startupCommand: string;
};

const DATABASE_APP_SETTINGS = ["DATABASE_URL"] as const;
const ENTRA_APP_SETTINGS = [
  "AUTH_URL",
  "NEXTAUTH_URL",
  "AUTH_SECRET",
  "AUTH_MICROSOFT_ENTRA_ID_ID",
  "AUTH_MICROSOFT_ENTRA_ID_SECRET",
  "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
] as const;

function buildManagedAppSettings({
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

// Each provider result is checkpointed through the caller's worker lease or
// setup claim before the next resource can fail.
export async function provisionAzureTarget(input: ProvisionInfrastructureOptions & {
  deps: ProvisioningDeps;
  appRequest: StablePublishIdentity & {
    template: { slug: string };
    azureKeyVaultName: string | null;
    azureKeyVaultUri: string | null;
  };
  runtime: SelectedAppServiceRuntime;
  tags: Record<string, string>;
  databaseProvider: DatabaseProvider;
  entraLogin: boolean;
  repair?: boolean;
  onTargetCreated: NonNullable<ProvisionInfrastructureOptions["onTargetCreated"]>;
}): Promise<ProvisionedPublishTarget> {
  const { deps, appRequest, runtime, tags, databaseProvider, entraLogin,
    authorizeProviderMutation: authorize, onTargetCreated: checkpoint } = input;
  const { config, arm } = deps;
  const { resourceGroup, location, appServicePlan, postgresServer } = config;
  const names = resolvePublishTargetNames(appRequest);
  const web = { resourceGroup, name: names.webAppName };
  const database = databaseProvider === "postgresql" ? names.databaseName : null;
  const target = database ? { appId: appRequest.id, resourceGroup, server: postgresServer, database } : null;
  if (target) {
    const recordBinding = () => checkpoint({
      azureResourceGroup: resourceGroup, azurePostgresServer: postgresServer, azureDatabaseName: target.database,
    });
    await authorize?.();
    const result = await arm.putPostgresDatabase({
      resourceGroup, serverName: postgresServer, databaseName: target.database, tags,
      create: () => createDatabase(target, recordBinding, authorize),
    });
    if (!result.created) await recordBinding();
  }

  await authorize?.();
  const webApp = await arm.putWebApp({
    ...web, location, appServicePlanId: arm.appServicePlanId(resourceGroup, appServicePlan),
    runtimeStack: runtime.azureRuntimeStack, startupCommand: runtime.startupCommand, tags,
  });
  const azureDefaultHostName = webApp.properties?.defaultHostName ?? names.azureDefaultHostName;
  const azureUrl = `https://${azureDefaultHostName}`;
  const primaryPublishUrl = appRequest.primaryPublishUrl ?? appRequest.publishUrl ?? azureUrl;
  const webTarget = {
    azureResourceGroup: resourceGroup, azureAppServicePlan: appServicePlan,
    azureWebAppName: names.webAppName, azureDefaultHostName, primaryPublishUrl,
  };
  await checkpoint(webTarget);

  let mcpSettings: Record<string, string> = {};
  if (appRequest.template.slug === "mcp-server") {
    input.onSetupStep?.("mcp_identity");
    if (primaryPublishUrl !== azureUrl) throw new Error("MCP custom-domain migration requires operator review.");
    mcpSettings = await (deps.ensureMcpIdentity ?? ensureDefaultMcpIdentity)({
      appId: appRequest.id, endpointUrl: `${primaryPublishUrl}/api/mcp`,
      tenantId: config.azureTenantId, authorizeProviderMutation: authorize,
    });
  }

  await authorize?.();
  const identity = await arm.putUserAssignedIdentity({ resourceGroup, location, name: names.managedIdentityName, tags });
  const identityTarget = { azureManagedIdentityName: names.managedIdentityName, azureManagedIdentityClientId: identity.clientId };
  await checkpoint(identityTarget);
  await authorize?.();
  await arm.putRoleAssignment({
    scope: arm.webAppId(resourceGroup, names.webAppName),
    roleDefinitionId: WEBSITE_CONTRIBUTOR_ROLE_DEFINITION_ID,
    principalId: identity.principalId,
  });

  if (input.repair) input.onSetupStep?.("azure_app_settings");
  const secrets = managedSecretValues(config, { entraLogin });
  const configureStore = (app: Parameters<typeof configureAppSecretStore>[0]["appRequest"], hasUserSecrets: boolean) =>
    configureAppSecretStore({
      deps, appRequest: app, webAppName: web.name,
      database: target ? client => (deps.provisionLogin ?? provisionDatabaseLogin)(target, client, authorize) : undefined,
      webAppPrincipalId: webApp.identity?.principalId, tags, hasUserSecrets, secrets,
      authorizeProviderMutation: authorize, onVaultReady: checkpoint,
    });

  // Reserved managed keys are disjoint from user settings. Keep their vault
  // writes and role propagation outside the environment transaction.
  const managed = target || Object.keys(secrets).length ? await configureStore(appRequest, false) : null;
  const withLock = deps.withEnvironmentLock ?? createEnvironmentLock(prisma as unknown as EnvironmentLockDatabase);
  const vault = await withLock(appRequest.id, async (db, current) => {
    // A concurrent save may have provisioned the first vault or changed
    // the variable set while the Web App and deployment identity were created.
    const variables = await db.appEnvironmentVariable.findMany({ where: { appRequestId: appRequest.id } });
    const store = managed ?? await configureStore(current ?? appRequest, variables.some(variable => variable.isSecret));
    await arm.assertOwnedWebApp({ ...web, appRequestId: appRequest.id });
    const existing = input.repair || store.legacyDatabase ? await arm.getAppSettings(web) : null;
    if (store.legacyDatabase) {
      // Preserve only a previously configured reference in this app's own vault.
      // A missing or plaintext legacy credential requires a deliberate migration.
      if (!existing?.exists || !store.azureKeyVaultUri ||
          existing.settings.DATABASE_URL !== keyVaultReference(store.azureKeyVaultUri, "DATABASE_URL"))
        throw Error("Existing database needs a credential migration before repair.");
      store.settings.DATABASE_URL = existing.settings.DATABASE_URL;
    }
    const settings = buildManagedAppSettings({
      existingSettings: {
        ...(input.repair && existing?.exists ? existing.settings : {}),
        ...buildUserAppSettings(variables, store.azureKeyVaultUri),
      },
      config, secretSettings: store.settings, databaseProvider,
      publishUrl: primaryPublishUrl, entraLogin, runtime,
    });
    await authorize?.();
    await arm.putAppSettings({
      ...web,
      settings: { ...settings, ...mcpSettings, CU_LAUNCH_APP_ID: appRequest.id, ...buildAppDirectorySettings(appRequest.id, entraLogin) },
    });
    return { azureKeyVaultName: store.azureKeyVaultName, azureKeyVaultUri: store.azureKeyVaultUri };
  });
  return { ...webTarget, ...identityTarget, ...vault, azurePostgresServer: postgresServer, azureDatabaseName: database };
}
