import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { assertPortalOwnership } from "./naming";

type FetchLike = typeof fetch;

type AzureArmClientOptions = {
  subscriptionId: string;
  tokenProvider: () => Promise<string>;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
  databaseOwners?: typeof databaseOwnersInScope;
};

type AzureWebAppResponse = {
  properties?: {
    defaultHostName?: string;
  };
  identity?: {
    principalId?: string;
  };
};

type AzureUserAssignedIdentityResponse = {
  properties?: {
    clientId?: string;
    principalId?: string;
  };
};

type AzureFederatedIdentityCredentialResponse = {
  name: string;
  properties?: {
    issuer?: string;
    subject?: string;
    audiences?: string[];
  };
};

export type FederatedIdentityCredentialSummary = {
  name: string;
  issuer: string;
  subject: string;
  audiences: string[];
};

export const KEY_VAULT_SECRETS_USER_ROLE_DEFINITION_ID =
  "4633458b-17de-408a-b874-0445c86b69e6";
export const WEBSITE_CONTRIBUTOR_ROLE_DEFINITION_ID =
  "de139f84-1756-47ae-9be6-808fbbe84772";

const MANAGED_IDENTITY_API_VERSION = "2023-01-31";
const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const AZURE_TOKEN_EXCHANGE_AUDIENCE = "api://AzureADTokenExchange";
const ROLE_ASSIGNMENT_PRINCIPAL_RETRY_DELAYS_MS = [2000, 4000, 8000];
const FEDERATED_CREDENTIAL_CONFLICT_RETRY_DELAYS_MS = [500, 1000, 2000];

function defaultSleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function deterministicGuid(input: string) {
  const hash = createHash("sha256").update(input).digest("hex");

  return [
    hash.slice(0, 8),
    hash.slice(8, 12),
    hash.slice(12, 16),
    hash.slice(16, 20),
    hash.slice(20, 32),
  ].join("-");
}

async function readJson<T>(response: Response): Promise<T> {
  const text = await response.text();

  if (!response.ok) {
    throw new Error(`Azure ARM request failed: ${response.status} ${text}`);
  }

  const body = text ? (JSON.parse(text) as T) : null;

  return body as T;
}

async function requireAzureStatus(response: Response, expectedStatuses: number[]) {
  if (expectedStatuses.includes(response.status)) {
    return;
  }

  const text = await response.text();

  throw new Error(`Azure ARM request failed: ${response.status} ${text}`);
}

function toStringSettings(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const settings: Record<string, string> = {};

  for (const [key, settingValue] of Object.entries(value)) {
    if (typeof settingValue === "string") {
      settings[key] = settingValue;
    }
  }

  return settings;
}

type DatabaseTarget = { resourceGroup: string; serverName: string; databaseName: string };
type ResourceTarget = { resourceGroup: string; name: string; appRequestId: string };

async function databaseOwnersInScope(input: DatabaseTarget) {
  // Include incomplete legacy bindings so they cannot silently overlap
  // an otherwise unambiguous database.
  return prisma.appRequest.findMany({
    where: {
      azureDatabaseName: { equals: input.databaseName, mode: "insensitive" },
      AND: [
        { OR: [{ azureResourceGroup: { equals: input.resourceGroup, mode: "insensitive" } }, { azureResourceGroup: null }] },
        { OR: [{ azurePostgresServer: { equals: input.serverName, mode: "insensitive" } }, { azurePostgresServer: null }] },
      ],
    },
    select: { id: true, azureResourceGroup: true, azurePostgresServer: true },
    take: 2,
  });
}

export function createAzureArmClient({
  subscriptionId,
  tokenProvider,
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
  databaseOwners = databaseOwnersInScope,
}: AzureArmClientOptions) {
  async function headers() {
    return {
      Authorization: `Bearer ${await tokenProvider()}`,
      "Content-Type": "application/json",
    };
  }

  function resourceUrl(path: string, apiVersion: string) {
    return `https://management.azure.com/subscriptions/${subscriptionId}${path}?api-version=${apiVersion}`;
  }

  function userAssignedIdentityPath(resourceGroup: string, name: string) {
    return `/resourceGroups/${resourceGroup}/providers/Microsoft.ManagedIdentity/userAssignedIdentities/${name}`;
  }

  function webAppPath(input: Pick<ResourceTarget, "resourceGroup" | "name">) {
    return `/resourceGroups/${input.resourceGroup}/providers/Microsoft.Web/sites/${input.name}`;
  }

  function vaultPath(input: Pick<ResourceTarget, "resourceGroup" | "name">) {
    return `/resourceGroups/${input.resourceGroup}/providers/Microsoft.KeyVault/vaults/${input.name}`;
  }

  function databasePath(input: DatabaseTarget) {
    return `/resourceGroups/${input.resourceGroup}/providers/Microsoft.DBforPostgreSQL/flexibleServers/${input.serverName}/databases/${input.databaseName}`;
  }

  async function readResource(path: string, version: string) {
    const response = await fetchImpl(resourceUrl(path, version), {
      method: "GET", headers: await headers(), cache: "no-store",
      redirect: "manual", signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    const data = await readJson<{
      id?: string; tags?: Record<string, string>;
      properties?: { vaultUri?: string; defaultHostName?: string; fullyQualifiedDomainName?: string };
    }>(response);
    const expected = `/subscriptions/${subscriptionId}${path}`;
    if (!data || (data.id && data.id.toLowerCase() !== expected.toLowerCase())) {
      throw new Error("Azure resource identity could not be verified.");
    }
    return data;
  }

  async function ownedResource(path: string, version: string, requestId: string) {
    if (!requestId) throw new Error("Missing Azure ownership identity.");
    const data = await readResource(path, version);
    if (data) assertPortalOwnership(data.tags, requestId, path);
    return data;
  }

  async function assertOwnedWebApp(input: ResourceTarget) {
    const app = await ownedResource(webAppPath(input), "2023-12-01", input.appRequestId);
    if (!app) throw new Error("The Azure Web App could not be found.");
    return app.properties?.defaultHostName;
  }

  async function assertOwnedVault(input: ResourceTarget & { vaultUri: string }) {
    const vault = await ownedResource(vaultPath(input), "2023-07-01", input.appRequestId);
    if (!vault || vault.properties?.vaultUri?.replace(/\/+$/, "") !== input.vaultUri.replace(/\/+$/, "")) {
      throw new Error("The saved Key Vault address does not match the managed vault.");
    }
  }

  async function ownedDatabase(input: DatabaseTarget, appRequestId: string) {
    const data = await readResource(databasePath(input), "2023-06-01-preview");
    const owners = await databaseOwners(input);
    if (!data && owners.every(owner => owner.id === appRequestId)) return false;
    // Flexible Server database children don't normally expose tags. Require
    // the provider ID and a single persisted binding to this server instead.
    if (data?.tags) assertPortalOwnership(data.tags, appRequestId, input.databaseName);
    if (!data?.id || owners.length !== 1 || owners[0].id !== appRequestId ||
        !owners[0].azureResourceGroup || !owners[0].azurePostgresServer) {
      throw new Error("Database ownership is ambiguous. Ask an administrator to reconcile the Azure binding.");
    }
    return true;
  }

  async function assertPostgresServer(input: { resourceGroup: string; serverName: string }) {
    const parent = await readResource(
      `/resourceGroups/${input.resourceGroup}/providers/Microsoft.DBforPostgreSQL/flexibleServers/${input.serverName}`,
      "2024-08-01",
    );
    if (!parent?.id || parent.properties?.fullyQualifiedDomainName !== input.serverName + ".postgres.database.azure.com")
      throw Error("Managed PostgreSQL server identity could not be verified.");
  }

  function federatedCredentialsPath(resourceGroup: string, identityName: string) {
    return `${userAssignedIdentityPath(resourceGroup, identityName)}/federatedIdentityCredentials`;
  }

  async function listFederatedIdentityCredentials(input: {
    resourceGroup: string;
    identityName: string;
  }): Promise<FederatedIdentityCredentialSummary[]> {
    const data = await readJson<{
      value?: AzureFederatedIdentityCredentialResponse[];
    }>(
      await fetchImpl(
        resourceUrl(
          federatedCredentialsPath(input.resourceGroup, input.identityName),
          MANAGED_IDENTITY_API_VERSION,
        ),
        { method: "GET", headers: await headers() },
      ),
    );

    return (data.value ?? []).map((credential) => ({
      name: credential.name,
      issuer: credential.properties?.issuer ?? "",
      subject: credential.properties?.subject ?? "",
      audiences: credential.properties?.audiences ?? [],
    }));
  }

  async function deleteFederatedIdentityCredential(input: {
    resourceGroup: string;
    identityName: string;
    name: string;
  }) {
    await requireAzureStatus(
      await fetchImpl(
        resourceUrl(
          `${federatedCredentialsPath(input.resourceGroup, input.identityName)}/${input.name}`,
          MANAGED_IDENTITY_API_VERSION,
        ),
        { method: "DELETE", headers: await headers() },
      ),
      [200, 202, 204, 404],
    );
  }

  async function putFederatedIdentityCredential(input: {
    resourceGroup: string;
    identityName: string;
    name: string;
    subject: string;
  }) {
    const url = resourceUrl(
      `${federatedCredentialsPath(input.resourceGroup, input.identityName)}/${input.name}`,
      MANAGED_IDENTITY_API_VERSION,
    );
    const body = JSON.stringify({
      properties: {
        issuer: GITHUB_ACTIONS_ISSUER,
        subject: input.subject,
        audiences: [AZURE_TOKEN_EXCHANGE_AUDIENCE],
      },
    });

    for (
      let attempt = 0;
      attempt <= FEDERATED_CREDENTIAL_CONFLICT_RETRY_DELAYS_MS.length;
      attempt += 1
    ) {
      const response = await fetchImpl(url, {
        method: "PUT",
        headers: await headers(),
        body,
      });

      if (
        response.status !== 409 ||
        attempt === FEDERATED_CREDENTIAL_CONFLICT_RETRY_DELAYS_MS.length
      ) {
        await readJson<unknown>(response);
        return;
      }

      await response.text();
      await sleepImpl(FEDERATED_CREDENTIAL_CONFLICT_RETRY_DELAYS_MS[attempt]);
    }
  }

  async function getAppSettings(input: {
    resourceGroup: string;
    name: string;
  }) {
    const response = await fetchImpl(
      resourceUrl(
        `${webAppPath(input)}/config/appsettings/list`,
        "2023-12-01",
      ),
      {
        method: "POST",
        signal: AbortSignal.timeout(15_000),
        headers: await headers(),
      },
    );

    if (response.status === 404) {
      return { exists: false as const, settings: {} };
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Azure ARM settings read failed: ${response.status}`);
    }
    const data = await readJson<{ properties?: unknown }>(response);

    return {
      exists: true as const,
      settings: toStringSettings(data.properties),
    };
  }

  function isPrincipalNotFound(status: number, text: string) {
    return status === 400 && text.includes("PrincipalNotFound");
  }

  return {
    assertOwnedWebApp,
    assertOwnedVault,
    async getWebAppMetadata(input: { resourceGroup: string; name: string }) {
      const response = await fetchImpl(resourceUrl(`/resourceGroups/${encodeURIComponent(input.resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(input.name)}`, "2025-03-01"),
        { method: "GET", headers: await headers(), redirect: "manual", signal: AbortSignal.timeout(10_000) });
      if (response.status === 404) { await response.body?.cancel(); return { exists: false as const, state: "UNKNOWN", tags: {} as Record<string, string> }; }
      const result = await readJson<{ properties?: { state?: string; defaultHostName?: string }; tags?: Record<string, string> }>(response);
      return { exists: true as const, state: result.properties?.state ?? "UNKNOWN", tags: result.tags ?? {}, defaultHostName: result.properties?.defaultHostName ?? null };
    },
    async restartWebApp(input: { resourceGroup: string; name: string; authorizeMutation: () => Promise<void> }) {
      const authorization = await headers();
      await input.authorizeMutation();
      const response = await fetchImpl(resourceUrl(`/resourceGroups/${encodeURIComponent(input.resourceGroup)}/providers/Microsoft.Web/sites/${encodeURIComponent(input.name)}/restart`, "2025-03-01"),
        { method: "POST", headers: authorization, redirect: "manual", signal: AbortSignal.timeout(10_000) });
      await requireAzureStatus(response, [200]);
      await response.body?.cancel();
    },
    appServicePlanId(resourceGroup: string, name: string) {
      return `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Web/serverfarms/${name}`;
    },
    webAppId(resourceGroup: string, name: string) {
      return `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Web/sites/${name}`;
    },
    userAssignedIdentityId(resourceGroup: string, name: string) {
      return `/subscriptions/${subscriptionId}${userAssignedIdentityPath(resourceGroup, name)}`;
    },
    async putUserAssignedIdentity(input: {
      resourceGroup: string;
      name: string;
      location: string;
      tags: Record<string, string>;
    }) {
      const existing = await ownedResource(userAssignedIdentityPath(input.resourceGroup, input.name), MANAGED_IDENTITY_API_VERSION, input.tags.appRequestId);
      const writeHeaders = { ...await headers(), ...(!existing && { "If-None-Match": "*" }) };
      const data = await readJson<AzureUserAssignedIdentityResponse>(
        await fetchImpl(
          resourceUrl(
            userAssignedIdentityPath(input.resourceGroup, input.name),
            MANAGED_IDENTITY_API_VERSION,
          ),
          {
            method: "PUT",
            headers: writeHeaders,
            body: JSON.stringify({
              location: input.location,
              tags: input.tags,
            }),
          },
        ),
      );

      if (!data.properties?.clientId || !data.properties.principalId) {
        throw new Error(
          `Azure managed identity ${input.name} did not return a client and principal id.`,
        );
      }

      return {
        clientId: data.properties.clientId,
        principalId: data.properties.principalId,
      };
    },
    async getUserAssignedIdentity(input: {
      resourceGroup: string;
      name: string;
    }): Promise<
      | { exists: false }
      | { exists: true; clientId: string; principalId: string }
    > {
      const response = await fetchImpl(
        resourceUrl(
          userAssignedIdentityPath(input.resourceGroup, input.name),
          MANAGED_IDENTITY_API_VERSION,
        ),
        { method: "GET", headers: await headers() },
      );

      if (response.status === 404) {
        await response.text();
        return { exists: false };
      }

      const data = await readJson<AzureUserAssignedIdentityResponse>(response);

      if (!data.properties?.clientId || !data.properties.principalId) {
        throw new Error(
          `Azure managed identity ${input.name} did not return a client and principal id.`,
        );
      }

      return {
        exists: true,
        clientId: data.properties.clientId,
        principalId: data.properties.principalId,
      };
    },
    async deleteUserAssignedIdentity(input: {
      appRequestId: string;
      resourceGroup: string;
      name: string;
      authorizeMutation?: () => Promise<void>;
    }) {
      if (!await ownedResource(userAssignedIdentityPath(input.resourceGroup, input.name), MANAGED_IDENTITY_API_VERSION, input.appRequestId)) return;
      const authorization = await headers();
      await input.authorizeMutation?.();
      await requireAzureStatus(
        await fetchImpl(
          resourceUrl(
            userAssignedIdentityPath(input.resourceGroup, input.name),
            MANAGED_IDENTITY_API_VERSION,
          ),
          { method: "DELETE", headers: authorization },
        ),
        [200, 202, 204, 404],
      );
    },
    listFederatedIdentityCredentials,
    async ensureFederatedIdentityCredential(input: {
      appRequestId: string;
      resourceGroup: string;
      identityName: string;
      name: string;
      subject: string;
    }) {
      if (!await ownedResource(userAssignedIdentityPath(input.resourceGroup, input.identityName), MANAGED_IDENTITY_API_VERSION, input.appRequestId)) {
        throw new Error("The Azure deployment identity could not be found.");
      }
      const credentials = await listFederatedIdentityCredentials(input);
      let matching = false;

      for (const credential of credentials) {
        if (credential.name !== input.name) {
          // The identity is portal-owned, so any credential the portal did
          // not name is stale or foreign. Remove it before writing ours.
          await deleteFederatedIdentityCredential({
            resourceGroup: input.resourceGroup,
            identityName: input.identityName,
            name: credential.name,
          });
          continue;
        }

        matching =
          credential.issuer === GITHUB_ACTIONS_ISSUER &&
          credential.subject === input.subject &&
          credential.audiences.length === 1 &&
          credential.audiences[0] === AZURE_TOKEN_EXCHANGE_AUDIENCE;
      }

      if (matching) {
        return;
      }

      await putFederatedIdentityCredential(input);
    },
    async putWebApp(input: {
      resourceGroup: string;
      name: string;
      location: string;
      appServicePlanId: string;
      runtimeStack: string;
      startupCommand: string;
      tags: Record<string, string>;
    }) {
      const existing = await ownedResource(webAppPath(input), "2023-12-01", input.tags.appRequestId);
      const writeHeaders = { ...await headers(), ...(!existing && { "If-None-Match": "*" }) };
      return readJson<AzureWebAppResponse>(
        await fetchImpl(
          resourceUrl(
            `/resourceGroups/${input.resourceGroup}/providers/Microsoft.Web/sites/${input.name}`,
            "2023-12-01",
          ),
          {
            method: "PUT",
            headers: writeHeaders,
            body: JSON.stringify({
              location: input.location,
              kind: "app,linux",
              identity: { type: "SystemAssigned" },
              tags: input.tags,
              properties: {
                serverFarmId: input.appServicePlanId,
                httpsOnly: true,
                siteConfig: {
                  linuxFxVersion: input.runtimeStack,
                  appCommandLine: input.startupCommand,
                },
              },
            }),
          },
        ),
      );
    },
    async putAppSettings(input: {
      resourceGroup: string;
      name: string;
      settings: Record<string, string>;
    }) {
      const response = await fetchImpl(
        resourceUrl(`${webAppPath(input)}/config/appsettings`, "2023-12-01"),
        {
          method: "PUT",
          headers: await headers(),
          signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({ properties: input.settings }),
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Azure ARM settings update failed: ${response.status}`);
      }
      await response.body?.cancel();
      const current = await getAppSettings(input);
      if (!current.exists || Object.keys(current.settings).length !== Object.keys(input.settings).length ||
          Object.entries(input.settings).some(([key, value]) => current.settings[key] !== value)) {
        throw new Error("Azure did not confirm the saved app settings. Retry the change.");
      }
    },
    getAppSettings,
    async deleteWebApp(input: {
      appRequestId: string;
      resourceGroup: string;
      name: string;
      authorizeMutation?: () => Promise<void>;
    }) {
      if (!await ownedResource(webAppPath(input), "2023-12-01", input.appRequestId)) return;
      const authorization = await headers();
      await input.authorizeMutation?.();
      await requireAzureStatus(
        await fetchImpl(
          resourceUrl(
            `/resourceGroups/${input.resourceGroup}/providers/Microsoft.Web/sites/${input.name}`,
            "2023-12-01",
          ),
          {
            method: "DELETE",
            headers: authorization,
          },
        ),
        [200, 202, 204, 404],
      );
    },
    async putPostgresDatabase(input: {
      resourceGroup: string;
      serverName: string;
      databaseName: string;
      tags: Record<string, string>;
      create: () => Promise<void>;
    }) {
      if (await ownedDatabase(input, input.tags.appRequestId)) return { created: false };
      // The ARM database PUT initially grants PUBLIC CONNECT. Validate the
      // parent in the authorized subscription and group, then create with
      // connections disabled through PostgreSQL instead. Never upsert.
      await assertPostgresServer(input);
      await input.create();
      return { created: true };
    },
    async deletePostgresDatabase(input: {
      appRequestId: string;
      resourceGroup: string;
      serverName: string;
      databaseName: string;
      authorizeMutation?: () => Promise<void>;
    }) {
      if (!await ownedDatabase(input, input.appRequestId)) return;
      const authorization = await headers();
      await input.authorizeMutation?.();
      await requireAzureStatus(
        await fetchImpl(
          resourceUrl(
            `/resourceGroups/${input.resourceGroup}/providers/Microsoft.DBforPostgreSQL/flexibleServers/${input.serverName}/databases/${input.databaseName}`,
            "2023-06-01-preview",
          ),
          {
            method: "DELETE",
            headers: authorization,
          },
        ),
        [200, 202, 204, 404],
      );
    },
    keyVaultId(resourceGroup: string, name: string) {
      return `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.KeyVault/vaults/${name}`;
    },
    async putKeyVault(input: {
      resourceGroup: string;
      name: string;
      location: string;
      tenantId: string;
      tags: Record<string, string>;
    }) {
      const existing = await ownedResource(vaultPath(input), "2023-07-01", input.tags.appRequestId);
      const writeHeaders = { ...await headers(), ...(!existing && { "If-None-Match": "*" }) };
      const vaultUrl = resourceUrl(
        `/resourceGroups/${input.resourceGroup}/providers/Microsoft.KeyVault/vaults/${input.name}`,
        "2023-07-01",
      );
      const basePutProperties = {
        tenantId: input.tenantId,
        sku: { family: "A", name: "standard" },
        enableRbacAuthorization: true,
      };

      let response = await fetchImpl(vaultUrl, {
        method: "PUT",
        headers: writeHeaders,
        body: JSON.stringify({
          location: input.location,
          tags: input.tags,
          properties: basePutProperties,
        }),
      });

      if (!existing && response.status === 409) {
        const conflict = await response.json().catch(() => null);
        if (!["VaultAlreadyExists", "VaultAlreadySoftDeleted", "ObjectIsDeletedButRecoverable"].includes(conflict?.error?.code)) {
          throw new Error("Azure ARM request failed: 409 Key Vault conflict.");
        }
        const deleted = await readJson<{ properties?: { vaultId?: string; tags?: Record<string, string> } }>(
          await fetchImpl(resourceUrl(`/providers/Microsoft.KeyVault/locations/${input.location}/deletedVaults/${input.name}`, "2023-07-01"),
            { method: "GET", headers: await headers(), cache: "no-store" }),
        );
        const expected = `/subscriptions/${subscriptionId}${vaultPath(input)}`;
        if (deleted?.properties?.vaultId?.toLowerCase() !== expected.toLowerCase()) {
          throw new Error("The deleted vault belongs to a different Azure resource.");
        }
        assertPortalOwnership(deleted.properties.tags, input.tags.appRequestId, input.name);
        response = await fetchImpl(vaultUrl, {
          method: "PUT",
          headers: await headers(),
          body: JSON.stringify({
            location: input.location,
            tags: input.tags,
            properties: { ...basePutProperties, createMode: "recover" },
          }),
        });
      }

      const data = await readJson<{ properties?: { vaultUri?: string } }>(
        response,
      );
      const vaultUri =
        data.properties?.vaultUri ?? `https://${input.name}.vault.azure.net`;

      return { vaultUri: vaultUri.replace(/\/+$/, "") };
    },
    async deleteKeyVault(input: ResourceTarget & { authorizeMutation?: () => Promise<void> }) {
      if (!await ownedResource(vaultPath(input), "2023-07-01", input.appRequestId)) return;
      const authorization = await headers();
      await input.authorizeMutation?.();
      await requireAzureStatus(
        await fetchImpl(
          resourceUrl(
            `/resourceGroups/${input.resourceGroup}/providers/Microsoft.KeyVault/vaults/${input.name}`,
            "2023-07-01",
          ),
          {
            method: "DELETE",
            headers: authorization,
          },
        ),
        [200, 202, 204, 404],
      );
    },
    async putRoleAssignment(input: {
      scope: string;
      roleDefinitionId: string;
      principalId: string;
    }) {
      const assignmentName = deterministicGuid(
        `${input.scope}|${input.roleDefinitionId}|${input.principalId}`,
      );
      const url = `https://management.azure.com${input.scope}/providers/Microsoft.Authorization/roleAssignments/${assignmentName}?api-version=2022-04-01`;
      const body = JSON.stringify({
        properties: {
          roleDefinitionId: `/subscriptions/${subscriptionId}/providers/Microsoft.Authorization/roleDefinitions/${input.roleDefinitionId}`,
          principalId: input.principalId,
          principalType: "ServicePrincipal",
        },
      });

      for (
        let attempt = 0;
        attempt <= ROLE_ASSIGNMENT_PRINCIPAL_RETRY_DELAYS_MS.length;
        attempt += 1
      ) {
        const response = await fetchImpl(url, {
          method: "PUT",
          headers: await headers(),
          body,
        });

        if (response.status === 409) {
          await response.text();

          return;
        }

        if (response.ok) {
          await response.text();

          return;
        }

        const text = await response.text();

        // A brand-new managed identity principal can take a moment to
        // replicate to the directory; retry rather than fail provisioning.
        if (
          isPrincipalNotFound(response.status, text) &&
          attempt < ROLE_ASSIGNMENT_PRINCIPAL_RETRY_DELAYS_MS.length
        ) {
          await sleepImpl(ROLE_ASSIGNMENT_PRINCIPAL_RETRY_DELAYS_MS[attempt]);
          continue;
        }

        throw new Error(`Azure ARM request failed: ${response.status} ${text}`);
      }
    },
    async ensureSystemAssignedIdentity(input: {
      resourceGroup: string;
      name: string;
    }) {
      const data = await readJson<AzureWebAppResponse>(
        await fetchImpl(
          resourceUrl(
            `/resourceGroups/${input.resourceGroup}/providers/Microsoft.Web/sites/${input.name}`,
            "2023-12-01",
          ),
          {
            method: "PATCH",
            headers: await headers(),
            body: JSON.stringify({ identity: { type: "SystemAssigned" } }),
          },
        ),
      );

      if (!data.identity?.principalId) {
        throw new Error(
          `Azure web app ${input.name} did not return a managed identity principal.`,
        );
      }

      return { principalId: data.identity.principalId };
    },
  };
}
