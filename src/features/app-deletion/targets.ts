import { createHash } from "node:crypto";

type AzureTargets = {
  azureWebAppName?: string | null;
  azureDatabaseName?: string | null;
  azureKeyVaultName?: string | null;
  azureManagedIdentityName?: string | null;
  mcpConfiguration?: { applicationObjectId: string | null } | null;
};

export function azureResources(app: AzureTargets) {
  return [
    app.azureWebAppName && `Web App ${app.azureWebAppName}`,
    app.azureDatabaseName && `PostgreSQL database ${app.azureDatabaseName} and all its data`,
    app.azureKeyVaultName && `Key Vault ${app.azureKeyVaultName} and its secrets`,
    app.azureManagedIdentityName && `managed identity ${app.azureManagedIdentityName}`,
    app.mcpConfiguration?.applicationObjectId && "owned MCP identity",
  ].filter((label): label is string => Boolean(label));
}

// Bind destructive choices to the resources shown when the form was rendered.
// The maintenance lease checks for further target changes after submission.
export function deletionSnapshot(app: AzureTargets & {
  appName: string;
  repositoryOwner: string | null;
  repositoryName: string | null;
  azureResourceGroup: string | null;
  azurePostgresServer: string | null;
}) {
  return createHash("sha256").update(JSON.stringify([app.appName, app.repositoryOwner, app.repositoryName, app.azureResourceGroup,
    app.azurePostgresServer, app.mcpConfiguration?.applicationObjectId, ...azureResources(app)])).digest("hex");
}
