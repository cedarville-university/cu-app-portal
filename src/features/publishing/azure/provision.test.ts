import { describe, expect, it, vi } from "vitest";
import { saveEnvironmentVariables } from "@/features/env-vars/service";
import type { EnvironmentLock } from "@/features/env-vars/lock";
import { provisionAzureTarget } from "./provision";
import type { AzurePublishConfig } from "./config";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(repair: boolean) {
  const appRequest = {
    id: "import-a", appName: "Example", infrastructureName: "Example",
    azureNameSuffix: "cba98765432100", template: { slug: "web-app" },
    azureWebAppName: "app-example-cba98765432100", azureKeyVaultName: null, azureKeyVaultUri: null,
  };
  let settings: Record<string, string> = { REMOVE: "gone", CHANGE: "old" };
  const rows = new Map(Object.entries(settings).map(([key, value]) => [key, { key, value, isSecret: false }]));
  const prisma = {
    appEnvironmentVariable: {
      findMany: async () => [...rows.values()],
      upsert: async ({ create }: { create: { key: string; value: string; isSecret: boolean } }) => rows.set(create.key, create),
      delete: async ({ where }: { where: { appRequestId_key: { key: string } } }) => rows.delete(where.appRequestId_key.key),
    },
  } as never;
  let tail = Promise.resolve();
  const withEnvironmentLock: EnvironmentLock = async (appId, execute) => {
    expect(appId).toBe(appRequest.id);
    const previous = tail;
    const release = signal();
    tail = release.promise;
    await previous;
    try { return await execute(prisma, appRequest); }
    finally { release.resolve(); }
  };
  const arm = {
    assertOwnedVault: vi.fn(), assertOwnedWebApp: vi.fn(),
    appServicePlanId: vi.fn(), webAppId: vi.fn(), keyVaultId: vi.fn(),
    putPostgresDatabase: vi.fn().mockResolvedValue({ created: false }), putWebApp: vi.fn().mockResolvedValue({ identity: { principalId: "web" } }),
    putUserAssignedIdentity: vi.fn().mockResolvedValue({ principalId: "deploy", clientId: "client" }),
    ensureSystemAssignedIdentity: vi.fn(), putRoleAssignment: vi.fn(),
    putKeyVault: vi.fn().mockResolvedValue({ vaultUri: "https://kv-exampl-cba98765432100.vault.azure.net" }),
    getAppSettings: vi.fn(async () => ({ exists: true as const, settings: { ...settings } })),
    putAppSettings: vi.fn(async (next: { settings: Record<string, string> }) => { settings = { ...next.settings }; }),
  };
  const onTargetCreated = vi.fn();
  const deps = {
    prisma, arm, withEnvironmentLock, provisionLogin: vi.fn().mockResolvedValue("isolated"),
    config: { resourceGroup: "rg", postgresServer: "server" } as AzurePublishConfig,
    createKeyVaultClient: () => ({ readDatabaseUrl: vi.fn(), setSecret: vi.fn(), deleteSecret: vi.fn() }),
  };
  const provision = (databaseProvider: "postgresql" | "none") => provisionAzureTarget({
    deps, appRequest, repair, onTargetCreated, tags: { appRequestId: appRequest.id, managedBy: "cu-app-portal" },
    databaseProvider, entraLogin: false, runtime: { azureRuntimeStack: "node", startupCommand: "npm start" },
  });
  const save = () => saveEnvironmentVariables(deps, {
    appRequest, changes: [
      { operation: "set", key: "ADD", value: "added", isSecret: false },
      { operation: "set", key: "CHANGE", value: "new", isSecret: false },
      { operation: "delete", key: "REMOVE" },
    ],
  });
  return { provision, save, arm, onTargetCreated, rows, live: () => settings, provisionLogin: deps.provisionLogin };
}

describe.each([false, true])("Azure provisioning (repair=%s)", repair => {
  it("preserves an existing legacy reference until explicit migration", async () => {
    const f = fixture(repair);
    f.provisionLogin.mockResolvedValue("legacy");
    const reference = "@Microsoft.KeyVault(SecretUri=https://kv-exampl-cba98765432100.vault.azure.net/secrets/DATABASE-URL)";
    f.live().DATABASE_URL = reference;
    await f.provision("postgresql");
    expect(f.live().DATABASE_URL).toBe(reference);
  });

  it.each(["", "postgresql://old", "@Microsoft.KeyVault(SecretUri=https://other.vault.azure.net/secrets/DATABASE-URL)"])(
    "never manufactures or redirects a legacy credential (%s)", async value => {
      const f = fixture(repair);
      f.provisionLogin.mockResolvedValue("legacy");
      f.live().DATABASE_URL = value;
      await expect(f.provision("postgresql")).rejects.toThrow(/migration/);
      expect(f.arm.putAppSettings).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])("keeps concurrent additions, edits and deletions (save first=%s)", async saveFirst => {
    const f = fixture(repair);
    const entered = signal();
    const resume = signal();
    const put = f.arm.putAppSettings.getMockImplementation()!;
    f.arm.putAppSettings.mockImplementationOnce(async input => {
      entered.resolve();
      await resume.promise;
      await put(input);
    });
    const first = saveFirst ? f.save() : f.provision("none");
    await entered.promise;
    const second = saveFirst ? f.provision("none") : f.save();
    await new Promise(resolve => setTimeout(resolve, 0));
    const attemptsWhileBusy = f.arm.putAppSettings.mock.calls.length;
    resume.resolve();
    await Promise.all([first, second]);
    expect(attemptsWhileBusy).toBe(1);
    expect(f.live()).toMatchObject({ ADD: "added", CHANGE: "new", NODE_ENV: "production" });
    expect(f.live()).not.toHaveProperty("REMOVE");
    expect([...f.rows.keys()].sort()).toEqual(["ADD", "CHANGE"]);
  });

  it.each([
    ["putPostgresDatabase", 0], ["putWebApp", 1], ["putUserAssignedIdentity", 2],
    ["putRoleAssignment", 3], ["putKeyVault", 3], ["putAppSettings", 4],
  ] as const)("checkpoints only confirmed resources before %s fails", async (method, count) => {
    const f = fixture(repair);
    f.arm[method].mockRejectedValueOnce(new Error("provider failure"));
    await expect(f.provision("postgresql")).rejects.toThrow("provider failure");
    const names = ["azureDatabaseName", "azureWebAppName", "azureManagedIdentityName", "azureKeyVaultName"];
    expect(f.onTargetCreated.mock.calls).toHaveLength(count);
    for (const [index, [target]] of f.onTargetCreated.mock.calls.entries()) {
      expect(target[names[index]]).toMatch(/cba98765432100$/);
    }
  });
});
