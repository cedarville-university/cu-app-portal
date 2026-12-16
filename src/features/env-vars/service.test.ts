import { describe, expect, it, vi } from "vitest";

import {
  saveEnvironmentVariables,
  deleteEnvironmentVariable,
  saveEnvironmentVariable,
  type EnvVarAppRequest,
  type EnvVarServiceDeps,
} from "./service";

const unpublishedAppRequest: EnvVarAppRequest = {
  id: "clx9abc123zzzzzzzzzz",
  appName: "Campus Dashboard",
  infrastructureName: "Campus Dashboard",
  azureWebAppName: null,
  azureKeyVaultName: null,
  azureKeyVaultUri: null,
};

const publishedAppRequest: EnvVarAppRequest = {
  ...unpublishedAppRequest,
  azureWebAppName: "app-campus-dashboard-clx9abc1",
};

const publishedWithVault: EnvVarAppRequest = {
  ...publishedAppRequest,
  azureKeyVaultName: "kv-campus-dashb-clx9abc1",
  azureKeyVaultUri: "https://kv-campus-dashb-clx9abc1.vault.azure.net",
};

function createDeps({
  existingVariables = [] as Array<{
    key: string;
    isSecret: boolean;
    value: string | null;
  }>,
} = {}) {
  const keyVault = {
    setSecret: vi.fn().mockResolvedValue(undefined),
    deleteSecret: vi.fn().mockResolvedValue(undefined),
  };
  const arm = {
    assertOwnedWebApp: vi.fn(), assertOwnedVault: vi.fn(),
    keyVaultId: vi.fn(
      (resourceGroup: string, name: string) =>
        `/subscriptions/sub/resourceGroups/${resourceGroup}/providers/Microsoft.KeyVault/vaults/${name}`,
    ),
    putKeyVault: vi.fn().mockResolvedValue({
      vaultUri: "https://kv-campus-dashb-clx9abc1.vault.azure.net",
    }),
    getAppSettings: vi.fn().mockResolvedValue({
      exists: true,
      settings: { NODE_ENV: "production", KEEP_ME: "yes" },
    }),
    putAppSettings: vi.fn().mockResolvedValue(undefined),
    putRoleAssignment: vi.fn().mockResolvedValue(undefined),
    ensureSystemAssignedIdentity: vi
      .fn()
      .mockResolvedValue({ principalId: "webapp-principal" }),
  };
  const prisma = {
    appRequest: {
      update: vi.fn().mockResolvedValue({}),
    },
    appEnvironmentVariable: {
      findMany: vi.fn().mockResolvedValue(existingVariables),
      upsert: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    },
  };

  return {
    deps: {
      prisma: prisma as never,
      withEnvironmentLock: async <T>(_appId: string, execute: (db: EnvVarServiceDeps["prisma"]) => Promise<T>) => execute(prisma as never),
      config: {
        resourceGroup: "rg-cu-apps-published",
        location: "eastus2",
        azureTenantId: "tenant-id",
      },
      arm,
      createKeyVaultClient: vi.fn().mockReturnValue(keyVault),
    },
    prisma,
    arm,
    keyVault,
  };
}

describe("saveEnvironmentVariable", () => {
  it("uses the original app, vault fallback, and saved resource group after a display rename", async () => {
    const { deps, arm } = createDeps();
    await saveEnvironmentVariable(deps, {
      appRequest: { ...publishedAppRequest, appName: "New Display Name", infrastructureName: "Campus Dashboard", azureResourceGroup: "original-rg" },
      key: "API_KEY", value: "test-secret", isSecret: true,
    });
    expect(arm.putKeyVault).toHaveBeenCalledWith(expect.objectContaining({ name: "kv-campus-dashb-clx9abc1", resourceGroup: "original-rg" }));
    expect(arm.putAppSettings).toHaveBeenCalledWith(expect.objectContaining({ name: "app-campus-dashboard-clx9abc1", resourceGroup: "original-rg" }));
  });

  it("reuses a saved vault name even when its URI needs repair", async () => {
    const { deps, arm } = createDeps();
    await saveEnvironmentVariable(deps, {
      appRequest: { ...publishedAppRequest, appName: "New Display Name", infrastructureName: "Campus Dashboard", azureKeyVaultName: "original-vault" },
      key: "API_KEY", value: "test-secret", isSecret: true,
    });
    expect(arm.putKeyVault).toHaveBeenCalledWith(expect.objectContaining({ name: "original-vault" }));
  });
  it("stores a non-secret for an unpublished app without touching azure", async () => {
    const { deps, prisma, arm } = createDeps();

    await saveEnvironmentVariable(deps, {
      appRequest: unpublishedAppRequest,
      key: "FEATURE_FLAG",
      value: "on",
      isSecret: false,
    });

    expect(arm.putKeyVault).not.toHaveBeenCalled();
    expect(arm.putAppSettings).not.toHaveBeenCalled();
    expect(prisma.appEnvironmentVariable.upsert).toHaveBeenCalledWith({
      where: {
        appRequestId_key: {
          appRequestId: "clx9abc123zzzzzzzzzz",
          key: "FEATURE_FLAG",
        },
      },
      create: {
        appRequestId: "clx9abc123zzzzzzzzzz",
        key: "FEATURE_FLAG",
        isSecret: false,
        value: "on",
      },
      update: { isSecret: false, value: "on" },
    });
  });

  it("rejects reserved keys", async () => {
    const { deps, prisma } = createDeps();

    await expect(
      saveEnvironmentVariable(deps, {
        appRequest: unpublishedAppRequest,
        key: "DATABASE_URL",
        value: "x",
        isSecret: false,
      }),
    ).rejects.toThrow("reserved");
    expect(prisma.appEnvironmentVariable.upsert).not.toHaveBeenCalled();
  });

  it("rejects a key that clashes case-insensitively with an existing variable", async () => {
    const { deps } = createDeps({
      existingVariables: [{ key: "API_KEY", isSecret: false, value: "x" }],
    });

    await expect(
      saveEnvironmentVariable(deps, {
        appRequest: unpublishedAppRequest,
        key: "api_key",
        value: "y",
        isSecret: false,
      }),
    ).rejects.toThrow('already exists as "API_KEY"');
  });

  it("rejects changing a variable between secret and non-secret", async () => {
    const { deps } = createDeps({
      existingVariables: [{ key: "API_KEY", isSecret: true, value: null }],
    });

    await expect(
      saveEnvironmentVariable(deps, {
        appRequest: unpublishedAppRequest,
        key: "API_KEY",
        value: "y",
        isSecret: false,
      }),
    ).rejects.toThrow("Delete it first");
  });

  it("creates the vault lazily, stores the secret, and records vault fields", async () => {
    const { deps, prisma, keyVault } = createDeps();

    await saveEnvironmentVariable(deps, {
      appRequest: unpublishedAppRequest,
      key: "API_KEY",
      value: "s3cret",
      isSecret: true,
    });

    expect(deps.arm.putKeyVault).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "kv-campus-dashb-clx9abc1",
      location: "eastus2",
      tenantId: "tenant-id",
      tags: {
        managedBy: "cu-app-portal",
        appRequestId: "clx9abc123zzzzzzzzzz",
      },
    });
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "clx9abc123zzzzzzzzzz" },
      data: {
        azureResourceGroup: "rg-cu-apps-published",
        azureKeyVaultName: "kv-campus-dashb-clx9abc1",
        azureKeyVaultUri: "https://kv-campus-dashb-clx9abc1.vault.azure.net",
      },
    });
    expect(keyVault.setSecret).toHaveBeenCalledWith({
      name: "API-KEY",
      value: "s3cret",
    });
    expect(prisma.appEnvironmentVariable.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ isSecret: true, value: null }),
      }),
    );
  });

  it("merges into live app settings and grants vault access for a published app", async () => {
    const { deps, arm } = createDeps();

    await saveEnvironmentVariable(deps, {
      appRequest: publishedAppRequest,
      key: "API_KEY",
      value: "s3cret",
      isSecret: true,
    });

    expect(arm.ensureSystemAssignedIdentity).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "app-campus-dashboard-clx9abc1",
    });
    expect(arm.putRoleAssignment).toHaveBeenCalledWith({
      scope:
        "/subscriptions/sub/resourceGroups/rg-cu-apps-published/providers/Microsoft.KeyVault/vaults/kv-campus-dashb-clx9abc1",
      roleDefinitionId: "4633458b-17de-408a-b874-0445c86b69e6",
      principalId: "webapp-principal",
    });
    expect(arm.putAppSettings).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "app-campus-dashboard-clx9abc1",
      settings: {
        NODE_ENV: "production",
        KEEP_ME: "yes",
        API_KEY:
          "@Microsoft.KeyVault(SecretUri=https://kv-campus-dashb-clx9abc1.vault.azure.net/secrets/API-KEY)",
      },
    });
  });

  it("does not persist the row when azure fails", async () => {
    const { deps, prisma, arm } = createDeps();
    arm.putAppSettings.mockRejectedValue(new Error("Azure ARM request failed: 403"));

    await expect(
      saveEnvironmentVariable(deps, {
        appRequest: publishedAppRequest,
        key: "FEATURE_FLAG",
        value: "on",
        isSecret: false,
      }),
    ).rejects.toThrow("403");
    expect(prisma.appEnvironmentVariable.upsert).not.toHaveBeenCalled();
  });

  it("does not persist the row when app does not exist", async () => {
    const { deps, prisma, arm } = createDeps();
    arm.getAppSettings.mockResolvedValue({ exists: false, settings: {} });

    await expect(
      saveEnvironmentVariable(deps, {
        appRequest: publishedAppRequest,
        key: "FEATURE_FLAG",
        value: "on",
        isSecret: false,
      }),
    ).rejects.toThrow(/could not be found/);
    expect(prisma.appEnvironmentVariable.upsert).not.toHaveBeenCalled();
  });
});

describe("deleteEnvironmentVariable", () => {
  it("removes the app setting, vault secret, and row", async () => {
    const { deps, prisma, arm, keyVault } = createDeps({
      existingVariables: [{ key: "API_KEY", isSecret: true, value: null }],
    });

    await deleteEnvironmentVariable(deps, {
      appRequest: publishedWithVault,
      key: "API_KEY",
    });

    expect(arm.putAppSettings).toHaveBeenCalledWith({
      resourceGroup: "rg-cu-apps-published",
      name: "app-campus-dashboard-clx9abc1",
      settings: { NODE_ENV: "production", KEEP_ME: "yes" },
    });
    expect(keyVault.deleteSecret).toHaveBeenCalledWith({ name: "API-KEY" });
    expect(prisma.appEnvironmentVariable.delete).toHaveBeenCalledWith({
      where: {
        appRequestId_key: {
          appRequestId: "clx9abc123zzzzzzzzzz",
          key: "API_KEY",
        },
      },
    });
  });

  it("throws when the variable does not exist", async () => {
    const { deps } = createDeps();

    await expect(
      deleteEnvironmentVariable(deps, {
        appRequest: publishedWithVault,
        key: "MISSING",
      }),
    ).rejects.toThrow("was not found");
  });

  it("does not persist deletion when azure fails (azure-first ordering)", async () => {
    const { deps, prisma, arm, keyVault } = createDeps({
      existingVariables: [{ key: "API_KEY", isSecret: true, value: null }],
    });
    arm.putAppSettings.mockRejectedValue(new Error("Azure ARM request failed: 503"));

    await expect(
      deleteEnvironmentVariable(deps, {
        appRequest: publishedWithVault,
        key: "API_KEY",
      }),
    ).rejects.toThrow(/503/);
    expect(prisma.appEnvironmentVariable.delete).not.toHaveBeenCalled();
    expect(keyVault.deleteSecret).not.toHaveBeenCalled();
  });
});


describe("saveEnvironmentVariables", () => {
  it("applies multiple edits and deletion with one live settings update", async () => {
    const { deps, prisma, arm } = createDeps({ existingVariables: [
      { key: "KEEP_ME", value: "yes", isSecret: false },
    ] });
    await saveEnvironmentVariables(deps, { appRequest: publishedAppRequest, changes: [
      { operation: "set", key: "FIRST", value: "one", isSecret: false },
      { operation: "set", key: "SECOND", value: "two", isSecret: false },
      { operation: "delete", key: "KEEP_ME" },
    ] });
    expect(arm.putAppSettings).toHaveBeenCalledTimes(1);
    expect(arm.putAppSettings).toHaveBeenCalledWith(expect.objectContaining({
      settings: { NODE_ENV: "production", FIRST: "one", SECOND: "two" },
    }));
    expect(prisma.appEnvironmentVariable.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.appEnvironmentVariable.delete).toHaveBeenCalledTimes(1);
  });

  it("validates every edit before any external mutation", async () => {
    const { deps, prisma, arm, keyVault } = createDeps();
    await expect(saveEnvironmentVariables(deps, { appRequest: publishedAppRequest, changes: [
      { operation: "set", key: "API_KEY", value: "secret", isSecret: true },
      { operation: "set", key: "DATABASE_URL", value: "invalid", isSecret: false },
    ] })).rejects.toThrow("reserved");
    expect(arm.putKeyVault).not.toHaveBeenCalled();
    expect(keyVault.setSecret).not.toHaveBeenCalled();
    expect(prisma.appEnvironmentVariable.upsert).not.toHaveBeenCalled();
  });

  it("rejects duplicate normalized keys within the batch", async () => {
    const { deps, arm } = createDeps();
    await expect(saveEnvironmentVariables(deps, { appRequest: publishedAppRequest, changes: [
      { operation: "set", key: "API_KEY", value: "one", isSecret: false },
      { operation: "set", key: "api_key", value: "two", isSecret: false },
    ] })).rejects.toThrow(/duplicate/i);
    expect(arm.putAppSettings).not.toHaveBeenCalled();
  });

  it("creates one vault for multiple secrets and never stores their values in the database", async () => {
    const { deps, arm, keyVault, prisma } = createDeps();
    await saveEnvironmentVariables(deps, { appRequest: publishedAppRequest, changes: [
      { operation: "set", key: "FIRST", value: "secret1", isSecret: true },
      { operation: "set", key: "SECOND", value: "secret2", isSecret: true },
    ] });
    expect(arm.putKeyVault).toHaveBeenCalledTimes(1);
    expect(arm.putAppSettings).toHaveBeenCalledTimes(1);
    expect(keyVault.setSecret).toHaveBeenCalledTimes(2);
    for (const [input] of prisma.appEnvironmentVariable.upsert.mock.calls) {
      expect(input.create.value).toBeNull();
    }
  });

  it("does not persist any edits or delete secrets if the live settings update fails", async () => {
    const { deps, arm, prisma, keyVault } = createDeps({ existingVariables: [
      { key: "OLD_SECRET", value: null, isSecret: true },
    ] });
    arm.putAppSettings.mockRejectedValue(new Error("Azure failed"));
    await expect(saveEnvironmentVariables(deps, { appRequest: publishedWithVault, changes: [
      { operation: "set", key: "FIRST", value: "one", isSecret: false },
      { operation: "delete", key: "OLD_SECRET" },
    ] })).rejects.toThrow("Azure failed");
    expect(prisma.appEnvironmentVariable.upsert).not.toHaveBeenCalled();
    expect(prisma.appEnvironmentVariable.delete).not.toHaveBeenCalled();
    expect(keyVault.deleteSecret).not.toHaveBeenCalled();
  });
});

it("can retry a batch whose deletion was already persisted", async () => {
  const { deps, arm } = createDeps();
  await saveEnvironmentVariables(deps, { appRequest: publishedAppRequest, changes: [
    { operation: "delete", key: "ALREADY_DELETED" },
    { operation: "set", key: "REMAINING", value: "done", isSecret: false },
  ] });
  expect(arm.putAppSettings).toHaveBeenCalledWith(expect.objectContaining({
    settings: { NODE_ENV: "production", KEEP_ME: "yes", REMAINING: "done" },
  }));
});
