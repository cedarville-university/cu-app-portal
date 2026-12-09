import { describe, expect, it, vi } from "vitest";

import { createAzurePublishRuntime } from "./runtime";
import { planPublishingBundle } from "@/features/repository-imports/publishing-bundle";
import { IMPORTED_NEXT_RUNTIME } from "@/features/repository-imports/compatibility";

const config = {
  resourceGroup: "rg-cu-apps-published",
  appServicePlan: "asp-cu-apps-published",
  postgresServer: "psql-cu-apps-published",
  postgresAdminUser: "portaladmin",
  postgresAdminPassword: "secret",
  location: "eastus2",
  runtimeStack: "NODE|24-lts",
  azureTenantId: "tenant-id",
  azureSubscriptionId: "sub-id",
  authSecret: "auth-secret",
  entraClientId: "entra-client-id",
  entraClientSecret: "entra-client-secret",
  entraIssuer: "https://login.microsoftonline.com/tenant/v2.0",
  entraAppObjectId: "entra-object-id",
} as const;

const readyAppRequest = {
  id: "clx9abc123zzzzzzzzzz",
  appName: "Campus Dashboard",
  infrastructureName: "Campus Dashboard",
  userId: "user-123",
  user: {
    githubUsername: "portalstaff",
    displayName: "Portal Staff",
    email: "portal.staff@example.edu",
  },
  template: { slug: "web-app" },
  supportReference: "CU-123",
  repositoryOwner: "cedarville-it",
  repositoryName: "campus-dashboard",
  repositoryDefaultBranch: "main",
  repositoryStatus: "READY",
  primaryPublishUrl: null as string | null,
};

const readyNoFeatureRequest = {
  ...readyAppRequest,
  submittedConfig: {
    templateSlug: "web-app",
    appName: "Campus Dashboard",
    description: "Campus metrics",
    hostingTarget: "Azure App Service",
    databaseProvider: "none",
    entraLogin: false,
  },
};

const readyImportedAppRequest = {
  ...readyAppRequest,
  template: { slug: "imported-web-app" },
};

const readyImportedFastApiAppRequest = {
  ...readyImportedAppRequest,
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
  ...readyImportedAppRequest,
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

const readyGeneratedFastApiWithEntraRequest = {
  ...readyAppRequest,
  appName: "Campus API",
  infrastructureName: "Campus API",
  template: { slug: "python-fastapi" },
  submittedConfig: {
    templateSlug: "python-fastapi",
    appName: "Campus API",
    description: "Campus API service",
    hostingTarget: "Azure App Service",
    databaseProvider: "none",
    entraLogin: true,
  },
};

const readyGeneratedFastApiWithDatabaseAndEntraRequest = {
  ...readyGeneratedFastApiWithEntraRequest,
  submittedConfig: {
    ...readyGeneratedFastApiWithEntraRequest.submittedConfig,
    databaseProvider: "postgresql",
  },
};

function emptyWorkflowRunsError() {
  return new Error(
    "No GitHub workflow runs found for cedarville-it/campus-dashboard deploy-azure-app-service.yml.",
  );
}

function createDeps({
  appRequest = readyAppRequest as typeof readyAppRequest & {
    infrastructureName?: string;
    azureWebAppName?: string;
    azureDatabaseName?: string;
    azureManagedIdentityName?: string;
    azureResourceGroup?: string;
    azureAppServicePlan?: string;
    azurePostgresServer?: string;
    sourceOfTruth?: string;
    lastPublishedAt?: Date | null;
    deploymentTriggerMode?: "PUSH_TO_DEPLOY" | "PORTAL_DISPATCH";
    submittedConfig?: unknown;
    azureKeyVaultName?: string;
    azureKeyVaultUri?: string;
  },
  environmentVariables = [] as {
    key: string;
    isSecret: boolean;
    value: string | null;
  }[],
  getLatestWorkflowRun = vi.fn().mockRejectedValueOnce(
    emptyWorkflowRunsError(),
  ).mockResolvedValueOnce({
    id: "123",
    url: "https://github.com/org/repo/actions/runs/123",
    status: "queued",
    conclusion: null,
  }),
  getWorkflowRun = vi.fn().mockResolvedValue({
    id: "123",
    url: "https://github.com/org/repo/actions/runs/123",
    status: "completed",
    conclusion: "success",
  }),
} = {}) {
  const arm = {
    appServicePlanId: vi.fn().mockReturnValue("/plans/asp-cu-apps-published"),
    keyVaultId: vi.fn(
      (resourceGroup: string, name: string) =>
        `/subscriptions/sub-id/resourceGroups/${resourceGroup}/providers/Microsoft.KeyVault/vaults/${name}`,
    ),
    putWebApp: vi.fn().mockResolvedValue({
      properties: {
        defaultHostName: "app-campus-dashboard-clx9abc1.azurewebsites.net",
      },
      identity: { principalId: "webapp-principal" },
    }),
    putAppSettings: vi.fn().mockResolvedValue(undefined),
    putPostgresDatabase: vi.fn().mockResolvedValue(undefined),
    putKeyVault: vi.fn().mockResolvedValue({
      vaultUri: "https://kv-campus-dashb-clx9abc1.vault.azure.net",
    }),
    putRoleAssignment: vi.fn().mockResolvedValue(undefined),
    ensureSystemAssignedIdentity: vi
      .fn()
      .mockResolvedValue({ principalId: "webapp-principal" }),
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
    ensureFederatedIdentityCredential: vi.fn().mockResolvedValue(undefined),
  };
  const graph = {
    ensureRedirectUri: vi.fn().mockResolvedValue(undefined),
  };
  const github = {
    readRepositoryTextFiles: vi.fn().mockResolvedValue({
      ".github/workflows/deploy-azure-app-service.yml": "name: Deploy to Azure App Service\non:\n  workflow_dispatch:\nenv:\n  AZURE_WEBAPP_NAME: ${{ secrets.AZURE_WEBAPP_NAME }}\njobs:\n  deploy:\n    steps:\n      - uses: azure/webapps-deploy@v3\n",
    }),
    getBranchHead: vi.fn().mockResolvedValue({ sha: "head-sha" }),
    commitFiles: vi.fn().mockResolvedValue({ commitSha: "trigger-sha" }),
    getRepositoryOidcIdentity: vi.fn().mockResolvedValue({
      owner: "cedarville-it",
      ownerId: "654321",
      repository: "campus-dashboard",
      repositoryId: "123456",
      useImmutableSubject: false,
    }),
    setActionsSecret: vi.fn().mockResolvedValue(undefined),
    dispatchWorkflow: vi.fn().mockResolvedValue(undefined),
    getLatestWorkflowRun,
    getWorkflowRun,
  };
  const prisma = {
    appRequest: {
      findUnique: vi.fn().mockResolvedValue(appRequest),
      update: vi.fn().mockResolvedValue(appRequest),
    },
    appEnvironmentVariable: {
      findMany: vi.fn().mockResolvedValue(environmentVariables),
    },
  };

  return {
    deps: {
      config,
      prisma: prisma as unknown as Parameters<typeof createAzurePublishRuntime>[0]["prisma"],
      arm,
      graph,
      github,
      createKeyVaultClient: vi.fn(() => ({
        setSecret: vi.fn().mockResolvedValue(undefined),
      })),
    },
    arm,
    graph,
    github,
    prisma,
  };
}

describe("createAzurePublishRuntime", () => {
  it("supplies a dedicated directory URL and audience only to Entra-enabled managed apps", async () => {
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
      const { deps, arm } = createDeps();
      await createAzurePublishRuntime(deps).provisionInfrastructure(readyAppRequest.id);
      expect(arm.putAppSettings.mock.calls[0][0].settings).toMatchObject({
        CU_LAUNCH_DIRECTORY_URL: `https://launch.cedarville.edu/api/managed-apps/${readyAppRequest.id}/directory`,
        CU_LAUNCH_DIRECTORY_AUDIENCE: "77777777-7777-7777-7777-777777777777",
      });
      const publicApp = createDeps({ appRequest: { ...readyAppRequest, submittedConfig: { entraLogin: false, databaseProvider: "none" } } });
      await createAzurePublishRuntime(publicApp.deps).provisionInfrastructure(readyAppRequest.id);
      expect(publicApp.arm.putAppSettings.mock.calls[0][0].settings).not.toHaveProperty("CU_LAUNCH_DIRECTORY_URL");
    } finally { vi.unstubAllEnvs(); }
  });
  it("publishes a renamed app to its persisted resources with the original identity fallbacks", async () => {
    const { deps, arm, github, graph } = createDeps({ appRequest: {
      ...readyAppRequest, appName: "New Display Name", infrastructureName: "Campus Dashboard",
      azureWebAppName: "original-web", azureDatabaseName: "original_db", azureManagedIdentityName: "original-identity",
      azureResourceGroup: "original-rg", azureAppServicePlan: "original-plan", azurePostgresServer: "original-postgres",
      primaryPublishUrl: "https://original.example.edu",
    } });
    const runtime = createAzurePublishRuntime(deps);
    const target = await runtime.provisionInfrastructure(readyAppRequest.id);
    expect(target).toMatchObject({ azureWebAppName: "original-web", azureDatabaseName: "original_db", primaryPublishUrl: "https://original.example.edu" });
    expect(arm.putPostgresDatabase).toHaveBeenCalledWith(expect.objectContaining({ resourceGroup: "original-rg", serverName: "original-postgres", databaseName: "original_db" }));
    expect(arm.putWebApp).toHaveBeenCalledWith(expect.objectContaining({ name: "original-web", resourceGroup: "original-rg" }));
    expect(arm.putKeyVault).toHaveBeenCalledWith(expect.objectContaining({ name: "kv-campus-dashb-clx9abc1" }));
    expect(deps.createKeyVaultClient.mock.results[0].value.setSecret).toHaveBeenCalledWith({ name: "DATABASE-URL", value: expect.stringContaining("@original-postgres.postgres.database.azure.com:5432/original_db?") });
    expect(graph.ensureRedirectUri).toHaveBeenCalledWith(expect.objectContaining({ redirectUri: "https://original.example.edu/api/auth/callback/microsoft-entra-id" }));
    await runtime.deployRepository(readyAppRequest.id);
    expect(arm.ensureFederatedIdentityCredential).toHaveBeenCalledWith(expect.objectContaining({ identityName: "original-identity", name: "github-campus-dashboard-clx9abc1" }));
    expect(github.setActionsSecret).toHaveBeenCalledWith(expect.objectContaining({ name: "campus-dashboard", secretName: "AZURE_WEBAPP_NAME", secretValue: "original-web" }));
  });
  it("publishes MCP settings without provisioning browser auth or a database", async () => {
    const { deps, arm, graph } = createDeps({ appRequest: { ...readyAppRequest, template: {slug:"mcp-server"}, submittedConfig: {entraLogin:true,databaseProvider:"none"} } });
    const ensureMcpIdentity=vi.fn().mockResolvedValue({MCP_RESOURCE_URL:"https://tools.azurewebsites.net/api/mcp"});
    await createAzurePublishRuntime({...deps,ensureMcpIdentity}).provisionInfrastructure(readyAppRequest.id);
    expect(ensureMcpIdentity).toHaveBeenCalledWith(expect.objectContaining({appId:readyAppRequest.id,endpointUrl:expect.stringMatching(/\/api\/mcp$/)}));
    expect(arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(graph.ensureRedirectUri).not.toHaveBeenCalled();
    const settings=arm.putAppSettings.mock.calls[0][0].settings;
    expect(settings).toHaveProperty("MCP_RESOURCE_URL");
    expect(settings).not.toHaveProperty("AUTH_URL");
    expect(settings).not.toHaveProperty("AUTH_SECRET");
  });
  it("provisions selected MCP PostgreSQL through the existing database and Key Vault path", async () => {
    const {deps,arm,graph}=createDeps({appRequest:{...readyAppRequest,template:{slug:"mcp-server"},submittedConfig:{entraLogin:true,databaseProvider:"postgresql"}}});
    const setSecret=vi.fn().mockResolvedValue(undefined); deps.createKeyVaultClient.mockReturnValue({setSecret});
    const target=await createAzurePublishRuntime({...deps,ensureMcpIdentity:vi.fn().mockResolvedValue({MCP_RESOURCE_URL:"https://tools.azurewebsites.net/api/mcp"})}).provisionInfrastructure(readyAppRequest.id);
    expect(arm.putPostgresDatabase).toHaveBeenCalledOnce();
    expect(target.azureDatabaseName).toMatch(/^db_/);
    expect(setSecret).toHaveBeenCalledWith({name:"DATABASE-URL",value:expect.stringContaining("sslmode=require")});
    const settings=arm.putAppSettings.mock.calls[0][0].settings;
    expect(settings.DATABASE_URL).toBe(`@Microsoft.KeyVault(SecretUri=${target.azureKeyVaultUri}/secrets/DATABASE-URL)`);
    expect(settings).not.toHaveProperty("AUTH_SECRET");
    expect(graph.ensureRedirectUri).not.toHaveBeenCalled();
  });
  it("stops before applying settings if MCP identity setup is blocked", async () => {
    const { deps, arm } = createDeps({appRequest:{...readyAppRequest,template:{slug:"mcp-server"}}});
    await expect(createAzurePublishRuntime({...deps,ensureMcpIdentity:vi.fn().mockRejectedValue(new Error("pilot required"))}).provisionInfrastructure(readyAppRequest.id)).rejects.toThrow("pilot required");
    expect(arm.putAppSettings).not.toHaveBeenCalled();
    expect(deps.prisma.appRequest.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({azureWebAppName:expect.any(String),azureResourceGroup:config.resourceGroup})}));
  });
  it("retains MCP database cleanup identifiers when enrollment suspends first publish", async () => {
    const {deps}=createDeps({appRequest:{...readyAppRequest,template:{slug:"mcp-server"},submittedConfig:{databaseProvider:"postgresql",entraLogin:true}}});
    await expect(createAzurePublishRuntime({...deps,ensureMcpIdentity:vi.fn().mockRejectedValue(new Error("enrollment required"))}).provisionInfrastructure(readyAppRequest.id)).rejects.toThrow("enrollment required");
    expect(deps.prisma.appRequest.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({azurePostgresServer:config.postgresServer,azureDatabaseName:expect.stringMatching(/^db_/)})}));
  });
  it("retains the created MCP database if Web App provisioning fails", async () => {
    const {deps,arm}=createDeps({appRequest:{...readyAppRequest,template:{slug:"mcp-server"},submittedConfig:{databaseProvider:"postgresql",entraLogin:true}}});
    arm.putWebApp.mockRejectedValueOnce(new Error("web app unavailable"));
    await expect(createAzurePublishRuntime(deps).provisionInfrastructure(readyAppRequest.id)).rejects.toThrow("web app unavailable");
    expect(deps.prisma.appRequest.update).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({azureDatabaseName:expect.stringMatching(/^db_/)})}));
  });
  const reviewedSha = "a".repeat(40);
  function firstPublishDeps() {
    const value = createDeps({ appRequest: { ...readyAppRequest, sourceOfTruth: "IMPORTED_REPOSITORY", lastPublishedAt: null, deploymentTriggerMode: "PORTAL_DISPATCH" } });
    value.github.getBranchHead.mockResolvedValue({ sha: reviewedSha });
    value.github.readRepositoryTextFiles.mockResolvedValue(planPublishingBundle({ appName: "Reviewed app", repositoryOwner: "cu", repositoryName: "app", runtime: IMPORTED_NEXT_RUNTIME, files: { "package.json": "{}" } }).filesToWrite);
    return value;
  }
  it("refuses first dispatch when the imported login review is missing", async () => {
    const { deps, github } = firstPublishDeps();
    const review = vi.fn().mockRejectedValue(new Error("Review sign-in first"));
    await expect(createAzurePublishRuntime({ ...deps, assertImportedLoginReviewForFirstPublish: review }).deployRepository(readyAppRequest.id)).rejects.toThrow("Review sign-in first");
    expect(github.dispatchWorkflow).not.toHaveBeenCalled();
  });
  it("pins the initial deployment checkout to the reviewed commit", async () => {
    const { deps, github } = firstPublishDeps();
    await createAzurePublishRuntime({ ...deps, assertImportedLoginReviewForFirstPublish: vi.fn().mockResolvedValue(reviewedSha) }).deployRepository(readyAppRequest.id);
    expect(github.dispatchWorkflow).toHaveBeenCalledWith(expect.objectContaining({ inputs: { cu_launch_commit_sha: reviewedSha } }));
  });
  it("activates imported push deployment only after verification and rechecks the saved mode", async () => {
    const { deps, github } = firstPublishDeps();
    const originalFind = vi.mocked(deps.prisma.appRequest.findUnique);
    originalFind.mockResolvedValue({ ...readyAppRequest, sourceOfTruth: "IMPORTED_REPOSITORY", lastPublishedAt: null, deploymentTriggerMode: "PUSH_TO_DEPLOY" } as never);
    const verify = vi.fn().mockResolvedValue({ verifiedAt: new Date() });
    const runtime = createAzurePublishRuntime({ ...deps, verifyPublishedUrl: verify, assertImportedLoginReviewForFirstPublish: vi.fn().mockResolvedValue(reviewedSha) });
    await runtime.deployRepository(readyAppRequest.id);
    expect(github.commitFiles).not.toHaveBeenCalled();
    await runtime.verifyDeployment("https://example.edu");
    expect(github.commitFiles).toHaveBeenCalledTimes(1);
    expect(verify.mock.invocationCallOrder[0]).toBeLessThan(github.commitFiles.mock.invocationCallOrder[0]);
  });
  it("respects disabling auto-deploy while the first imported publish runs", async () => {
    const { deps, github } = firstPublishDeps();
    const runtime = createAzurePublishRuntime({ ...deps, verifyPublishedUrl: vi.fn().mockResolvedValue({ verifiedAt: new Date() }), assertImportedLoginReviewForFirstPublish: vi.fn().mockResolvedValue(reviewedSha) });
    await runtime.deployRepository(readyAppRequest.id);
    vi.mocked(deps.prisma.appRequest.findUnique).mockResolvedValue({ ...readyAppRequest, deploymentTriggerMode: "PORTAL_DISPATCH" } as never);
    await runtime.verifyDeployment("https://example.edu");
    expect(github.commitFiles).not.toHaveBeenCalled();
  });
  it("does not dispatch if the repository changes after review", async () => {
    const { deps, github } = firstPublishDeps();
    github.getBranchHead.mockResolvedValueOnce({ sha: reviewedSha }).mockResolvedValue({ sha: "b".repeat(40) });
    await expect(createAzurePublishRuntime({ ...deps, assertImportedLoginReviewForFirstPublish: vi.fn().mockResolvedValue(reviewedSha) }).deployRepository(readyAppRequest.id)).rejects.toThrow(/changed/i);
    expect(github.dispatchWorkflow).not.toHaveBeenCalled();
  });
  it("requires a workflow that supports reviewed checkout before first publish", async () => {
    const { deps, github } = firstPublishDeps();
    github.readRepositoryTextFiles.mockResolvedValue({ ".github/workflows/deploy-azure-app-service.yml": "on:\n  workflow_dispatch:\n" });
    await expect(createAzurePublishRuntime({ ...deps, assertImportedLoginReviewForFirstPublish: vi.fn().mockResolvedValue(reviewedSha) }).deployRepository(readyAppRequest.id)).rejects.toThrow(/publishing preparation/i);
    expect(github.dispatchWorkflow).not.toHaveBeenCalled();
  });
  it("stores managed credentials in Key Vault without custom secret variables", async () => {
    const { deps, arm } = createDeps();
    const setSecret = vi.fn().mockResolvedValue(undefined);
    deps.createKeyVaultClient.mockReturnValue({ setSecret });
    const target = await createAzurePublishRuntime(deps).provisionInfrastructure(readyAppRequest.id);

    expect(arm.putKeyVault).toHaveBeenCalledTimes(1);
    expect(setSecret).toHaveBeenCalledWith({ name: "DATABASE-URL", value: expect.stringContaining("portaladmin:secret@") });
    expect(setSecret).toHaveBeenCalledWith({ name: "AUTH-SECRET", value: config.authSecret });
    expect(setSecret).toHaveBeenCalledWith({ name: "AUTH-MICROSOFT-ENTRA-ID-SECRET", value: config.entraClientSecret });
    const settings = arm.putAppSettings.mock.calls[0][0].settings;
    for (const key of ["DATABASE_URL", "AUTH_SECRET", "AUTH_MICROSOFT_ENTRA_ID_SECRET"]) {
      expect(settings[key]).toBe(`@Microsoft.KeyVault(SecretUri=${target.azureKeyVaultUri}/secrets/${key.replaceAll("_", "-")})`);
    }
    expect(settings.AUTH_MICROSOFT_ENTRA_ID_ID).toBe(config.entraClientId);
  });

  it.each([
    ["postgresql", false, ["DATABASE-URL"]],
    ["none", true, ["AUTH-SECRET", "AUTH-MICROSOFT-ENTRA-ID-SECRET"]],
    ["none", false, []],
  ] as const)("stores only enabled feature credentials (%s, Entra=%s)", async (databaseProvider, entraLogin, names) => {
    const { deps, arm } = createDeps({ appRequest: { ...readyNoFeatureRequest, submittedConfig: { ...readyNoFeatureRequest.submittedConfig, databaseProvider, entraLogin } } });
    const setSecret = vi.fn().mockResolvedValue(undefined);
    deps.createKeyVaultClient.mockReturnValue({ setSecret });
    await createAzurePublishRuntime(deps).provisionInfrastructure(readyAppRequest.id);
    expect(setSecret.mock.calls.map(([input]) => input.name)).toEqual(names);
    const settings = arm.putAppSettings.mock.calls[0][0].settings;
    if (databaseProvider === "none") expect(settings).not.toHaveProperty("DATABASE_URL");
    if (!entraLogin) {
      expect(settings).not.toHaveProperty("AUTH_SECRET");
      expect(settings).not.toHaveProperty("AUTH_MICROSOFT_ENTRA_ID_SECRET");
    }
    if (names.length === 0) expect(arm.putKeyVault).not.toHaveBeenCalled();
  });

  it("keeps custom secrets in the existing vault and tracks it before secret-write failure", async () => {
    const { deps, arm, prisma } = createDeps({ environmentVariables: [{ key: "API_KEY", isSecret: true, value: null }] });
    prisma.appRequest.findUnique.mockResolvedValue({ ...readyAppRequest, azureKeyVaultName: "existing-vault", azureKeyVaultUri: "https://existing-vault.vault.azure.net" });
    arm.putKeyVault.mockResolvedValue({ vaultUri: "https://existing-vault.vault.azure.net" });
    const setSecret = vi.fn().mockRejectedValue(new Error("vault unavailable"));
    deps.createKeyVaultClient.mockReturnValue({ setSecret });
    await expect(createAzurePublishRuntime(deps).provisionInfrastructure(readyAppRequest.id)).rejects.toThrow("vault unavailable");
    expect(arm.putKeyVault).toHaveBeenCalledWith(expect.objectContaining({ name: "existing-vault" }));
    expect(prisma.appRequest.update).toHaveBeenCalledWith({ where: { id: readyAppRequest.id }, data: { azureKeyVaultName: "existing-vault", azureKeyVaultUri: "https://existing-vault.vault.azure.net" } });
    expect(prisma.appRequest.update.mock.invocationCallOrder[0]).toBeLessThan(setSecret.mock.invocationCallOrder[0]);
    expect(arm.putAppSettings).not.toHaveBeenCalled();
  });

  it("rechecks actor authorization before each vault secret write", async () => {
    const { deps, arm } = createDeps();
    const setSecret = vi.fn().mockResolvedValue(undefined);
    deps.createKeyVaultClient.mockReturnValue({ setSecret });
    const authorizeProviderMutation = vi.fn(async () => {
      if (setSecret.mock.calls.length === 1) throw new Error("access revoked");
    });
    await expect(createAzurePublishRuntime(deps).provisionInfrastructure(readyAppRequest.id, { authorizeProviderMutation })).rejects.toThrow("access revoked");
    expect(setSecret).toHaveBeenCalledTimes(1);
    expect(arm.putAppSettings).not.toHaveBeenCalled();
  });

  it("encodes database credentials inside the vault secret rather than app settings", async () => {
    const { deps, arm } = createDeps();
    const setSecret = vi.fn().mockResolvedValue(undefined);
    deps.createKeyVaultClient.mockReturnValue({ setSecret });
    await createAzurePublishRuntime({
      ...deps,
      config: { ...config, postgresAdminUser: "portal@admin", postgresAdminPassword: "p@ss:/?#%" },
    }).provisionInfrastructure(readyAppRequest.id);
    expect(setSecret).toHaveBeenCalledWith({
      name: "DATABASE-URL",
      value: "postgresql://portal%40admin:p%40ss%3A%2F%3F%23%25@psql-cu-apps-published.postgres.database.azure.com:5432/db_campus_dashboard_clx9abc1?sslmode=require",
    });
    expect(arm.putAppSettings.mock.calls[0][0].settings.DATABASE_URL).toMatch(/^@Microsoft.KeyVault\(/);
  });

  it("does not write app settings if storing a managed secret fails", async () => {
    const { deps, arm } = createDeps();
    deps.createKeyVaultClient.mockReturnValue({ setSecret: vi.fn().mockRejectedValue(new Error("vault unavailable")) });
    await expect(createAzurePublishRuntime(deps).provisionInfrastructure(readyAppRequest.id)).rejects.toThrow("vault unavailable");
    expect(arm.putAppSettings).not.toHaveBeenCalled();
  });

  it("stops before the next provider mutation when actor access is revoked", async () => {
    const { deps, arm } = createDeps({
      appRequest: readyGeneratedFastApiWithDatabaseAndEntraRequest,
    });
    const authorizeProviderMutation = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("App request not found."));
    const runtime = createAzurePublishRuntime(deps);

    await expect(
      runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz", {
        authorizeProviderMutation,
      }),
    ).rejects.toThrow("App request not found.");

    expect(arm.putPostgresDatabase).toHaveBeenCalledTimes(1);
    expect(arm.putWebApp).not.toHaveBeenCalled();
    expect(arm.putAppSettings).not.toHaveBeenCalled();
  });

  it("activates default push deployment after secrets are ready and before dispatch", async () => {
    const { deps, github } = createDeps({ appRequest: { ...readyAppRequest, deploymentTriggerMode: "PUSH_TO_DEPLOY" } });
    await createAzurePublishRuntime(deps).deployRepository(readyAppRequest.id);
    expect(github.commitFiles).toHaveBeenCalledWith(expect.objectContaining({
      message: "Enable push-to-deploy [skip ci]",
      expectedHeadSha: "head-sha",
      files: { ".github/workflows/deploy-azure-app-service.yml": expect.stringContaining("push:\n    branches:\n      - main") },
    }));
    expect(github.setActionsSecret.mock.invocationCallOrder.at(-1)).toBeLessThan(github.commitFiles.mock.invocationCallOrder[0]);
    expect(github.commitFiles.mock.invocationCallOrder[0]).toBeLessThan(github.dispatchWorkflow.mock.invocationCallOrder[0]);
  });

  it("honors a disable saved while deployment secrets are being configured", async () => {
    const { deps, github, prisma } = createDeps({
      appRequest: { ...readyAppRequest, deploymentTriggerMode: "PUSH_TO_DEPLOY" },
    });
    github.setActionsSecret.mockImplementationOnce(async () => {
      prisma.appRequest.findUnique.mockResolvedValue({
        ...readyAppRequest, deploymentTriggerMode: "PORTAL_DISPATCH",
      });
    });
    await createAzurePublishRuntime(deps).deployRepository(readyAppRequest.id);
    expect(github.commitFiles).not.toHaveBeenCalled();
    expect(github.dispatchWorkflow).toHaveBeenCalledTimes(1);
  });

  it("keeps a disabled app manual when publishing again", async () => {
    const { deps, github } = createDeps({ appRequest: { ...readyAppRequest, deploymentTriggerMode: "PORTAL_DISPATCH" } });
    await createAzurePublishRuntime(deps).deployRepository(readyAppRequest.id);
    expect(github.commitFiles).not.toHaveBeenCalled();
    expect(github.dispatchWorkflow).toHaveBeenCalledTimes(1);
  });

  it("provisions shared-target app resources and configures github deployment", async () => {
    const { deps, arm, graph, github } = createDeps();

    const runtime = createAzurePublishRuntime(deps);

    const target = await runtime.provisionInfrastructure(
      "clx9abc123zzzzzzzzzz",
    );
    const run = await runtime.deployRepository("clx9abc123zzzzzzzzzz");

    expect(target).toEqual(
      expect.objectContaining({
        azureResourceGroup: "rg-cu-apps-published",
        azureWebAppName: "app-campus-dashboard-clx9abc1",
        azureDatabaseName: "db_campus_dashboard_clx9abc1",
        azureManagedIdentityName: "id-campus-dashboard-clx9abc1",
        azureManagedIdentityClientId: "identity-client-id",
        primaryPublishUrl:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      }),
    );
    expect(arm.putUserAssignedIdentity).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "id-campus-dashboard-clx9abc1",
      location: "eastus2",
      tags: expect.objectContaining({
        managedBy: "cu-app-portal",
        appRequestId: "clx9abc123zzzzzzzzzz",
      }),
    });
    expect(arm.putRoleAssignment).toHaveBeenCalledWith({
      scope:
        "/subscriptions/sub-id/resourceGroups/rg-cu-apps-published/providers/Microsoft.Web/sites/app-campus-dashboard-clx9abc1",
      roleDefinitionId: "de139f84-1756-47ae-9be6-808fbbe84772",
      principalId: "identity-principal",
    });
    expect(arm.putWebApp.mock.invocationCallOrder[0]).toBeLessThan(
      arm.putUserAssignedIdentity.mock.invocationCallOrder[0],
    );
    expect(arm.putUserAssignedIdentity.mock.invocationCallOrder[0]).toBeLessThan(
      arm.putRoleAssignment.mock.invocationCallOrder[0],
    );
    expect(arm.putPostgresDatabase).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      serverName: "psql-cu-apps-published",
      databaseName: "db_campus_dashboard_clx9abc1",
      tags: expect.objectContaining({
        appRequestId: "clx9abc123zzzzzzzzzz",
        ownerUsername: "portalstaff",
      }),
    });
    expect(arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "app-campus-dashboard-clx9abc1",
        runtimeStack: "NODE|24-lts",
        startupCommand: "npm start",
        tags: expect.objectContaining({
          appRequestId: "clx9abc123zzzzzzzzzz",
          repository: "cedarville-it/campus-dashboard",
          ownerUsername: "portalstaff",
        }),
      }),
    );
    expect(arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          DATABASE_URL:
            "@Microsoft.KeyVault(SecretUri=https://kv-campus-dashb-clx9abc1.vault.azure.net/secrets/DATABASE-URL)",
          AUTH_URL:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
          NEXTAUTH_URL:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
          AUTH_MICROSOFT_ENTRA_ID_ID: "entra-client-id",
          SCM_DO_BUILD_DURING_DEPLOYMENT: "false",
          ENABLE_ORYX_BUILD: "false",
          WEBSITE_RUN_FROM_PACKAGE: "1",
          SCM_MAX_ZIP_PACKAGE_COUNT: "2",
        }),
      }),
    );
    expect(graph.ensureRedirectUri).toHaveBeenCalledWith({
      applicationObjectId: "entra-object-id",
      redirectUri:
        "https://app-campus-dashboard-clx9abc1.azurewebsites.net/api/auth/callback/microsoft-entra-id",
    });
    expect(arm.ensureFederatedIdentityCredential).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      identityName: "id-campus-dashboard-clx9abc1",
      name: "github-campus-dashboard-clx9abc1",
      subject: "repo:cedarville-it/campus-dashboard:ref:refs/heads/main",
    });
    expect(github.setActionsSecret).toHaveBeenCalledTimes(4);
    expect(github.setActionsSecret).toHaveBeenCalledWith(
      expect.objectContaining({
        secretName: "AZURE_CLIENT_ID",
        secretValue: "identity-client-id",
      }),
    );
    expect(github.setActionsSecret).toHaveBeenCalledWith(
      expect.objectContaining({ secretName: "AZURE_TENANT_ID" }),
    );
    expect(github.setActionsSecret).toHaveBeenCalledWith(
      expect.objectContaining({ secretName: "AZURE_SUBSCRIPTION_ID" }),
    );
    expect(github.setActionsSecret).toHaveBeenCalledWith({
      owner: "cedarville-it",
      name: "campus-dashboard",
      secretName: "AZURE_WEBAPP_NAME",
      secretValue: "app-campus-dashboard-clx9abc1",
    });
    expect(github.dispatchWorkflow).toHaveBeenCalledWith({
      owner: "cedarville-it",
      name: "campus-dashboard",
      workflowFileName: "deploy-azure-app-service.yml",
      ref: "main",
    });
    expect(run).toEqual({
      publishUrl: "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      githubWorkflowRunId: "123",
      githubWorkflowRunUrl: "https://github.com/org/repo/actions/runs/123",
    });
  });

  it("skips optional database and Entra resources when disabled in submitted config", async () => {
    const { deps, arm, graph } = createDeps({
      appRequest: readyNoFeatureRequest,
    });
    const runtime = createAzurePublishRuntime(deps);

    const target = await runtime.provisionInfrastructure(
      "clx9abc123zzzzzzzzzz",
    );

    expect(target).toEqual(
      expect.objectContaining({
        azureDatabaseName: null,
        primaryPublishUrl:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      }),
    );
    expect(arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.not.objectContaining({
          DATABASE_URL: expect.any(String),
          AUTH_MICROSOFT_ENTRA_ID_ID: expect.any(String),
        }),
      }),
    );
    expect(graph.ensureRedirectUri).not.toHaveBeenCalled();
  });

  it("uses the selected template runtime when provisioning the web app", async () => {
    const { deps, arm } = createDeps({
      appRequest: {
        ...readyNoFeatureRequest,
        appName: "Campus API",
        infrastructureName: "Campus API",
        template: { slug: "python-fastapi" },
        submittedConfig: {
          ...readyNoFeatureRequest.submittedConfig,
          templateSlug: "python-fastapi",
          appName: "Campus API",
        },
      },
    });
    const runtime = createAzurePublishRuntime(deps);

    await runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz");

    expect(arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "PYTHON|3.14",
        startupCommand:
          "python -m gunicorn main:app -k uvicorn.workers.UvicornWorker",
      }),
    );
  });

  it("enables Azure dependency builds when provisioning FastAPI apps", async () => {
    const { deps, arm } = createDeps({
      appRequest: readyImportedFastApiAppRequest,
    });
    const runtime = createAzurePublishRuntime(deps);

    await runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz");

    const settings = vi.mocked(arm.putAppSettings).mock.calls[0]?.[0].settings;
    expect(settings).toMatchObject({
      SCM_DO_BUILD_DURING_DEPLOYMENT: "true",
      ENABLE_ORYX_BUILD: "true",
      SCM_MAX_ZIP_PACKAGE_COUNT: "2",
    });
    expect(settings).not.toHaveProperty("WEBSITE_RUN_FROM_PACKAGE");
  });

  it("registers the FastAPI auth callback path for generated FastAPI apps", async () => {
    const { deps, graph } = createDeps({
      appRequest: readyGeneratedFastApiWithEntraRequest,
    });
    const runtime = createAzurePublishRuntime(deps);

    await runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz");

    expect(graph.ensureRedirectUri).toHaveBeenCalledWith({
      applicationObjectId: "entra-object-id",
      redirectUri:
        "https://app-campus-dashboard-clx9abc1.azurewebsites.net/auth/callback",
    });
  });

  it("provisions generated FastAPI apps with PostgreSQL and FastAPI auth settings", async () => {
    const { deps, arm, graph } = createDeps({
      appRequest: readyGeneratedFastApiWithDatabaseAndEntraRequest,
    });
    const runtime = createAzurePublishRuntime(deps);

    const target = await runtime.provisionInfrastructure(
      "clx9abc123zzzzzzzzzz",
    );

    expect(target).toEqual(
      expect.objectContaining({
        azureDatabaseName: "db_campus_api_clx9abc1",
        primaryPublishUrl:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      }),
    );
    expect(arm.putPostgresDatabase).toHaveBeenCalledWith(
      expect.objectContaining({
        databaseName: "db_campus_api_clx9abc1",
      }),
    );
    expect(arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "PYTHON|3.14",
        startupCommand:
          "python -m gunicorn main:app -k uvicorn.workers.UvicornWorker",
      }),
    );
    expect(arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          DATABASE_URL:
            "@Microsoft.KeyVault(SecretUri=https://kv-campus-dashb-clx9abc1.vault.azure.net/secrets/DATABASE-URL)",
          AUTH_URL:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
          NEXTAUTH_URL:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
          AUTH_MICROSOFT_ENTRA_ID_ID: "entra-client-id",
        }),
      }),
    );
    expect(graph.ensureRedirectUri).toHaveBeenCalledWith({
      applicationObjectId: "entra-object-id",
      redirectUri:
        "https://app-campus-dashboard-clx9abc1.azurewebsites.net/auth/callback",
    });
  });

  it("uses the legacy runtime fallback when provisioning an imported app", async () => {
    const { deps, arm } = createDeps({
      appRequest: readyImportedAppRequest,
    });
    const runtime = createAzurePublishRuntime(deps);

    await expect(
      runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz"),
    ).resolves.toEqual(
      expect.objectContaining({
        azureDatabaseName: "db_campus_dashboard_clx9abc1",
        primaryPublishUrl:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      }),
    );
    expect(arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "NODE|24-lts",
        startupCommand: "npm start",
      }),
    );
    expect(arm.putPostgresDatabase).toHaveBeenCalled();
  });

  it("uses imported FastAPI runtime and skips database/auth provisioning", async () => {
    const { deps, arm, graph } = createDeps({
      appRequest: readyImportedFastApiAppRequest,
    });
    const runtime = createAzurePublishRuntime(deps);

    const target = await runtime.provisionInfrastructure(
      "clx9abc123zzzzzzzzzz",
    );

    expect(target.azureDatabaseName).toBeNull();
    expect(arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "PYTHON|3.14",
        startupCommand:
          "python -m gunicorn main:app -k uvicorn.workers.UvicornWorker",
      }),
    );
    expect(arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.not.objectContaining({
          DATABASE_URL: expect.any(String),
          AUTH_MICROSOFT_ENTRA_ID_ID: expect.any(String),
        }),
      }),
    );
    expect(graph.ensureRedirectUri).not.toHaveBeenCalled();
  });

  it("uses imported http.server runtime and skips database/auth provisioning", async () => {
    const { deps, arm, graph } = createDeps({
      appRequest: readyImportedHttpServerRequest,
    });
    const runtime = createAzurePublishRuntime(deps);

    const target = await runtime.provisionInfrastructure(
      "clx9abc123zzzzzzzzzz",
    );

    expect(target.azureDatabaseName).toBeNull();
    expect(arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(arm.putWebApp).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimeStack: "PYTHON|3.14",
        startupCommand: "python app-portal/http_server_start.py",
      }),
    );
    expect(arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.not.objectContaining({
          DATABASE_URL: expect.any(String),
          AUTH_URL: expect.any(String),
          NEXTAUTH_URL: expect.any(String),
          AUTH_SECRET: expect.any(String),
          AUTH_MICROSOFT_ENTRA_ID_ID: expect.any(String),
          AUTH_MICROSOFT_ENTRA_ID_SECRET: expect.any(String),
          AUTH_MICROSOFT_ENTRA_ID_ISSUER: expect.any(String),
        }),
      }),
    );
    expect(graph.ensureRedirectUri).not.toHaveBeenCalled();
  });

  it("fails safely when a generated app template is missing from the catalog", async () => {
    const { deps, arm, graph } = createDeps({
      appRequest: {
        ...readyAppRequest,
        template: { slug: "renamed-generated-template" },
      },
    });
    const runtime = createAzurePublishRuntime(deps);

    await expect(
      runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz"),
    ).rejects.toThrow(
      'Template "renamed-generated-template" is not configured for Azure publishing.',
    );

    expect(arm.putPostgresDatabase).not.toHaveBeenCalled();
    expect(arm.putWebApp).not.toHaveBeenCalled();
    expect(arm.putAppSettings).not.toHaveBeenCalled();
    expect(graph.ensureRedirectUri).not.toHaveBeenCalled();
  });

  it("requires a ready repository status before provisioning or deploying", async () => {
    const { deps } = createDeps({
      appRequest: {
        ...readyAppRequest,
        repositoryStatus: "PENDING",
      },
    });
    const runtime = createAzurePublishRuntime(deps);

    await expect(
      runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz"),
    ).rejects.toThrow("Managed repository is not ready for Azure publishing.");
    await expect(
      runtime.deployRepository("clx9abc123zzzzzzzzzz"),
    ).rejects.toThrow("Managed repository is not ready for Azure publishing.");
  });

  it("persists the exact dispatch response before verification even when the run list stays stale", async () => {
    const { deps, github } = createDeps();
    github.dispatchWorkflow.mockResolvedValue({ id: "44813226748", url: "https://github.com/org/app/actions/runs/44813226748" });
    const saved: unknown[] = [];
    const runtime = createAzurePublishRuntime(deps);
    const deployment = await runtime.deployRepository(readyAppRequest.id, {
      onWorkflowRunIdentified: async (run) => { saved.push(run); },
    });
    expect(saved).toEqual([{ publishUrl: "https://app-campus-dashboard-clx9abc1.azurewebsites.net", githubWorkflowRunId: "44813226748", githubWorkflowRunUrl: "https://github.com/org/app/actions/runs/44813226748" }]);
    expect(deployment.githubWorkflowRunId).toBe("44813226748");
    expect(github.getLatestWorkflowRun).toHaveBeenCalledTimes(1);
  });

  it("allows delayed run-list visibility for legacy dispatch responses without dispatching again", async () => {
    const old = { id: "old", url: "https://github.com/org/app/actions/runs/old" };
    const newer = { id: "new", url: "https://github.com/org/app/actions/runs/new" };
    const getLatestWorkflowRun = vi.fn().mockResolvedValueOnce(old);
    for (let i = 0; i < 8; i += 1) getLatestWorkflowRun.mockResolvedValueOnce(old);
    getLatestWorkflowRun.mockResolvedValue(newer);
    const { deps, github } = createDeps({ getLatestWorkflowRun });
    const sleep = vi.fn().mockResolvedValue(undefined);
    const deployment = await createAzurePublishRuntime({ ...deps, sleep }).deployRepository(readyAppRequest.id);
    expect(deployment.githubWorkflowRunId).toBe("new");
    expect(github.dispatchWorkflow).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(8);
  });

  it("stops if saving the dispatched identity fails instead of waiting for completion", async () => {
    const { deps, github } = createDeps();
    github.dispatchWorkflow.mockResolvedValue({ id: "44813226748", url: "https://github.com/org/app/actions/runs/44813226748" });
    await expect(createAzurePublishRuntime(deps).deployRepository(readyAppRequest.id, {
      onWorkflowRunIdentified: async () => { throw new Error("database unavailable"); },
    })).rejects.toThrow("database unavailable");
    expect(github.getWorkflowRun).not.toHaveBeenCalled();
    expect(github.dispatchWorkflow).toHaveBeenCalledTimes(1);
  });

  it("waits for a workflow run created after dispatch", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const getLatestWorkflowRun = vi
      .fn()
      .mockResolvedValueOnce({
        id: "old",
        url: "https://github.com/org/repo/actions/runs/old",
      })
      .mockResolvedValueOnce({
        id: "old",
        url: "https://github.com/org/repo/actions/runs/old",
      })
      .mockResolvedValueOnce({
        id: "new",
        url: "https://github.com/org/repo/actions/runs/new",
      });
    const { deps, github } = createDeps({ getLatestWorkflowRun });
    const runtime = createAzurePublishRuntime({
      ...deps,
      workflowRunPollIntervalMs: 0,
      sleep,
    });

    const run = await runtime.deployRepository("clx9abc123zzzzzzzzzz");

    expect(github.dispatchWorkflow).toHaveBeenCalledWith({
      owner: "cedarville-it",
      name: "campus-dashboard",
      workflowFileName: "deploy-azure-app-service.yml",
      ref: "main",
    });
    expect(github.getLatestWorkflowRun).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(run).toEqual({
      publishUrl: "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      githubWorkflowRunId: "new",
      githubWorkflowRunUrl: "https://github.com/org/repo/actions/runs/new",
    });
  });

  it("invokes the workflow dispatched hook after dispatch succeeds", async () => {
    const onWorkflowDispatched = vi.fn();
    const getLatestWorkflowRun = vi
      .fn()
      .mockResolvedValueOnce({
        id: "old",
        url: "https://github.com/org/repo/actions/runs/old",
      })
      .mockResolvedValueOnce({
        id: "new",
        url: "https://github.com/org/repo/actions/runs/new",
      });
    const { deps, github } = createDeps({ getLatestWorkflowRun });
    const runtime = createAzurePublishRuntime(deps);

    await runtime.deployRepository("clx9abc123zzzzzzzzzz", {
      onWorkflowDispatched,
    });

    expect(onWorkflowDispatched).toHaveBeenCalledOnce();
    expect(github.dispatchWorkflow.mock.invocationCallOrder[0]).toBeLessThan(
      onWorkflowDispatched.mock.invocationCallOrder[0],
    );
    expect(onWorkflowDispatched.mock.invocationCallOrder[0]).toBeLessThan(
      getLatestWorkflowRun.mock.invocationCallOrder[1],
    );
  });

  it("reports setup-sensitive deploy steps before dispatch", async () => {
    const setupSteps: string[] = [];
    const onSetupStep = vi.fn((step: string) => setupSteps.push(step));
    const { deps, arm, github } = createDeps();
    const runtime = createAzurePublishRuntime(deps);

    await runtime.deployRepository("clx9abc123zzzzzzzzzz", {
      onSetupStep,
    });

    expect(setupSteps).toEqual([
      "github_federated_credential",
      "github_actions_secrets",
    ]);
    expect(onSetupStep.mock.invocationCallOrder[0]).toBeLessThan(
      arm.ensureFederatedIdentityCredential.mock.invocationCallOrder[0],
    );
    expect(onSetupStep.mock.invocationCallOrder[1]).toBeLessThan(
      github.setActionsSecret.mock.invocationCallOrder[0],
    );
    expect(onSetupStep.mock.invocationCallOrder[1]).toBeLessThan(
      github.dispatchWorkflow.mock.invocationCallOrder[0],
    );
  });

  it("does not invoke the workflow dispatched hook when pre-dispatch setup fails", async () => {
    const onWorkflowDispatched = vi.fn();
    const onSetupStep = vi.fn();
    const { deps, arm, github } = createDeps();
    arm.ensureFederatedIdentityCredential.mockRejectedValue(
      new Error("federated credential denied"),
    );
    const runtime = createAzurePublishRuntime(deps);

    await expect(
      runtime.deployRepository("clx9abc123zzzzzzzzzz", {
        onWorkflowDispatched,
        onSetupStep,
      }),
    ).rejects.toThrow("federated credential denied");

    expect(onSetupStep).toHaveBeenCalledWith("github_federated_credential");
    expect(onWorkflowDispatched).not.toHaveBeenCalled();
    expect(github.dispatchWorkflow).not.toHaveBeenCalled();
  });

  it("fails deployment clearly when the app's deploy identity is missing", async () => {
    const { deps, arm, github } = createDeps();
    arm.getUserAssignedIdentity.mockResolvedValue({ exists: false });
    const runtime = createAzurePublishRuntime(deps);

    await expect(
      runtime.deployRepository("clx9abc123zzzzzzzzzz"),
    ).rejects.toThrow(
      "Deployment identity id-campus-dashboard-clx9abc1 is missing. Run Repair Publishing Setup.",
    );

    expect(github.setActionsSecret).not.toHaveBeenCalled();
    expect(github.dispatchWorkflow).not.toHaveBeenCalled();
  });

  it("waits when a dispatched workflow run is not visible yet", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const getLatestWorkflowRun = vi
      .fn()
      .mockRejectedValueOnce(emptyWorkflowRunsError())
      .mockRejectedValueOnce(emptyWorkflowRunsError())
      .mockResolvedValueOnce({
        id: "new",
        url: "https://github.com/org/repo/actions/runs/new",
      });
    const { deps } = createDeps({ getLatestWorkflowRun });
    const runtime = createAzurePublishRuntime({
      ...deps,
      workflowRunPollIntervalMs: 0,
      sleep,
    });

    const run = await runtime.deployRepository("clx9abc123zzzzzzzzzz");

    expect(getLatestWorkflowRun).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(run).toEqual({
      publishUrl: "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      githubWorkflowRunId: "new",
      githubWorkflowRunUrl: "https://github.com/org/repo/actions/runs/new",
    });
  });

  it("waits for workflow completion before verifying the published URL", async () => {
    const verifiedAt = new Date("2026-04-30T12:00:00.000Z");
    const sleep = vi.fn().mockResolvedValue(undefined);
    const getWorkflowRun = vi
      .fn()
      .mockResolvedValueOnce({
        id: "123",
        url: "https://github.com/org/repo/actions/runs/123",
        status: "in_progress",
        conclusion: null,
      })
      .mockResolvedValueOnce({
        id: "123",
        url: "https://github.com/org/repo/actions/runs/123",
        status: "completed",
        conclusion: "success",
      });
    const verifyPublishedUrl = vi.fn().mockResolvedValue({ verifiedAt });
    const { deps, github } = createDeps({ getWorkflowRun });
    const runtime = createAzurePublishRuntime({
      ...deps,
      workflowCompletionPollIntervalMs: 0,
      sleep,
      verifyPublishedUrl,
    });

    await runtime.deployRepository("clx9abc123zzzzzzzzzz");
    const result = await runtime.verifyDeployment(
      "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
    );

    expect(result).toEqual({ verifiedAt });
    expect(github.getWorkflowRun).toHaveBeenCalledTimes(2);
    expect(github.getWorkflowRun).toHaveBeenCalledWith({
      owner: "cedarville-it",
      name: "campus-dashboard",
      runId: "123",
    });
    expect(sleep).toHaveBeenCalledWith(0);
    expect(verifyPublishedUrl).toHaveBeenCalledWith(
      "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
    );
    expect(
      github.getWorkflowRun.mock.invocationCallOrder.at(-1),
    ).toBeLessThan(verifyPublishedUrl.mock.invocationCallOrder[0]);
  });

  it("does not verify the published URL when the workflow run fails", async () => {
    const getWorkflowRun = vi.fn().mockResolvedValue({
      id: "123",
      url: "https://github.com/org/repo/actions/runs/123",
      status: "completed",
      conclusion: "failure",
    });
    const verifyPublishedUrl = vi.fn().mockResolvedValue({
      verifiedAt: new Date("2026-04-30T12:00:00.000Z"),
    });
    const { deps } = createDeps({ getWorkflowRun });
    const runtime = createAzurePublishRuntime({
      ...deps,
      verifyPublishedUrl,
    });

    await runtime.deployRepository("clx9abc123zzzzzzzzzz");

    await expect(
      runtime.verifyDeployment(
        "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      ),
    ).rejects.toThrow(
      "Deployment workflow failed. See https://github.com/org/repo/actions/runs/123",
    );
    expect(verifyPublishedUrl).not.toHaveBeenCalled();
  });

  it("times out when the workflow run never completes", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const getWorkflowRun = vi.fn().mockResolvedValue({
      id: "123",
      url: "https://github.com/org/repo/actions/runs/123",
      status: "in_progress",
      conclusion: null,
    });
    const verifyPublishedUrl = vi.fn().mockResolvedValue({
      verifiedAt: new Date("2026-04-30T12:00:00.000Z"),
    });
    const { deps } = createDeps({ getWorkflowRun });
    const runtime = createAzurePublishRuntime({
      ...deps,
      workflowCompletionPollAttempts: 2,
      workflowCompletionPollIntervalMs: 0,
      sleep,
      verifyPublishedUrl,
    });

    await runtime.deployRepository("clx9abc123zzzzzzzzzz");

    await expect(
      runtime.verifyDeployment(
        "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      ),
    ).rejects.toThrow("Deployment workflow did not complete in time. Run id: 123");
    expect(getWorkflowRun).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(verifyPublishedUrl).not.toHaveBeenCalled();
  });

  it("does not use workflow discovery poll overrides for completion polling", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const getWorkflowRun = vi
      .fn()
      .mockResolvedValueOnce({
        id: "123",
        url: "https://github.com/org/repo/actions/runs/123",
        status: "in_progress",
        conclusion: null,
      })
      .mockResolvedValueOnce({
        id: "123",
        url: "https://github.com/org/repo/actions/runs/123",
        status: "completed",
        conclusion: "success",
      });
    const verifyPublishedUrl = vi.fn().mockResolvedValue({
      verifiedAt: new Date("2026-04-30T12:00:00.000Z"),
    });
    const { deps } = createDeps({ getWorkflowRun });
    const runtime = createAzurePublishRuntime({
      ...deps,
      workflowRunPollAttempts: 1,
      workflowRunPollIntervalMs: 0,
      sleep,
      verifyPublishedUrl,
    });

    await runtime.deployRepository("clx9abc123zzzzzzzzzz");
    await runtime.verifyDeployment(
      "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
    );

    expect(getWorkflowRun).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(10_000);
  });

  it("merges user environment variables without provisioning a vault when no secrets are needed", async () => {
    const { deps, arm } = createDeps({
      appRequest: readyNoFeatureRequest,
      environmentVariables: [
        { key: "FEATURE_FLAG", isSecret: false, value: "on" },
      ],
    });
    const runtime = createAzurePublishRuntime(deps);

    const target = await runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz");

    expect(arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          FEATURE_FLAG: "on",
          NODE_ENV: "production",
        }),
      }),
    );
    expect(arm.putKeyVault).not.toHaveBeenCalled();
    expect(arm.putRoleAssignment).not.toHaveBeenCalledWith(
      expect.objectContaining({
        roleDefinitionId: "4633458b-17de-408a-b874-0445c86b69e6",
      }),
    );
    expect(target).toEqual(
      expect.objectContaining({
        azureKeyVaultName: null,
        azureKeyVaultUri: null,
      }),
    );
  });

  it("provisions a key vault, identity access, and reference settings for secrets", async () => {
    const { deps, arm } = createDeps({
      environmentVariables: [{ key: "API_KEY", isSecret: true, value: null }],
    });
    const runtime = createAzurePublishRuntime(deps);

    const target = await runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz");

    expect(arm.putKeyVault).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "kv-campus-dashb-clx9abc1",
      location: "eastus2",
      tenantId: "tenant-id",
      tags: expect.objectContaining({
        managedBy: "cu-app-portal",
        appRequestId: "clx9abc123zzzzzzzzzz",
      }),
    });
    expect(arm.putRoleAssignment).toHaveBeenCalledWith({
      scope:
        "/subscriptions/sub-id/resourceGroups/rg-cu-apps-published/providers/Microsoft.KeyVault/vaults/kv-campus-dashb-clx9abc1",
      roleDefinitionId: "4633458b-17de-408a-b874-0445c86b69e6",
      principalId: "webapp-principal",
    });
    expect(arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({
          API_KEY:
            "@Microsoft.KeyVault(SecretUri=https://kv-campus-dashb-clx9abc1.vault.azure.net/secrets/API-KEY)",
        }),
      }),
    );
    expect(target).toEqual(
      expect.objectContaining({
        azureKeyVaultName: "kv-campus-dashb-clx9abc1",
        azureKeyVaultUri: "https://kv-campus-dashb-clx9abc1.vault.azure.net",
      }),
    );
  });

  it("never lets user variables shadow portal-reserved settings", async () => {
    const { deps, arm } = createDeps({
      environmentVariables: [
        // Defense in depth: reserved keys are rejected at save time, but if a
        // row slips in the reserved value must still win.
        { key: "NODE_ENV", isSecret: false, value: "development" },
      ],
    });
    const runtime = createAzurePublishRuntime(deps);

    await runtime.provisionInfrastructure("clx9abc123zzzzzzzzzz");

    expect(arm.putAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({ NODE_ENV: "production" }),
      }),
    );
  });
});
