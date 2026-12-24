import { fakeDatabaseLogin } from "@/features/publishing/azure/fake-database-login";
import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/db";
import { keyVaultReference } from "@/features/env-vars/settings";

import {
  preflightPublishingSetup,
  repairPublishingSetup,
} from "./service";

const vaultUri = "https://kv-campus-dashboa-req123.vault.azure.net";

type SetupAppRequestFixture = Partial<Prisma.AppRequestGetPayload<{
  include: {
    user: { select: { githubUsername: true; displayName: true; email: true } };
    template: { select: { slug: true } };
  };
}>>;
const findAppRequest = vi.hoisted(() =>
  vi.fn<(args: Prisma.AppRequestFindUniqueArgs) => Promise<SetupAppRequestFixture | null>>(),
);

const appRequest = {
  id: "req_123",
  appName: "Campus Dashboard",
  infrastructureName: "Campus Dashboard",
  userId: "user-123",
  user: {
    githubUsername: "portalstaff",
    displayName: "Portal Staff",
    email: "portal.staff@example.edu",
  },
  supportReference: "SUP-123",
  repositoryOwner: "cedarville-it",
  repositoryName: "campus-dashboard",
  repositoryDefaultBranch: "main",
  repositoryStatus: "READY",
  primaryPublishUrl: "https://app-campus-dashboard.azurewebsites.net",
  azureKeyVaultName: "kv-campus-dashboa-req123",
  azureKeyVaultUri: vaultUri,
  template: { slug: "imported-web-app" },
} satisfies SetupAppRequestFixture;

const noFeatureAppRequest = {
  ...appRequest,
  template: { slug: "web-app" },
  submittedConfig: {
    templateSlug: "web-app",
    appName: "Campus Dashboard",
    description: "Campus metrics",
    hostingTarget: "Azure App Service",
    databaseProvider: "none",
    entraLogin: false,
  },
};

const fastApiAppRequest = {
  ...appRequest,
  appName: "Campus API",
  infrastructureName: "Campus API",
  template: { slug: "python-fastapi" },
  submittedConfig: {
    templateSlug: "python-fastapi",
    appName: "Campus API",
    description: "Campus API service",
    hostingTarget: "Azure App Service",
    databaseProvider: "none",
    entraLogin: false,
  },
};

const fastApiWithEntraAppRequest = {
  ...fastApiAppRequest,
  submittedConfig: {
    ...fastApiAppRequest.submittedConfig,
    entraLogin: true,
  },
};

const fastApiWithDatabaseAndEntraAppRequest = {
  ...fastApiWithEntraAppRequest,
  submittedConfig: {
    ...fastApiWithEntraAppRequest.submittedConfig,
    databaseProvider: "postgresql",
  },
};

const importedFastApiAppRequest = {
  ...appRequest,
  appName: "Campus API",
  infrastructureName: "Campus API",
  submittedConfig: {
    templateSlug: "imported-web-app",
    importRuntime: {
      family: "python",
      framework: "fastapi",
      displayName: "Python 3.14 / FastAPI",
      azureRuntimeStack: "PYTHON|3.14",
      startupCommand:
        "python -m gunicorn main:app -k uvicorn.workers.UvicornWorker",
      workflowFileName: "deploy-azure-app-service.yml",
    },
    databaseProvider: "none",
    entraLogin: false,
  },
};

const readyImportedHttpServerRequest = {
  ...appRequest,
  appName: "Campus Static Site",
  infrastructureName: "Campus Static Site",
  submittedConfig: {
    templateSlug: "imported-web-app",
    importRuntime: {
      family: "python",
      framework: "http-server",
      displayName: "Python 3.14 / http.server",
      azureRuntimeStack: "PYTHON|3.14",
      startupCommand: "python app-portal/http_server_start.py",
      workflowFileName: "deploy-azure-app-service.yml",
    },
    databaseProvider: "none",
    entraLogin: false,
  },
};

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    appRequest: {
      findUnique: findAppRequest,
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    publishSetupCheck: {
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

function createDeps(
  overrides: Partial<Parameters<typeof preflightPublishingSetup>[1]> = {},
) {
  const deps = {
    provisionLogin: fakeDatabaseLogin,
    withEnvironmentLock: async <T>(_id: string, fn: (db: never) => Promise<T>) =>
      fn({ appEnvironmentVariable: { findMany: async () => [] } } as never),
    config: {
      resourceGroup: "rg-cu-apps-published",
      appServicePlan: "asp-cu-apps-published",
      postgresServer: "psql-cu-apps-published",
      location: "eastus",
      runtimeStack: "NODE|24-lts" as const,
      azureTenantId: "tenant-id",
      azureSubscriptionId: "sub-id",
      authSecret: "auth-secret",
      entraClientId: "entra-client-id",
      entraClientSecret: "entra-client-secret",
      entraIssuer: "https://login.microsoftonline.com/tenant/v2.0",
      entraAppObjectId: "entra-object-id",
    },
    arm: {
      assertOwnedWebApp: vi.fn(),
      appServicePlanId: vi.fn(() => "/plans/asp-cu-apps-published"),
      getAppSettings: vi.fn().mockResolvedValue({
        exists: true,
        settings: {
          DATABASE_URL: keyVaultReference(vaultUri, "CU_LAUNCH_DATABASE_URL"),
          AUTH_URL: "https://app-campus-dashboard.azurewebsites.net",
          NEXTAUTH_URL: "https://app-campus-dashboard.azurewebsites.net",
          AUTH_SECRET: keyVaultReference(vaultUri, "AUTH_SECRET"),
          AUTH_MICROSOFT_ENTRA_ID_ID: "entra-client-id",
          AUTH_MICROSOFT_ENTRA_ID_SECRET: keyVaultReference(vaultUri, "AUTH_MICROSOFT_ENTRA_ID_SECRET"),
          AUTH_MICROSOFT_ENTRA_ID_ISSUER:
            "https://login.microsoftonline.com/tenant/v2.0",
          NODE_ENV: "production",
          SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
          ENABLE_ORYX_BUILD: "false",
          SCM_MAX_ZIP_PACKAGE_COUNT: "2",
          WEBSITE_RUN_FROM_PACKAGE: "1",
          EXISTING_CUSTOM_SETTING: "keep-me",
        },
      }),
      putPostgresDatabase: vi.fn().mockResolvedValue({ created: false }),
      putWebApp: vi.fn().mockResolvedValue({
        properties: {
          defaultHostName: "app-campus-dashboard.azurewebsites.net",
        },
      }),
      putKeyVault: vi.fn().mockResolvedValue({ vaultUri: vaultUri }),
      keyVaultId: vi.fn(() => "/vaults/campus-dashboard"),
      ensureSystemAssignedIdentity: vi.fn().mockResolvedValue({ principalId: "webapp-principal" }),
      putAppSettings: vi.fn(),
      webAppId: vi.fn(
        (resourceGroup: string, name: string) =>
          `/subscriptions/sub-id/resourceGroups/${resourceGroup}/providers/Microsoft.Web/sites/${name}`,
      ),
      putUserAssignedIdentity: vi.fn().mockResolvedValue({
        clientId: "identity-client-id",
        principalId: "identity-principal",
      }),
      getUserAssignedIdentity: vi.fn().mockResolvedValue({
        exists: true,
        clientId: "identity-client-id",
        principalId: "identity-principal",
      }),
      putRoleAssignment: vi.fn(),
      listFederatedIdentityCredentials: vi.fn().mockResolvedValue([
        {
          name: "github-campus-dashboard-req123",
          issuer: "https://token.actions.githubusercontent.com",
          subject: "repo:cedarville-it/campus-dashboard:ref:refs/heads/main",
          audiences: ["api://AzureADTokenExchange"],
        },
      ]),
      ensureFederatedIdentityCredential: vi.fn(),
    },
    createKeyVaultClient: vi.fn(() => ({ readDatabaseUrl: vi.fn(), setSecret: vi.fn().mockResolvedValue(undefined) })),
    graph: {
      hasRedirectUri: vi.fn().mockResolvedValue({ exists: true }),
      ensureRedirectUri: vi.fn(),
    },
    github: {
      getRepositoryOidcIdentity: vi.fn().mockResolvedValue({
        owner: "cedarville-it",
        ownerId: "654321",
        repository: "campus-dashboard",
        repositoryId: "123456",
        useImmutableSubject: false,
      }),
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        ".github/workflows/deploy-azure-app-service.yml":
          "name: Deploy\non:\n  workflow_dispatch:\n",
      }),
      getActionsSecret: vi.fn().mockResolvedValue({ exists: true }),
      deleteActionsSecret: vi.fn(),
      setActionsSecret: vi.fn(),
    },
  };

  return { ...deps, ...overrides };
}

describe("publishing setup service", () => {
  it("refreshes the managed directory URL and audience during authorized Entra app repair", async () => {
    for (const [key, value] of Object.entries({
      PORTAL_DIRECTORY_LOOKUP_ENABLED: "true",
      PORTAL_DIRECTORY_LOOKUP_AUDIENCE: "77777777-7777-7777-7777-777777777777",
      PORTAL_APP_URL: "https://launch.cedarville.edu",
      AZURE_PUBLISH_TENANT_ID: "81c32413-015d-4ba8-a93b-e1c28e355738",
      ENTRA_DIRECTORY_TENANT_ID: "81c32413-015d-4ba8-a93b-e1c28e355738",
      AZURE_PUBLISH_SUBSCRIPTION_ID: "88888888-8888-8888-8888-888888888888",
      AZURE_PUBLISH_RESOURCE_GROUP: "rg-cu-apps-published",
    })) vi.stubEnv(key, value);
    try {
      const deps = createDeps();
      await repairPublishingSetup("req_123", deps);
      expect(vi.mocked(deps.arm.putAppSettings).mock.calls[0][0].settings).toMatchObject({
        CU_LAUNCH_DIRECTORY_URL: "https://launch.cedarville.edu/api/managed-apps/req_123/directory",
        CU_LAUNCH_DIRECTORY_AUDIENCE: "77777777-7777-7777-7777-777777777777",
      });
    } finally { vi.unstubAllEnvs(); }
  });
  it("repairs a renamed app using saved targets and the frozen vault fallback", async () => {
    findAppRequest.mockResolvedValue({
      ...appRequest, appName: "New Display Name", infrastructureName: "Campus Dashboard",
      azureWebAppName: "original-web", azureDatabaseName: "original_db", azureManagedIdentityName: "original-id",
      azureResourceGroup: "original-rg", azureAppServicePlan: "original-plan", azurePostgresServer: "original-postgres",
      azureKeyVaultName: null, azureKeyVaultUri: null,
    });
    const deps = createDeps();
    await repairPublishingSetup(appRequest.id, deps);
    expect(deps.arm.putWebApp).toHaveBeenCalledWith(expect.objectContaining({ name: "original-web", resourceGroup: "original-rg" }));
    expect(deps.arm.putPostgresDatabase).toHaveBeenCalledWith(expect.objectContaining({ databaseName: "original_db", serverName: "original-postgres" }));
    expect(deps.arm.putUserAssignedIdentity).toHaveBeenCalledWith(expect.objectContaining({ name: "original-id" }));
    expect(deps.arm.putKeyVault).toHaveBeenCalledWith(expect.objectContaining({ name: "kv-campus-dashboa-req123" }));
    expect(vi.mocked(deps.createKeyVaultClient).mock.results[0].value.setSecret).toHaveBeenCalledWith({ name: "CU-LAUNCH-DATABASE-URL", value: expect.stringContaining("@original-postgres.postgres.database.azure.com:5432/original_db?") });
    expect(deps.arm.putAppSettings).toHaveBeenCalledWith(expect.objectContaining({ name: "original-web", settings: expect.objectContaining({ AUTH_URL: "https://app-campus-dashboard.azurewebsites.net" }) }));
    expect(deps.github.setActionsSecret).toHaveBeenCalledWith(expect.objectContaining({ secretName: "AZURE_WEBAPP_NAME", secretValue: "original-web" }));
  });
  it.each([[], "bad", 42])("rejects malformed legacy configuration %j before provider access", async submittedConfig => {
    const deps = createDeps();
    findAppRequest.mockResolvedValue({ ...appRequest, submittedConfig });
    await expect(preflightPublishingSetup("req_123", deps)).rejects.toThrow(/selection|configuration/i);
    expect(deps.arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(deps.arm.putWebApp).not.toHaveBeenCalled();
  });

  it("retains the new database target if later web app repair fails", async () => {
    findAppRequest.mockResolvedValue({ ...noFeatureAppRequest,
      submittedConfig: { ...noFeatureAppRequest.submittedConfig, databaseProvider: "postgresql" } });
    const deps = createDeps();
    vi.mocked(deps.arm.putWebApp).mockRejectedValue(new Error("web app unavailable"));
    await expect(repairPublishingSetup("req_123", deps)).rejects.toThrow();
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ azurePostgresServer: deps.config.postgresServer,
        azureDatabaseName: expect.stringMatching(/^db_/) }),
    }));
  });
  it("retains PostgreSQL cleanup details when MCP enrollment blocks repair", async () => {
    findAppRequest.mockResolvedValue({...noFeatureAppRequest,template:{slug:"mcp-server"},submittedConfig:{databaseProvider:"postgresql",entraLogin:true}});
    const deps=createDeps({ensureMcpIdentity:vi.fn().mockRejectedValue(new Error("enrollment required"))});
    await expect(repairPublishingSetup("req_123",deps)).rejects.toThrow();
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({azurePostgresServer:deps.config.postgresServer,azureDatabaseName:expect.stringMatching(/^db_/)})}));
  });
  it.each(["none","postgresql"] as const)("repairs MCP %s settings through the shared database provisioning path", async (databaseProvider) => {
    findAppRequest.mockResolvedValue({...noFeatureAppRequest,template:{slug:"mcp-server"},submittedConfig:{databaseProvider,entraLogin:true}});
    const mcpSettings={MCP_RESOURCE_URL:"https://app-campus-dashboard.azurewebsites.net/api/mcp"};
    const deps=createDeps({ensureMcpIdentity:vi.fn().mockResolvedValue(mcpSettings),getMcpIdentitySettings:vi.fn().mockResolvedValue(mcpSettings)});
    await repairPublishingSetup("req_123",deps);
    expect(deps.arm.putPostgresDatabase).toHaveBeenCalledTimes(databaseProvider === "postgresql" ? 1 : 0);
    const settings=vi.mocked(deps.arm.putAppSettings).mock.calls[0][0].settings;
    expect(settings).toMatchObject(mcpSettings);
    if (databaseProvider === "postgresql") expect(settings.DATABASE_URL).toBe(keyVaultReference(vaultUri,"CU_LAUNCH_DATABASE_URL"));
    else expect(settings).not.toHaveProperty("DATABASE_URL");
    expect(settings).not.toHaveProperty("AUTH_SECRET");
    expect(deps.graph.ensureRedirectUri).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.mocked(prisma.$transaction).mockReset();
    vi.mocked(prisma.$transaction).mockImplementation(
      ((input: unknown) =>
        typeof input === "function"
          ? (input as (tx: typeof prisma) => Promise<unknown>)(prisma)
          : Promise.all(input as Promise<unknown>[])) as typeof prisma.$transaction,
    );
    findAppRequest.mockReset();
    vi.mocked(prisma.appRequest.update).mockReset();
    vi.mocked(prisma.appRequest.updateMany).mockReset();
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.publishSetupCheck.upsert).mockReset();
    vi.mocked(prisma.publishSetupCheck.upsert).mockResolvedValue(
      {} as Awaited<ReturnType<typeof prisma.publishSetupCheck.upsert>>,
    );
    vi.mocked(prisma.publishSetupCheck.deleteMany).mockReset();
    vi.mocked(prisma.publishSetupCheck.deleteMany).mockResolvedValue({
      count: 0,
    } as Awaited<ReturnType<typeof prisma.publishSetupCheck.deleteMany>>);
    findAppRequest.mockResolvedValue(appRequest);
  });

  it("migrates legacy managed credentials to vault references during repair", async () => {
    findAppRequest.mockResolvedValue({ ...fastApiWithDatabaseAndEntraAppRequest, azureKeyVaultName: null, azureKeyVaultUri: null });
    const deps = createDeps();
    vi.mocked(deps.arm.getAppSettings).mockResolvedValueOnce({ exists: true, settings: {
      DATABASE_URL: "postgresql://old", AUTH_SECRET: "old-auth", AUTH_MICROSOFT_ENTRA_ID_SECRET: "old-client", EXISTING_CUSTOM_SETTING: "keep-me",
    } });
    const setSecret = vi.fn().mockResolvedValue(undefined);
    vi.mocked(deps.createKeyVaultClient).mockReturnValue({ readDatabaseUrl: vi.fn(), setSecret });
    await repairPublishingSetup("req_123", deps);
    expect(setSecret).toHaveBeenCalledTimes(3);
    const settings = vi.mocked(deps.arm.putAppSettings).mock.calls[0][0].settings;
    expect(settings.DATABASE_URL).toContain("@Microsoft.KeyVault(");
    expect(settings.AUTH_SECRET).toContain("/AUTH-SECRET)");
    expect(settings.AUTH_MICROSOFT_ENTRA_ID_SECRET).toContain("/AUTH-MICROSOFT-ENTRA-ID-SECRET)");
    expect(settings.EXISTING_CUSTOM_SETTING).toBe("keep-me");
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ azureKeyVaultUri: vaultUri }) }));
  });

  it("flags plaintext managed credentials without putting values in check metadata", async () => {
    findAppRequest.mockResolvedValue(fastApiWithDatabaseAndEntraAppRequest);
    const deps = createDeps();
    const current = await deps.arm.getAppSettings({ resourceGroup: deps.config.resourceGroup, name: "app-campus-api-req123" });
    current.settings.DATABASE_URL = "postgresql://example";
    current.settings.AUTH_SECRET = "auth-secret";
    current.settings.AUTH_MICROSOFT_ENTRA_ID_SECRET = "entra-client-secret";
    current.settings.SCM_DO_BUILD_DURING_DEPLOYMENT = "true";
    current.settings.ENABLE_ORYX_BUILD = "true";
    delete (current.settings as Record<string, string>).WEBSITE_RUN_FROM_PACKAGE;
    vi.mocked(deps.arm.getAppSettings).mockResolvedValue(current);
    const result = await preflightPublishingSetup("req_123", deps);
    const check = result.checks.find((item) => item.checkKey === "azure_app_settings");
    expect(check?.status).toBe("FAIL");
    expect(JSON.stringify(check)).not.toContain("entra-client-secret");
    expect(JSON.stringify(check)).not.toContain("postgresql://example");
  });

  it("leaves app settings untouched if a managed secret cannot be stored during repair", async () => {
    const deps = createDeps();
    vi.mocked(deps.createKeyVaultClient).mockReturnValue({ readDatabaseUrl: vi.fn(), setSecret: vi.fn().mockRejectedValue(new Error("Azure Key Vault request failed: 403")) });
    await expect(repairPublishingSetup("req_123", deps)).rejects.toThrow("Azure Key Vault request failed: 403");
    expect(deps.arm.putAppSettings).not.toHaveBeenCalled();
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ publishingSetupStatus: "BLOCKED" }) }));
  });

  it.each(["raw-secret", "@Microsoft.KeyVault(SecretUri=https://other.vault.azure.net/secrets/AUTH-SECRET)", ""])("rejects an unsafe managed reference (%s)", async (authSecret) => {
    const deps = createDeps();
    const settings = (await deps.arm.getAppSettings({ resourceGroup: deps.config.resourceGroup, name: "app-campus-api-req123" })).settings;
    vi.mocked(deps.arm.getAppSettings).mockResolvedValue({ exists: true, settings: { ...settings, AUTH_SECRET: authSecret } });
    const result = await preflightPublishingSetup("req_123", deps);
    expect(result.checks.find((item) => item.checkKey === "azure_app_settings")).toEqual(expect.objectContaining({ status: "FAIL", metadata: expect.objectContaining({ mismatchedSettingNames: ["AUTH_SECRET"] }) }));
  });

  it("stops before the next repair mutation when actor access is revoked", async () => {
    findAppRequest.mockResolvedValue(
      fastApiWithDatabaseAndEntraAppRequest,
    );
    const deps = createDeps();
    const authorizeProviderMutation = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("App request not found."));

    await expect(
      repairPublishingSetup("req_123", deps, {
        authorizeProviderMutation,
      }),
    ).rejects.toThrow("App request not found.");

    expect(deps.arm.putPostgresDatabase).toHaveBeenCalledTimes(1);
    expect(deps.arm.putWebApp).not.toHaveBeenCalled();
    expect(deps.arm.putAppSettings).not.toHaveBeenCalled();
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary: expect.any(String),
      }),
    });
  });

  it("marks setup ready when preflight checks pass", async () => {
    const deps = createDeps();

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledTimes(7);
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "READY",
        publishingSetupErrorSummary: null,
      }),
    });
    expect(deps.arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(deps.arm.putWebApp).not.toHaveBeenCalled();
    expect(deps.arm.putAppSettings).not.toHaveBeenCalled();
    expect(deps.graph.ensureRedirectUri).not.toHaveBeenCalled();
    expect(deps.arm.ensureFederatedIdentityCredential).not.toHaveBeenCalled();
    expect(deps.github.deleteActionsSecret).not.toHaveBeenCalled();
    expect(deps.github.setActionsSecret).not.toHaveBeenCalled();
  });

  it("accepts the expected subject when the credential has a different name", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        listFederatedIdentityCredentials: vi.fn().mockResolvedValue([
          {
            name: "manually-repaired-campus-dashboard",
            issuer: "https://token.actions.githubusercontent.com",
            subject:
              "repo:cedarville-it/campus-dashboard:ref:refs/heads/main",
            audiences: ["api://AzureADTokenExchange"],
          },
        ]),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({ publishingSetupStatus: "READY" }),
    });
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "github_federated_credential",
          status: "PASS",
          metadata: expect.objectContaining({
            credentialName: "manually-repaired-campus-dashboard",
          }),
        }),
      }),
    );
  });

  it("marks setup needs repair when the deploy identity is missing", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getUserAssignedIdentity: vi.fn().mockResolvedValue({ exists: false }),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(deps.arm.listFederatedIdentityCredentials).not.toHaveBeenCalled();
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary: "Deployment identity is missing.",
      }),
    });
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "github_federated_credential",
          status: "FAIL",
          metadata: {
            managedIdentityName: "id-campus-dashboard-req123",
            credentialName: "github-campus-dashboard-req123",
            subject: "repo:cedarville-it/campus-dashboard:ref:refs/heads/main",
            repairable: true,
          },
        }),
      }),
    );
  });

  it("marks setup needs repair when the deploy identity credential is stale", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        listFederatedIdentityCredentials: vi.fn().mockResolvedValue([
          {
            name: "github-campus-dashboard-req123",
            issuer: "https://token.actions.githubusercontent.com",
            subject: "repo:cedarville-it/old-name:ref:refs/heads/main",
            audiences: ["api://AzureADTokenExchange"],
          },
        ]),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "github_federated_credential",
          status: "FAIL",
          message: "GitHub OIDC federated credential is missing or stale.",
          metadata: {
            managedIdentityName: "id-campus-dashboard-req123",
            credentialName: "github-campus-dashboard-req123",
            subject: "repo:cedarville-it/campus-dashboard:ref:refs/heads/main",
            repairable: true,
          },
        }),
      }),
    );
  });

  it("marks setup needs repair when a required secret is missing", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      github: {
        ...baseDeps.github,
        getActionsSecret: vi.fn().mockResolvedValue({ exists: false }),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary:
          "Required GitHub Actions secrets are missing.",
      }),
    });
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "github_actions_secrets",
          metadata: {
            missingSecretNames: [
              "AZURE_CLIENT_ID",
              "AZURE_TENANT_ID",
              "AZURE_SUBSCRIPTION_ID",
              "AZURE_WEBAPP_NAME",
            ],
            repairable: true,
          },
        }),
      }),
    );
  });

  it("marks setup needs repair when required Azure app settings are missing", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            DATABASE_URL: keyVaultReference(vaultUri, "CU_LAUNCH_DATABASE_URL"),
            NODE_ENV: "production",
          },
        }),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary:
          "Required Azure App Service settings are missing.",
      }),
    });
  });

  it("skips database and Entra setup checks when features are disabled", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            NODE_ENV: "production",
            SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
            ENABLE_ORYX_BUILD: "false",
            SCM_MAX_ZIP_PACKAGE_COUNT: "2",
            WEBSITE_RUN_FROM_PACKAGE: "1",
          },
        }),
      },
    });
    findAppRequest.mockResolvedValue(
      noFeatureAppRequest,
    );

    await preflightPublishingSetup("req_123", deps);

    expect(deps.graph.hasRedirectUri).not.toHaveBeenCalled();
    expect(prisma.publishSetupCheck.deleteMany).toHaveBeenCalledWith({
      where: {
        appRequestId: "req_123",
        checkKey: {
          notIn: expect.not.arrayContaining(["entra_redirect_uri"]),
        },
      },
    });
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "READY",
        publishingSetupErrorSummary: null,
      }),
    });
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "entra_redirect_uri",
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_resource_access",
          metadata: expect.not.objectContaining({
            databaseName: expect.any(String),
          }),
        }),
      }),
    );
  });

  it("preflights imported FastAPI setup without database or Entra checks", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            NODE_ENV: "production",
            SCM_DO_BUILD_DURING_DEPLOYMENT: "true",
            ENABLE_ORYX_BUILD: "true",
            SCM_MAX_ZIP_PACKAGE_COUNT: "2",
          },
        }),
      },
    });
    findAppRequest.mockResolvedValue(
      importedFastApiAppRequest,
    );

    await preflightPublishingSetup("req_123", deps);

    expect(deps.graph.hasRedirectUri).not.toHaveBeenCalled();
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_resource_access",
          metadata: expect.not.objectContaining({
            databaseName: expect.any(String),
          }),
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_app_settings",
          status: "PASS",
          metadata: expect.objectContaining({
            settingNames: [
              "NODE_ENV",
              "SCM_DO_BUILD_DURING_DEPLOYMENT",
              "ENABLE_ORYX_BUILD",
              "SCM_MAX_ZIP_PACKAGE_COUNT",
            ],
          }),
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "entra_redirect_uri",
        }),
      }),
    );
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "READY",
        publishingSetupErrorSummary: null,
      }),
    });
  });

  it("requires repair when a FastAPI app still runs from a package", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            NODE_ENV: "production",
            SCM_DO_BUILD_DURING_DEPLOYMENT: "true",
            ENABLE_ORYX_BUILD: "true",
            SCM_MAX_ZIP_PACKAGE_COUNT: "2",
            WEBSITE_RUN_FROM_PACKAGE: "1",
          },
        }),
      },
    });
    findAppRequest.mockResolvedValue(
      importedFastApiAppRequest,
    );

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_app_settings",
          status: "FAIL",
          metadata: expect.objectContaining({
            mismatchedSettingNames: ["WEBSITE_RUN_FROM_PACKAGE"],
            repairable: true,
          }),
        }),
      }),
    );
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "NEEDS_REPAIR",
      }),
    });
  });

  it("preflights imported http.server setup without database or Entra checks", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            NODE_ENV: "production",
            SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
            ENABLE_ORYX_BUILD: "false",
            SCM_MAX_ZIP_PACKAGE_COUNT: "2",
            WEBSITE_RUN_FROM_PACKAGE: "1",
          },
        }),
      },
    });
    findAppRequest.mockResolvedValue(
      readyImportedHttpServerRequest,
    );

    await preflightPublishingSetup("req_123", deps);

    expect(deps.graph.hasRedirectUri).not.toHaveBeenCalled();
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_resource_access",
          metadata: expect.not.objectContaining({
            databaseName: expect.any(String),
          }),
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_app_settings",
          status: "PASS",
          metadata: expect.objectContaining({
            settingNames: [
              "NODE_ENV",
              "SCM_DO_BUILD_DURING_DEPLOYMENT",
              "ENABLE_ORYX_BUILD",
              "WEBSITE_RUN_FROM_PACKAGE",
              "SCM_MAX_ZIP_PACKAGE_COUNT",
            ],
          }),
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "entra_redirect_uri",
        }),
      }),
    );
  });

  it("preflights generated FastAPI setup with the FastAPI auth callback path", async () => {
    findAppRequest.mockResolvedValue(
      fastApiWithEntraAppRequest,
    );
    const deps = createDeps();

    await preflightPublishingSetup("req_123", deps);

    expect(deps.graph.hasRedirectUri).toHaveBeenCalledWith({
      applicationObjectId: "entra-object-id",
      redirectUri: "https://app-campus-dashboard.azurewebsites.net/auth/callback",
    });
  });

  it("preflights generated FastAPI setup with PostgreSQL and the FastAPI auth callback path", async () => {
    findAppRequest.mockResolvedValue(
      fastApiWithDatabaseAndEntraAppRequest,
    );
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            DATABASE_URL: keyVaultReference(vaultUri, "CU_LAUNCH_DATABASE_URL"),
            AUTH_URL: "https://app-campus-dashboard.azurewebsites.net",
            NEXTAUTH_URL: "https://app-campus-dashboard.azurewebsites.net",
            AUTH_SECRET: keyVaultReference(vaultUri, "AUTH_SECRET"),
            AUTH_MICROSOFT_ENTRA_ID_ID: "entra-client-id",
            AUTH_MICROSOFT_ENTRA_ID_SECRET: keyVaultReference(vaultUri, "AUTH_MICROSOFT_ENTRA_ID_SECRET"),
            AUTH_MICROSOFT_ENTRA_ID_ISSUER:
              "https://login.microsoftonline.com/tenant/v2.0",
            NODE_ENV: "production",
            SCM_DO_BUILD_DURING_DEPLOYMENT: "true",
            ENABLE_ORYX_BUILD: "true",
            SCM_MAX_ZIP_PACKAGE_COUNT: "2",
          },
        }),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(deps.graph.hasRedirectUri).toHaveBeenCalledWith({
      applicationObjectId: "entra-object-id",
      redirectUri: "https://app-campus-dashboard.azurewebsites.net/auth/callback",
    });
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_resource_access",
          metadata: expect.objectContaining({
            databaseName: "db_campus_api_req123",
          }),
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_app_settings",
          status: "PASS",
          metadata: expect.objectContaining({
            settingNames: expect.arrayContaining([
              "DATABASE_URL",
              "AUTH_URL",
              "NEXTAUTH_URL",
              "AUTH_SECRET",
              "AUTH_MICROSOFT_ENTRA_ID_ID",
              "AUTH_MICROSOFT_ENTRA_ID_SECRET",
              "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
            ]),
          }),
        }),
      }),
    );
  });

  it("marks setup needs repair when a public Azure app setting is stale", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            DATABASE_URL: "postgresql://stale-secret",
            AUTH_URL: "https://old-campus-dashboard.azurewebsites.net",
            NEXTAUTH_URL: "https://app-campus-dashboard.azurewebsites.net",
            AUTH_SECRET: "stale-secret",
            AUTH_MICROSOFT_ENTRA_ID_ID: "entra-client-id",
            AUTH_MICROSOFT_ENTRA_ID_SECRET: "stale-secret",
            AUTH_MICROSOFT_ENTRA_ID_ISSUER:
              "https://login.microsoftonline.com/tenant/v2.0",
            NODE_ENV: "production",
            SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
            ENABLE_ORYX_BUILD: "false",
            SCM_MAX_ZIP_PACKAGE_COUNT: "2",
            WEBSITE_RUN_FROM_PACKAGE: "1",
          },
        }),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary:
          "Azure App Service settings need to be refreshed.",
      }),
    });
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "azure_app_settings",
          status: "FAIL",
          message: "Azure App Service settings need to be refreshed.",
          metadata: {
            webAppName: "app-campus-dashboard-req123",
            mismatchedSettingNames: ["AUTH_URL", "DATABASE_URL", "AUTH_SECRET", "AUTH_MICROSOFT_ENTRA_ID_SECRET"],
            repairable: true,
          },
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          metadata: expect.objectContaining({
            actualValue: expect.any(String),
            expectedValue: expect.any(String),
          }),
        }),
      }),
    );
    const azureSettingsCall = vi
      .mocked(prisma.publishSetupCheck.upsert)
      .mock.calls.find(
        ([input]) => input.create.checkKey === "azure_app_settings",
      )?.[0];
    expect(JSON.stringify(azureSettingsCall?.create.metadata)).not.toContain(
      "stale-secret",
    );
  });

  it("marks workflow dispatch readiness pass only when static dispatch proof exists", async () => {
    await preflightPublishingSetup("req_123", createDeps());

    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "github_workflow_dispatch",
          status: "PASS",
          message: "Workflow dispatch can be attempted from the default branch.",
          metadata: {
            branch: "main",
            workflowPath: ".github/workflows/deploy-azure-app-service.yml",
          },
        }),
      }),
    );
  });

  it.each([
    ["inline scalar", "name: Deploy\non: workflow_dispatch\n"],
    ["inline sequence", "name: Deploy\non: [workflow_dispatch, push]\n"],
    ["double-quoted on key", 'name: Deploy\n"on":\n  workflow_dispatch:\n'],
    ["single-quoted on key", "name: Deploy\n'on':\n  workflow_dispatch:\n"],
    [
      "indented mapping",
      "name: Deploy\non:\n  workflow_dispatch:\n  push:\n    branches: [main]\n",
    ],
    ["indented scalar", "name: Deploy\non:\n  workflow_dispatch\n"],
    [
      "block sequence",
      "name: Deploy\non:\n  - workflow_dispatch\n  - push\n",
    ],
    [
      "quoted direct child mapping",
      'name: Deploy\non:\n  "workflow_dispatch":\n',
    ],
    [
      "quoted block sequence item",
      'name: Deploy\non:\n  - "workflow_dispatch"\n  - push\n',
    ],
  ])("accepts top-level workflow dispatch trigger via %s", async (_label, workflow) => {
    const baseDeps = createDeps();
    const deps = createDeps({
      github: {
        ...baseDeps.github,
        readRepositoryTextFiles: vi.fn().mockResolvedValue({
          ".github/workflows/deploy-azure-app-service.yml": workflow,
        }),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "READY",
        publishingSetupErrorSummary: null,
      }),
    });
  });

  it.each([
    [
      "commented trigger",
      "name: Deploy\non:\n  push:\n    branches: [main]\n# workflow_dispatch:\n",
    ],
    [
      "nested job env",
      "name: Deploy\non:\n  push:\n    branches: [main]\njobs:\n  deploy:\n    env:\n      EVENT_NAME: workflow_dispatch:\n",
    ],
    [
      "nested under push",
      "name: Deploy\non:\n  push:\n    branches: [main]\n    workflow_dispatch:\n",
    ],
  ])("does not accept %s as workflow dispatch proof", async (_label, workflow) => {
    const baseDeps = createDeps();
    const deps = createDeps({
      github: {
        ...baseDeps.github,
        readRepositoryTextFiles: vi.fn().mockResolvedValue({
          ".github/workflows/deploy-azure-app-service.yml": workflow,
        }),
      },
    });

    await preflightPublishingSetup("req_123", deps);

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: expect.objectContaining({
        publishingSetupStatus: "BLOCKED",
        publishingSetupErrorSummary:
          "Deployment workflow is missing a workflow_dispatch trigger.",
      }),
    });
    expect(prisma.publishSetupCheck.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          checkKey: "github_workflow_dispatch",
          status: "FAIL",
          message:
            "Deployment workflow is missing a workflow_dispatch trigger.",
          metadata: {
            workflowPath: ".github/workflows/deploy-azure-app-service.yml",
            branch: "main",
            repairable: false,
          },
        }),
      }),
    );
  });

  it("repairs setup without dispatching a deployment workflow", async () => {
    const deps = createDeps();

    await repairPublishingSetup("req_123", deps);

    expect(deps.github.deleteActionsSecret).toHaveBeenCalledTimes(4);
    expect(deps.github.setActionsSecret).toHaveBeenCalledTimes(4);
    for (const secretName of [
      "AZURE_CLIENT_ID",
      "AZURE_TENANT_ID",
      "AZURE_SUBSCRIPTION_ID",
      "AZURE_WEBAPP_NAME",
    ]) {
      expect(deps.github.deleteActionsSecret).toHaveBeenCalledWith(
        expect.objectContaining({ secretName }),
      );
      expect(deps.github.setActionsSecret).toHaveBeenCalledWith(
        expect.objectContaining({ secretName }),
      );
    }
    expect(deps.arm.putUserAssignedIdentity).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "id-campus-dashboard-req123",
      location: "eastus",
      tags: expect.objectContaining({
        managedBy: "cu-app-portal",
        appRequestId: "req_123",
      }),
    });
    expect(deps.arm.putRoleAssignment).toHaveBeenCalledWith({
      scope:
        "/subscriptions/sub-id/resourceGroups/rg-cu-apps-published/providers/Microsoft.Web/sites/app-campus-dashboard-req123",
      roleDefinitionId: "de139f84-1756-47ae-9be6-808fbbe84772",
      principalId: "identity-principal",
    });
    expect(deps.arm.ensureFederatedIdentityCredential).toHaveBeenCalledWith({
      appRequestId: appRequest.id,
      resourceGroup: "rg-cu-apps-published",
      identityName: "id-campus-dashboard-req123",
      name: "github-campus-dashboard-req123",
      subject: "repo:cedarville-it/campus-dashboard:ref:refs/heads/main",
    });
    expect(deps.github.setActionsSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        secretName: "AZURE_CLIENT_ID",
        secretValue: "identity-client-id",
      }),
    );
    expect(deps.arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "NODE|24-lts",
        startupCommand: "npm start",
      }),
    );
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        azureManagedIdentityName: "id-campus-dashboard-req123",
        azureManagedIdentityClientId: "identity-client-id",
      }),
    });
    expect("dispatchWorkflow" in deps.github).toBe(false);
    expect(prisma.appRequest.updateMany).toHaveBeenLastCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        publishingSetupStatus: "READY",
        publishingSetupErrorSummary: null,
      }),
    });
  });

  it("does not rewrite the repairing state after the action already claimed it", async () => {
    const deps = createDeps();
    const setupRepairToken = "claim-1";

    await repairPublishingSetup("req_123", deps, {
      statusAlreadyClaimed: true,
      setupRepairToken,
    });

    expect(prisma.appRequest.update).not.toHaveBeenCalledWith({
      where: { id: "req_123" },
      data: {
        publishingSetupStatus: "REPAIRING",
        publishingSetupErrorSummary: null,
      },
    });
    expect(deps.arm.putWebApp).toHaveBeenCalledTimes(1);
  });

  it("treats a lost claim after successful external repair as stale without persisting final results", async () => {
    const deps = createDeps();
    const setupRepairToken = "claim-1";
    vi.mocked(prisma.appRequest.updateMany)
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(
      repairPublishingSetup("req_123", deps, {
        statusAlreadyClaimed: true,
        setupRepairToken,
      }),
    ).rejects.toThrow(/no longer current/i);

    expect(deps.arm.putWebApp).toHaveBeenCalledTimes(1);
    expect(prisma.appRequest.updateMany).toHaveBeenNthCalledWith(5, {
      where: {
        id: "req_123",
        publishingSetupStatus: "REPAIRING",
        setupRepairToken,
      },
      data: expect.objectContaining({
        azureWebAppName: "app-campus-dashboard-req123",
      }),
    });
    expect(prisma.publishSetupCheck.deleteMany).not.toHaveBeenCalled();
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalled();
  });

  it("does not persist preflight status or checks after a claimed repair loses ownership", async () => {
    const deps = createDeps();
    const setupRepairToken = "claim-1";
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValueOnce({ count: 0 });

    await expect(
      preflightPublishingSetup("req_123", deps, { setupRepairToken }),
    ).rejects.toThrow(/no longer current/i);

    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: "req_123",
        publishingSetupStatus: "REPAIRING",
        setupRepairToken,
      },
      data: expect.objectContaining({ publishingSetupStatus: "READY" }),
    });
    expect(prisma.publishSetupCheck.deleteMany).not.toHaveBeenCalled();
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalled();
  });

  it("does not persist repaired resource fields after the attempt loses its claim", async () => {
    const deps = createDeps();
    const setupRepairToken = "claim-1";
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValueOnce({ count: 0 });

    await expect(
      repairPublishingSetup("req_123", deps, {
        statusAlreadyClaimed: true,
        setupRepairToken,
      }),
    ).rejects.toThrow(/no longer current/i);

    expect(prisma.appRequest.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          azureWebAppName: "app-campus-dashboard-req123",
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalled();
  });

  it("does not persist failure classification after the attempt loses its claim", async () => {
    const baseDeps = createDeps();
    const providerError = new Error("provider repair failed");
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        putWebApp: vi.fn().mockRejectedValue(providerError),
      },
    });
    const setupRepairToken = "claim-1";
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValueOnce({ count: 0 });

    await expect(
      repairPublishingSetup("req_123", deps, {
        statusAlreadyClaimed: true,
        setupRepairToken,
      }),
    ).rejects.toThrow(/no longer current/i);

    expect(prisma.appRequest.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          publishingSetupErrorSummary: expect.any(String),
        }),
      }),
    );
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalled();
  });

  it("replaces a legacy credential with the immutable repository subject", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      github: {
        ...baseDeps.github,
        getRepositoryOidcIdentity: vi.fn().mockResolvedValue({
          owner: "cu-app-portal-repos",
          ownerId: "280105215",
          repository: "slide-show-inator",
          repositoryId: "1330196457",
          useImmutableSubject: true,
        }),
      },
    });
    findAppRequest.mockResolvedValue(
      {
        ...appRequest,
        repositoryOwner: "cu-app-portal-repos",
        repositoryName: "slide-show-inator",
      },
    );

    await repairPublishingSetup("req_123", deps);

    expect(deps.arm.ensureFederatedIdentityCredential).toHaveBeenCalledWith({
      appRequestId: appRequest.id,
      resourceGroup: "rg-cu-apps-published",
      identityName: "id-campus-dashboard-req123",
      name: "github-campus-dashboard-req123",
      subject:
        "repo:cu-app-portal-repos@280105215/slide-show-inator@1330196457:ref:refs/heads/main",
    });
  });

  it("uses the template runtime when repairing a FastAPI app", async () => {
    const deps = createDeps();
    findAppRequest.mockResolvedValue(
      fastApiAppRequest,
    );

    await repairPublishingSetup("req_123", deps);

    expect(deps.arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "PYTHON|3.14",
        startupCommand:
          "python -m gunicorn main:app -k uvicorn.workers.UvicornWorker",
      }),
    );
  });

  it("uses imported FastAPI runtime and skips database/auth repair", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            DATABASE_URL: "postgresql://stale",
            AUTH_URL: "https://stale-campus-dashboard.azurewebsites.net",
            NEXTAUTH_URL: "https://stale-campus-dashboard.azurewebsites.net",
            AUTH_SECRET: "custom-auth-secret",
            AUTH_MICROSOFT_ENTRA_ID_ID: "custom-client-id",
            AUTH_MICROSOFT_ENTRA_ID_SECRET: "custom-client-secret",
            AUTH_MICROSOFT_ENTRA_ID_ISSUER:
              "https://login.microsoftonline.com/custom/v2.0",
            SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
            ENABLE_ORYX_BUILD: "false",
            SCM_MAX_ZIP_PACKAGE_COUNT: "2",
            WEBSITE_RUN_FROM_PACKAGE: "1",
            EXISTING_CUSTOM_SETTING: "keep-me",
          },
        }),
      },
    });
    findAppRequest.mockResolvedValue(
      importedFastApiAppRequest,
    );

    await repairPublishingSetup("req_123", deps);

    expect(deps.arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(deps.arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "PYTHON|3.14",
        startupCommand:
          "python -m gunicorn main:app -k uvicorn.workers.UvicornWorker",
      }),
    );
    expect(deps.graph.ensureRedirectUri).not.toHaveBeenCalled();
    expect(deps.arm.putAppSettings).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "app-campus-api-req123",
      settings: {
        EXISTING_CUSTOM_SETTING: "keep-me",
        CU_LAUNCH_APP_ID: "req_123",
        NODE_ENV: "production",
        SCM_DO_BUILD_DURING_DEPLOYMENT: "true",
        ENABLE_ORYX_BUILD: "true",
        SCM_MAX_ZIP_PACKAGE_COUNT: "2",
      },
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        azureDatabaseName: null,
      }),
    });
  });

  it("uses imported http.server runtime and skips database/auth repair", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn()
          .mockResolvedValueOnce({
            exists: true,
            settings: {
              DATABASE_URL: "postgresql://stale",
              AUTH_URL: "https://stale-campus-dashboard.azurewebsites.net",
              NEXTAUTH_URL: "https://stale-campus-dashboard.azurewebsites.net",
              AUTH_SECRET: "custom-auth-secret",
              AUTH_MICROSOFT_ENTRA_ID_ID: "custom-client-id",
              AUTH_MICROSOFT_ENTRA_ID_SECRET: "custom-client-secret",
              AUTH_MICROSOFT_ENTRA_ID_ISSUER:
                "https://login.microsoftonline.com/custom/v2.0",
              EXISTING_CUSTOM_SETTING: "keep-me",
            },
          })
          .mockResolvedValueOnce({
            exists: true,
            settings: {
              EXISTING_CUSTOM_SETTING: "keep-me",
              NODE_ENV: "production",
              SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
              ENABLE_ORYX_BUILD: "false",
              SCM_MAX_ZIP_PACKAGE_COUNT: "2",
              WEBSITE_RUN_FROM_PACKAGE: "1",
            },
          }),
      },
    });
    findAppRequest.mockResolvedValue(
      readyImportedHttpServerRequest,
    );

    const result = await repairPublishingSetup("req_123", deps);

    expect(deps.arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(deps.arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "PYTHON|3.14",
        startupCommand: "python app-portal/http_server_start.py",
      }),
    );
    expect(deps.graph.ensureRedirectUri).not.toHaveBeenCalled();
    expect(deps.arm.putAppSettings).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "app-campus-static-site-req123",
      settings: {
        EXISTING_CUSTOM_SETTING: "keep-me",
        CU_LAUNCH_APP_ID: "req_123",
        NODE_ENV: "production",
        SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
        ENABLE_ORYX_BUILD: "false",
        SCM_MAX_ZIP_PACKAGE_COUNT: "2",
        WEBSITE_RUN_FROM_PACKAGE: "1",
      },
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        azureDatabaseName: null,
      }),
    });
    expect(result.setupStatus).toBe("READY");
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        publishingSetupStatus: "READY",
        publishingSetupErrorSummary: null,
      }),
    });
  });

  it("fails safely when a generated app template is missing during preflight", async () => {
    const deps = createDeps();
    findAppRequest.mockResolvedValue(
      {
        ...appRequest,
        template: { slug: "renamed-generated-template" },
      },
    );

    await expect(preflightPublishingSetup("req_123", deps)).rejects.toThrow(
      'Template "renamed-generated-template" is not configured for publishing setup.',
    );

    expect(deps.arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(deps.arm.putWebApp).not.toHaveBeenCalled();
    expect(deps.arm.putAppSettings).not.toHaveBeenCalled();
    expect(deps.graph.ensureRedirectUri).not.toHaveBeenCalled();
    expect(prisma.publishSetupCheck.upsert).not.toHaveBeenCalled();
  });

  it("repairs setup without database or Entra resources when features are disabled", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn().mockResolvedValue({
          exists: true,
          settings: {
            DATABASE_URL: "postgresql://stale",
            AUTH_URL: "https://stale-campus-dashboard.azurewebsites.net",
            NEXTAUTH_URL: "https://stale-campus-dashboard.azurewebsites.net",
            AUTH_SECRET: "custom-auth-secret",
            AUTH_MICROSOFT_ENTRA_ID_ID: "custom-client-id",
            AUTH_MICROSOFT_ENTRA_ID_SECRET: "custom-client-secret",
            AUTH_MICROSOFT_ENTRA_ID_ISSUER:
              "https://login.microsoftonline.com/custom/v2.0",
            EXISTING_CUSTOM_SETTING: "keep-me",
          },
        }),
      },
    });
    findAppRequest.mockResolvedValue(
      noFeatureAppRequest,
    );

    await repairPublishingSetup("req_123", deps);

    expect(deps.arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(deps.graph.ensureRedirectUri).not.toHaveBeenCalled();
    expect(deps.arm.putAppSettings).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "app-campus-dashboard-req123",
      settings: {
        EXISTING_CUSTOM_SETTING: "keep-me",
        CU_LAUNCH_APP_ID: "req_123",
        NODE_ENV: "production",
        SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
        ENABLE_ORYX_BUILD: "false",
        SCM_MAX_ZIP_PACKAGE_COUNT: "2",
        WEBSITE_RUN_FROM_PACKAGE: "1",
      },
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        azureDatabaseName: null,
      }),
    });
  });

  it("preserves custom primary publish URL and merges app settings during repair", async () => {
    const deps = createDeps();
    findAppRequest.mockResolvedValue(
      {
        ...appRequest,
        primaryPublishUrl: "https://campus-dashboard.cedarville.edu",
      },
    );

    await repairPublishingSetup("req_123", deps);

    expect(deps.arm.putAppSettings).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "app-campus-dashboard-req123",
      settings: expect.objectContaining({
        EXISTING_CUSTOM_SETTING: "keep-me",
        AUTH_URL: "https://campus-dashboard.cedarville.edu",
        NEXTAUTH_URL: "https://campus-dashboard.cedarville.edu",
      }),
    });
    expect(deps.graph.ensureRedirectUri).toHaveBeenCalledWith({
      applicationObjectId: "entra-object-id",
      redirectUri:
        "https://campus-dashboard.cedarville.edu/api/auth/callback/microsoft-entra-id",
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        primaryPublishUrl: "https://campus-dashboard.cedarville.edu",
      }),
    });
  });

  it("repairs generated FastAPI setup with the FastAPI auth callback path", async () => {
    const deps = createDeps();
    findAppRequest.mockResolvedValue(
      {
        ...fastApiWithEntraAppRequest,
        primaryPublishUrl: "https://campus-api.cedarville.edu",
      },
    );

    await repairPublishingSetup("req_123", deps);

    expect(deps.graph.ensureRedirectUri).toHaveBeenCalledWith({
      applicationObjectId: "entra-object-id",
      redirectUri: "https://campus-api.cedarville.edu/auth/callback",
    });
  });

  it("repairs generated FastAPI setup with PostgreSQL and the FastAPI auth callback path", async () => {
    const baseDeps = createDeps();
    const deps = createDeps({
      arm: {
        ...baseDeps.arm,
        getAppSettings: vi.fn()
          .mockResolvedValueOnce({
            exists: true,
            settings: {
              DATABASE_URL: "postgresql://stale",
              AUTH_URL: "https://stale-campus-api.azurewebsites.net",
              NEXTAUTH_URL: "https://stale-campus-api.azurewebsites.net",
              AUTH_SECRET: "old-auth-secret",
              AUTH_MICROSOFT_ENTRA_ID_ID: "old-client-id",
              AUTH_MICROSOFT_ENTRA_ID_SECRET: "old-client-secret",
              AUTH_MICROSOFT_ENTRA_ID_ISSUER:
                "https://login.microsoftonline.com/old/v2.0",
              NODE_ENV: "production",
              SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
              ENABLE_ORYX_BUILD: "false",
              SCM_MAX_ZIP_PACKAGE_COUNT: "2",
              WEBSITE_RUN_FROM_PACKAGE: "1",
              EXISTING_CUSTOM_SETTING: "keep-me",
            },
          })
          .mockResolvedValueOnce({
            exists: true,
            settings: {
              DATABASE_URL:
                keyVaultReference(vaultUri, "CU_LAUNCH_DATABASE_URL"),
              AUTH_URL: "https://campus-api.cedarville.edu",
              NEXTAUTH_URL: "https://campus-api.cedarville.edu",
              AUTH_SECRET: keyVaultReference(vaultUri, "AUTH_SECRET"),
              AUTH_MICROSOFT_ENTRA_ID_ID: "entra-client-id",
              AUTH_MICROSOFT_ENTRA_ID_SECRET: keyVaultReference(vaultUri, "AUTH_MICROSOFT_ENTRA_ID_SECRET"),
              AUTH_MICROSOFT_ENTRA_ID_ISSUER:
                "https://login.microsoftonline.com/tenant/v2.0",
              NODE_ENV: "production",
              SCM_DO_BUILD_DURING_DEPLOYMENT: "true",
              ENABLE_ORYX_BUILD: "true",
              SCM_MAX_ZIP_PACKAGE_COUNT: "2",
              EXISTING_CUSTOM_SETTING: "keep-me",
            },
          }),
      },
    });
    findAppRequest.mockResolvedValue(
      {
        ...fastApiWithDatabaseAndEntraAppRequest,
        primaryPublishUrl: "https://campus-api.cedarville.edu",
      },
    );

    const result = await repairPublishingSetup("req_123", deps);

    expect(deps.arm.putPostgresDatabase).toHaveBeenCalledWith({
      create: expect.any(Function),
      resourceGroup: "rg-cu-apps-published",
      serverName: "psql-cu-apps-published",
      databaseName: "db_campus_api_req123",
      tags: expect.objectContaining({
        appRequestId: "req_123",
      }),
    });
    expect(deps.arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "app-campus-api-req123",
        settings: expect.objectContaining({
          DATABASE_URL:
            keyVaultReference(vaultUri, "CU_LAUNCH_DATABASE_URL"),
          AUTH_URL: "https://campus-api.cedarville.edu",
          NEXTAUTH_URL: "https://campus-api.cedarville.edu",
          AUTH_MICROSOFT_ENTRA_ID_ID: "entra-client-id",
        }),
      }),
    );
    expect(deps.graph.ensureRedirectUri).toHaveBeenCalledWith({
      applicationObjectId: "entra-object-id",
      redirectUri: "https://campus-api.cedarville.edu/auth/callback",
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        azureDatabaseName: "db_campus_api_req123",
        primaryPublishUrl: "https://campus-api.cedarville.edu",
      }),
    });
    expect(result.setupStatus).toBe("READY");
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "req_123", publishingSetupStatus: "REPAIRING", setupRepairToken: expect.any(String) },
      data: expect.objectContaining({
        publishingSetupStatus: "READY",
        publishingSetupErrorSummary: null,
      }),
    });
  });

  it("tags repaired Azure resources with the owner's username", async () => {
    const deps = createDeps();

    await repairPublishingSetup("req_123", deps);

    expect(deps.arm.putPostgresDatabase).toHaveBeenCalledWith({
      create: expect.any(Function),
      resourceGroup: "rg-cu-apps-published",
      serverName: "psql-cu-apps-published",
      databaseName: "db_campus_dashboard_req123",
      tags: expect.objectContaining({
        appRequestId: "req_123",
        ownerUsername: "portalstaff",
      }),
    });
    expect(deps.arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        tags: expect.objectContaining({
          appRequestId: "req_123",
          ownerUsername: "portalstaff",
        }),
      }),
    );
  });
});
