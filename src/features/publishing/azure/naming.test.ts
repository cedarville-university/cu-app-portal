import { describe, expect, it } from "vitest";
import {
  assertPortalOwnership,
  buildPublishResourceTags,
  buildPublishTargetNames,
  resolvePublishTargetNames,
  withPersistedAzureScope,
  toKeyVaultSecretName,
} from "./naming";

describe("persisted infrastructure identity", () => {
  it("derives missing targets from the original name after a display rename", () => {
    const names = resolvePublishTargetNames({ id: "clx9abc123zzzzzzzzzz", infrastructureName: "Campus Dashboard" });
    expect(names.webAppName).toBe("app-campus-dashboard-clx9abc1");
    expect(names.keyVaultName).toBe("kv-campus-dashb-clx9abc1");
    expect(names.federatedCredentialName).toBe("github-campus-dashboard-clx9abc1");
  });

  it("prefers saved resources and addresses over every naming fallback", () => {
    const names = resolvePublishTargetNames({
      id: "clx9abc123zzzzzzzzzz", infrastructureName: "Campus Dashboard",
      azureWebAppName: "legacy-web", azureDatabaseName: "legacy_database",
      azureManagedIdentityName: "legacy-id", azureKeyVaultName: "legacy-vault",
      azureDefaultHostName: "legacy-web.region.azurewebsites.net", primaryPublishUrl: "https://existing.example.edu",
    });
    expect(names).toMatchObject({ webAppName: "legacy-web", databaseName: "legacy_database", managedIdentityName: "legacy-id", keyVaultName: "legacy-vault", azureDefaultHostName: "legacy-web.region.azurewebsites.net", primaryPublishUrl: "https://existing.example.edu" });
    expect(resolvePublishTargetNames({ id: "id", infrastructureName: "Original", azureWebAppName: "legacy-web" }).primaryPublishUrl).toBe("https://legacy-web.azurewebsites.net");
    expect(resolvePublishTargetNames({ id: "id", infrastructureName: "Original", publishUrl: "https://existing.example.edu", primaryPublishUrl: null }).primaryPublishUrl).toBe("https://existing.example.edu");
    expect(withPersistedAzureScope({ resourceGroup: "new-rg", appServicePlan: "new-plan", postgresServer: "new-server" }, { azureResourceGroup: "old-rg", azureAppServicePlan: "old-plan", azurePostgresServer: "old-server" })).toEqual({ resourceGroup: "old-rg", appServicePlan: "old-plan", postgresServer: "old-server" });
  });
});

describe("buildPublishTargetNames", () => {
  it("creates stable azure-safe and postgres-safe names", () => {
    expect(
      buildPublishTargetNames({
        requestId: "clx9abc123zzzzzzzzzz",
        appName: "Campus Dashboard!",
      }),
    ).toEqual({
      shortRequestId: "clx9abc1",
      baseName: "campus-dashboard-clx9abc1",
      webAppName: "app-campus-dashboard-clx9abc1",
      databaseName: "db_campus_dashboard_clx9abc1",
      federatedCredentialName: "github-campus-dashboard-clx9abc1",
      managedIdentityName: "id-campus-dashboard-clx9abc1",
      keyVaultName: "kv-campus-dashb-clx9abc1",
      azureDefaultHostName:
        "app-campus-dashboard-clx9abc1.azurewebsites.net",
      primaryPublishUrl:
        "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
    });
  });

  it("keeps the request id suffix when truncating long names", () => {
    const names = buildPublishTargetNames({
      requestId: "clx9abc123zzzzzzzzzz",
      appName:
        "This App Name Is So Long That Azure Web App Names Need Truncation",
    });

    expect(names.webAppName.length).toBeLessThanOrEqual(60);
    expect(names.webAppName.endsWith("-clx9abc1")).toBe(true);
    expect(names.databaseName.endsWith("_clx9abc1")).toBe(true);
  });

  it("creates database names within the azure arm-safe subset", () => {
    const names = buildPublishTargetNames({
      requestId: "clx9abc123zzzzzzzzzz",
      appName:
        "This App Name Is So Long That Azure Database Names Need Truncation",
    });

    expect(names.databaseName.length).toBeLessThanOrEqual(63);
    expect(names.databaseName).toMatch(/^[a-z_][a-z0-9_-]{0,62}$/);
  });

  it("builds a key vault name within the azure 24-character limit", () => {
    const names = buildPublishTargetNames({
      requestId: "clx9abc123zzzzzzzzzz",
      appName: "Campus Dashboard",
    });

    expect(names.keyVaultName).toBe("kv-campus-dashb-clx9abc1");
    expect(names.keyVaultName.length).toBeLessThanOrEqual(24);
    expect(names.keyVaultName).toMatch(/^kv-[a-z0-9][a-z0-9-]*[a-z0-9]$/);
  });

  it("builds a managed identity name within the azure 128-character limit", () => {
    const names = buildPublishTargetNames({
      requestId: "clx9abc123zzzzzzzzzz",
      appName:
        "This App Name Is So Long That Azure Web App Names Need Truncation And Then Some More Words To Push Past The Managed Identity Limit Too",
    });

    expect(names.managedIdentityName.length).toBeLessThanOrEqual(128);
    expect(names.managedIdentityName.endsWith("-clx9abc1")).toBe(true);
    expect(names.managedIdentityName).toMatch(/^id-[a-z0-9][a-z0-9-]*[a-z0-9]$/);
  });

  it("maps env var keys to key vault secret names", () => {
    expect(toKeyVaultSecretName("API_KEY")).toBe("API-KEY");
    expect(toKeyVaultSecretName("SIMPLE")).toBe("SIMPLE");
  });
});

describe("buildPublishResourceTags", () => {
  it("builds the required ownership tags", () => {
    expect(
      buildPublishResourceTags({
        requestId: "request-123",
        appName: "Campus Dashboard",
        templateSlug: "web-app",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        ownerUserId: "user-123",
        ownerUsername: "portalstaff",
        supportReference: "CU-123",
      }),
    ).toEqual({
      managedBy: "cu-app-portal",
      appRequestId: "request-123",
      appName: "Campus Dashboard",
      templateSlug: "web-app",
      repository: "cedarville-it/campus-dashboard",
      environment: "published",
      ownerUserId: "user-123",
      ownerUsername: "portalstaff",
      supportReference: "CU-123",
      createdBy: "portal-publish-worker",
    });
  });

  it("rejects tag values longer than 256 characters", () => {
    expect(() =>
      buildPublishResourceTags({
        requestId: "request-123",
        appName: "a".repeat(257),
        templateSlug: "web-app",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        ownerUserId: "user-123",
        ownerUsername: "portalstaff",
        supportReference: "CU-123",
      }),
    ).toThrow(/Azure tag appName must be 256 characters or fewer/);
  });

  it("uses display name as the owner username tag when github username is unavailable", () => {
    expect(
      buildPublishResourceTags({
        requestId: "request-123",
        appName: "Campus Dashboard",
        templateSlug: "web-app",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        ownerUserId: "user-123",
        ownerUsername: "Portal Staff",
        supportReference: "CU-123",
      }),
    ).toMatchObject({
      ownerUsername: "Portal Staff",
    });
  });
});

describe("assertPortalOwnership", () => {
  it("allows resources tagged for the portal app request", () => {
    expect(() =>
      assertPortalOwnership(
        {
          managedBy: "cu-app-portal",
          appRequestId: "request-123",
        },
        "request-123",
        "app-campus-dashboard",
      ),
    ).not.toThrow();
  });

  it("rejects resources not tagged for the portal app request", () => {
    expect(() =>
      assertPortalOwnership(
        {
          managedBy: "someone-else",
          appRequestId: "request-123",
        },
        "request-123",
        "app-campus-dashboard",
      ),
    ).toThrow(
      /Azure resource app-campus-dashboard exists but is not tagged for this app request/,
    );
  });
});

it("keeps the full reservation even for similar long labels and fixed-prefix import IDs", () => {
  const targets = ["adoption1234", "adoption1235", "clx9abc123zzzzzzzzzz"].map((id, index) =>
    resolvePublishTargetNames({
      id, infrastructureName: "An extremely long app name".repeat(8) + index,
      azureNameSuffix: `123456789abcd${index}`,
    }));
  for (const field of ["webAppName", "databaseName", "managedIdentityName", "keyVaultName", "federatedCredentialName"] as const) {
    expect(new Set(targets.map(target => target[field])).size).toBe(3);
  }
  for (const target of targets) expect(target.keyVaultName.length).toBeLessThanOrEqual(24);
});
