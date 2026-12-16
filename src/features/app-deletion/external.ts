import { assertPortalOwnership } from "@/features/publishing/azure/naming";
import { createMicrosoftGraphClient } from "@/features/publishing/azure/graph-client";
import { DefaultAzureCredential } from "@azure/identity";
import { createAzureArmClient } from "@/features/publishing/azure/arm-client";
import {
  loadAzurePublishConfig,
  type AzurePublishConfig,
} from "@/features/publishing/azure/config";
import {
  loadGitHubAppConfig,
  type GitHubAppConfig,
} from "@/features/repositories/config";
import { createGitHubAppClient } from "@/features/repositories/github-app";

type DeleteManagedGitHubRepositoryInput = {
  owner: string;
  name: string;
  config?: GitHubAppConfig;
  authorizeMutation?: () => Promise<void>;
};

export type DeleteAzureDeploymentInput = {
  appRequestId: string;
  azureDefaultHostName?: string | null;
  entraLogin?: boolean;
  resourceGroup: string | null;
  webAppName: string | null;
  postgresServer: string | null;
  databaseName: string | null;
  primaryPublishUrl?: string | null;
  repositoryOwner?: string | null;
  repositoryName?: string | null;
  repositoryDefaultBranch?: string | null;
  keyVaultName?: string | null;
  managedIdentityName?: string | null;
  authorizeMutation?: () => Promise<void>;
};

type AzureDeletionDeps = {
  config: AzurePublishConfig;
  arm: Pick<ReturnType<typeof createAzureArmClient>, "getWebAppMetadata" | "deleteWebApp" |
    "deletePostgresDatabase" | "deleteKeyVault" | "deleteUserAssignedIdentity">;
  graph: Pick<ReturnType<typeof createMicrosoftGraphClient>, "removeRedirectUri">;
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

function createDefaultAzureDeletionDeps(): AzureDeletionDeps {
  const config = loadAzurePublishConfig();

  return {
    config,
    graph: createMicrosoftGraphClient({
      tokenProvider: createAzureTokenProvider("https://graph.microsoft.com/.default"),
    }),
    arm: createAzureArmClient({
      subscriptionId: config.azureSubscriptionId,
      tokenProvider: createAzureTokenProvider(
        "https://management.azure.com/.default",
      ),
    }),
  };
}

function resolveInstallationId(config: GitHubAppConfig, owner: string) {
  const installationId = config.installationIdsByOrg[owner];

  if (!installationId) {
    throw new Error(`No GitHub App installation is configured for org "${owner}".`);
  }

  return installationId;
}

export async function deleteManagedGitHubRepository({
  owner,
  name,
  config = loadGitHubAppConfig(),
  authorizeMutation,
}: DeleteManagedGitHubRepositoryInput) {
  if (!config.allowedOrgs.includes(owner)) {
    throw new Error(`GitHub org "${owner}" is not allowed for portal deletion.`);
  }

  const client = createGitHubAppClient({
    appId: config.appId,
    privateKey: config.privateKey,
    installationId: resolveInstallationId(config, owner),
  });

  await client.deleteRepository({ owner, name, authorizeMutation });
}

export async function deleteAzureDeployment(
  input: DeleteAzureDeploymentInput,
  deps: AzureDeletionDeps = createDefaultAzureDeletionDeps(),
) {
  const resourceGroup = input.resourceGroup ?? deps.config.resourceGroup;
  const postgresServer = input.postgresServer ?? deps.config.postgresServer;

  const { appRequestId } = input;
  if (input.webAppName) {
    // Retire only the two browser callback paths on the live, verified
    // Azure hostname. Custom domains and missing sites require review.
    if (input.entraLogin) {
      const metadata = await deps.arm.getWebAppMetadata({ resourceGroup, name: input.webAppName });
      if (metadata.exists) {
        assertPortalOwnership(metadata.tags, appRequestId, input.webAppName);
        const host = metadata.defaultHostName;
        if (!host || !host.endsWith(".azurewebsites.net") || (input.azureDefaultHostName && input.azureDefaultHostName !== host)) {
          throw new Error("Confirm the managed Azure hostname before removing the sign-in redirect.");
        }
        for (const path of ["/api/auth/callback/microsoft-entra-id", "/auth/callback"]) {
          await deps.graph.removeRedirectUri({
            applicationObjectId: deps.config.entraAppObjectId,
            redirectUri: `https://${host}${path}`,
            authorizeMutation: input.authorizeMutation,
          });
        }
      }
    }
    await deps.arm.deleteWebApp({
      appRequestId,
      resourceGroup,
      name: input.webAppName,
      ...(input.authorizeMutation ? { authorizeMutation: input.authorizeMutation } : {}),
    });
  }

  if (input.databaseName) {
    await deps.arm.deletePostgresDatabase({
      appRequestId,
      resourceGroup,
      serverName: postgresServer,
      databaseName: input.databaseName,
      ...(input.authorizeMutation ? { authorizeMutation: input.authorizeMutation } : {}),
    });
  }

  if (input.keyVaultName) {
    await deps.arm.deleteKeyVault({
      appRequestId,
      resourceGroup,
      name: input.keyVaultName,
      ...(input.authorizeMutation ? { authorizeMutation: input.authorizeMutation } : {}),
    });
  }

  if (input.managedIdentityName) {
    await deps.arm.deleteUserAssignedIdentity({
      appRequestId,
      resourceGroup,
      name: input.managedIdentityName,
      ...(input.authorizeMutation ? { authorizeMutation: input.authorizeMutation } : {}),
    });
  }
}
