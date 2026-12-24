import { describe, expect, it } from "vitest";
import { loadAzurePublishConfig, loadDatabaseProvisioningConfig } from "./config";

function buildAzurePublishConfigSource(
  overrides: Record<string, string | undefined> = {},
) {
  return {
    AZURE_PUBLISH_RESOURCE_GROUP: "rg-cu-apps-published",
    AZURE_PUBLISH_APP_SERVICE_PLAN: "asp-cu-apps-published",
    AZURE_PUBLISH_POSTGRES_SERVER: "psql-cu-apps-published",
    AZURE_PUBLISH_POSTGRES_ADMIN_USER: "portaladmin",
    AZURE_PUBLISH_POSTGRES_ADMIN_PASSWORD: "secret",
    AZURE_PUBLISH_LOCATION: "eastus2",
    AZURE_PUBLISH_RUNTIME_STACK: "NODE|24-lts",
    AZURE_PUBLISH_TENANT_ID: "tenant-id",
    AZURE_PUBLISH_SUBSCRIPTION_ID: "subscription-id",
    AZURE_PUBLISH_AUTH_SECRET: "auth-secret",
    AZURE_PUBLISH_ENTRA_CLIENT_ID: "entra-client-id",
    AZURE_PUBLISH_ENTRA_CLIENT_SECRET: "entra-client-secret",
    AZURE_PUBLISH_ENTRA_ISSUER:
      "https://login.microsoftonline.com/tenant-id/v2.0",
    AZURE_PUBLISH_ENTRA_APP_OBJECT_ID: "entra-object-id",
    ...overrides,
  };
}

describe("loadAzurePublishConfig", () => {
  it("loads the approved shared azure publish target", () => {
    expect(
      loadAzurePublishConfig(buildAzurePublishConfigSource()),
    ).toEqual({
      resourceGroup: "rg-cu-apps-published",
      appServicePlan: "asp-cu-apps-published",
      postgresServer: "psql-cu-apps-published",
      location: "eastus2",
      runtimeStack: "NODE|24-lts",
      azureTenantId: "tenant-id",
      azureSubscriptionId: "subscription-id",
      authSecret: "auth-secret",
      entraClientId: "entra-client-id",
      entraClientSecret: "entra-client-secret",
      entraIssuer: "https://login.microsoftonline.com/tenant-id/v2.0",
      entraAppObjectId: "entra-object-id",
    });
  });

  it("allows non-node runtime stacks as a legacy default", () => {
    expect(
      loadAzurePublishConfig(
        buildAzurePublishConfigSource({
          AZURE_PUBLISH_RUNTIME_STACK: "PYTHON|3.14",
        }),
      ),
    ).toMatchObject({
      runtimeStack: "PYTHON|3.14",
    });
  });

  it("rejects whitespace-only config values", () => {
    expect(() =>
      loadAzurePublishConfig(
        buildAzurePublishConfigSource({
          AZURE_PUBLISH_RESOURCE_GROUP: "   ",
        }),
      ),
    ).toThrow(/AZURE_PUBLISH_RESOURCE_GROUP|non-whitespace/);
  });

  it("keeps provisioning credentials out of general configuration and pins the server", () => {
    const source = buildAzurePublishConfigSource();
    expect(loadAzurePublishConfig(source)).not.toHaveProperty("postgresAdminPassword");
    expect(() => loadDatabaseProvisioningConfig("different", source)).toThrow();
    expect(loadDatabaseProvisioningConfig(source.AZURE_PUBLISH_POSTGRES_SERVER, source).user).toBe("portaladmin");
  });

  it("preserves secret values exactly", () => {
    const postgresAdminPassword = " secret with edge spaces ";
    const source = buildAzurePublishConfigSource({ AZURE_PUBLISH_POSTGRES_ADMIN_PASSWORD: postgresAdminPassword });
    expect(loadDatabaseProvisioningConfig(source.AZURE_PUBLISH_POSTGRES_SERVER, source).password).toBe(postgresAdminPassword);
    const authSecret = " auth secret with edge spaces ";
    const entraClientSecret = " entra secret with edge spaces ";

    expect(
      loadAzurePublishConfig(
        buildAzurePublishConfigSource({
          AZURE_PUBLISH_POSTGRES_ADMIN_PASSWORD: postgresAdminPassword,
          AZURE_PUBLISH_AUTH_SECRET: authSecret,
          AZURE_PUBLISH_ENTRA_CLIENT_SECRET: entraClientSecret,
        }),
      ),
    ).toMatchObject({
      authSecret,
      entraClientSecret,
    });
  });
});
