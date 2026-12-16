import { describe, expect, it, vi } from "vitest";

import { deleteAzureDeployment } from "./external";

const config = {
  resourceGroup: "rg-cu-apps-published",
  postgresServer: "psql-cu-apps-published",
} as never;

function createArm() {
  return {
    getWebAppMetadata: vi.fn(),
    deleteWebApp: vi.fn().mockResolvedValue(undefined),
    deletePostgresDatabase: vi.fn().mockResolvedValue(undefined),
    deleteKeyVault: vi.fn().mockResolvedValue(undefined),
    deleteUserAssignedIdentity: vi.fn().mockResolvedValue(undefined),
  };
}

describe("deleteAzureDeployment", () => {
  it("deletes the key vault when the app has one", async () => {
    const arm = createArm();

    await deleteAzureDeployment(
      {
        appRequestId: "req1",
        resourceGroup: "rg-cu-apps-published",
        webAppName: "app-campus-dashboard-clx9abc1",
        postgresServer: "psql-cu-apps-published",
        databaseName: "db_campus_dashboard_clx9abc1",
        keyVaultName: "kv-campus-dashb-clx9abc1",
      },
      { config, arm, graph: { removeRedirectUri: vi.fn() } },
    );

    expect(arm.deleteKeyVault).toHaveBeenCalledWith({
      appRequestId: "req1",
      resourceGroup: "rg-cu-apps-published",
      name: "kv-campus-dashb-clx9abc1",
    });
  });

  it("skips vault deletion when the app has no vault", async () => {
    const arm = createArm();

    await deleteAzureDeployment(
      {
        appRequestId: "req1",
        resourceGroup: "rg-cu-apps-published",
        webAppName: "app-campus-dashboard-clx9abc1",
        postgresServer: "psql-cu-apps-published",
        databaseName: null,
        keyVaultName: null,
      },
      { config, arm, graph: { removeRedirectUri: vi.fn() } },
    );

    expect(arm.deleteKeyVault).not.toHaveBeenCalled();
  });

  it("deletes the deploy identity after the web app when the app has one", async () => {
    const arm = createArm();

    await deleteAzureDeployment(
      {
        appRequestId: "req1",
        resourceGroup: "rg-cu-apps-published",
        webAppName: "app-campus-dashboard-clx9abc1",
        postgresServer: "psql-cu-apps-published",
        databaseName: null,
        keyVaultName: null,
        managedIdentityName: "id-campus-dashboard-clx9abc1",
      },
      { config, arm, graph: { removeRedirectUri: vi.fn() } },
    );

    expect(arm.deleteUserAssignedIdentity).toHaveBeenCalledWith({
      appRequestId: "req1",
      resourceGroup: "rg-cu-apps-published",
      name: "id-campus-dashboard-clx9abc1",
    });
    expect(arm.deleteWebApp.mock.invocationCallOrder[0]).toBeLessThan(
      arm.deleteUserAssignedIdentity.mock.invocationCallOrder[0],
    );
  });

  it("skips identity deletion for apps published before per-app identities", async () => {
    const arm = createArm();

    await deleteAzureDeployment(
      {
        appRequestId: "req1",
        resourceGroup: "rg-cu-apps-published",
        webAppName: "app-campus-dashboard-clx9abc1",
        postgresServer: "psql-cu-apps-published",
        databaseName: null,
        keyVaultName: null,
        managedIdentityName: null,
      },
      { config, arm, graph: { removeRedirectUri: vi.fn() } },
    );

    expect(arm.deleteUserAssignedIdentity).not.toHaveBeenCalled();
  });
});

it("removes browser callbacks only from the verified managed hostname, before deleting the app", async () => {
  const arm = createArm();
  const graph = { removeRedirectUri: vi.fn() };
  const host = "owned.azurewebsites.net";
  const input = {
    appRequestId: "one", webAppName: "owned", resourceGroup: "rg", postgresServer: null,
    databaseName: null, entraLogin: true, azureDefaultHostName: host, primaryPublishUrl: "https://custom.test",
  };
  arm.getWebAppMetadata.mockResolvedValue({
    exists: true, defaultHostName: host, tags: { managedBy: "cu-app-portal", appRequestId: "different" },
  });
  await expect(deleteAzureDeployment(input, { config, arm, graph })).rejects.toThrow(/not tagged/);
  expect(arm.deleteWebApp).not.toHaveBeenCalled();
  expect(graph.removeRedirectUri).not.toHaveBeenCalled();
  arm.getWebAppMetadata.mockResolvedValue({
    exists: true, defaultHostName: host, tags: { managedBy: "cu-app-portal", appRequestId: "one" },
  });
  await deleteAzureDeployment(input, { config, arm, graph });
  expect(graph.removeRedirectUri.mock.calls.map(([input]) => input.redirectUri)).toEqual([
    `https://${host}/api/auth/callback/microsoft-entra-id`, `https://${host}/auth/callback`,
  ]);
  expect(graph.removeRedirectUri.mock.invocationCallOrder[1]).toBeLessThan(arm.deleteWebApp.mock.invocationCallOrder[0]);
});
