type PublishTargetNameInput = {
  requestId: string;
  azureNameSuffix?: string | null;
  appName: string;
};

type PublishTargetNames = {
  shortRequestId: string;
  baseName: string;
  webAppName: string;
  databaseName: string;
  federatedCredentialName: string;
  managedIdentityName: string;
  keyVaultName: string;
  azureDefaultHostName: string;
  primaryPublishUrl: string;
};

export type StablePublishIdentity = {
  id: string;
  infrastructureName: string;
  azureNameSuffix?: string | null;
  azureWebAppName?: string | null;
  azureDatabaseName?: string | null;
  azureManagedIdentityName?: string | null;
  azureKeyVaultName?: string | null;
  azureDefaultHostName?: string | null;
  primaryPublishUrl?: string | null;
  publishUrl?: string | null;
};

export type PersistedAzureScope = {
  azureResourceGroup?: string | null;
  azureAppServicePlan?: string | null;
  azurePostgresServer?: string | null;
};

// Display labels must never participate in infrastructure fallback naming.
export function resolvePublishTargetNames(app: StablePublishIdentity): PublishTargetNames {
  const names = buildPublishTargetNames({ requestId: app.id, appName: app.infrastructureName, azureNameSuffix: app.azureNameSuffix });
  const webAppName = app.azureWebAppName ?? names.webAppName;
  const azureDefaultHostName = app.azureDefaultHostName ?? `${webAppName}.azurewebsites.net`;
  return {
    ...names,
    webAppName,
    databaseName: app.azureDatabaseName ?? names.databaseName,
    managedIdentityName: app.azureManagedIdentityName ?? names.managedIdentityName,
    keyVaultName: app.azureKeyVaultName ?? names.keyVaultName,
    azureDefaultHostName,
    primaryPublishUrl: app.primaryPublishUrl ?? app.publishUrl ?? `https://${azureDefaultHostName}`,
  };
}

export function withPersistedAzureScope<T extends { resourceGroup: string }>(config: T, app: PersistedAzureScope): T {
  return {
    ...config,
    ...(app.azureResourceGroup ? { resourceGroup: app.azureResourceGroup } : {}),
    ...(app.azureAppServicePlan ? { appServicePlan: app.azureAppServicePlan } : {}),
    ...(app.azurePostgresServer ? { postgresServer: app.azurePostgresServer } : {}),
  };
}

type PublishResourceTagInput = {
  requestId: string;
  appName: string;
  templateSlug: string;
  repositoryOwner: string;
  repositoryName: string;
  ownerUserId: string;
  ownerUsername: string;
  supportReference: string;
};

type PublishResourceTags = {
  managedBy: "cu-app-portal";
  appRequestId: string;
  appName: string;
  templateSlug: string;
  repository: string;
  environment: "published";
  ownerUserId: string;
  ownerUsername: string;
  supportReference: string;
  createdBy: "portal-publish-worker";
};

const AZURE_TAG_VALUE_MAX_LENGTH = 256;

function toSlug(value: string) {
  return (
    value
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "app"
  );
}

function buildNameWithSuffix({
  prefix,
  slug,
  suffix,
  maxLength,
}: {
  prefix: string;
  slug: string;
  suffix: string;
  maxLength: number;
}) {
  const fixedLength = prefix.length + 1 + suffix.length;
  const maxSlugLength = Math.max(1, maxLength - fixedLength);
  const truncatedSlug =
    slug.slice(0, maxSlugLength).replace(/-+$/g, "") || "app";

  return `${prefix}${truncatedSlug}-${suffix}`;
}

function validateAzureTagValues(tags: PublishResourceTags) {
  for (const [key, value] of Object.entries(tags)) {
    if (value.length > AZURE_TAG_VALUE_MAX_LENGTH) {
      throw new Error(
        `Azure tag ${key} must be ${AZURE_TAG_VALUE_MAX_LENGTH} characters or fewer.`,
      );
    }
  }

  return tags;
}

export function buildPublishTargetNames({
  requestId,
  appName,
  azureNameSuffix,
}: PublishTargetNameInput): PublishTargetNames {
  const slug = toSlug(appName);
  if (azureNameSuffix != null && !/^[a-f0-9]{14}$/.test(azureNameSuffix)) {
    throw new Error("Invalid reserved Azure name suffix.");
  }
  // Only pre-migration records retain the original name derivation.
  const shortRequestId = azureNameSuffix ?? toSlug(requestId).replaceAll("-", "").slice(0, 8);
  const baseName = `${slug}-${shortRequestId}`;
  const webAppName = buildNameWithSuffix({
    prefix: "app-",
    slug,
    suffix: shortRequestId,
    maxLength: 60,
  });
  const databaseName = `db_${webAppName
    .replace(/^app-/, "")
    .replaceAll("-", "_")}`;
  const federatedCredentialName = buildNameWithSuffix({
    prefix: "github-",
    slug,
    suffix: shortRequestId,
    maxLength: 120,
  });
  const managedIdentityName = buildNameWithSuffix({
    prefix: "id-",
    slug,
    suffix: shortRequestId,
    maxLength: 128,
  });
  const keyVaultName = buildNameWithSuffix({
    prefix: "kv-",
    slug,
    suffix: shortRequestId,
    maxLength: 24,
  });
  const azureDefaultHostName = `${webAppName}.azurewebsites.net`;

  return {
    shortRequestId,
    baseName,
    webAppName,
    databaseName,
    federatedCredentialName,
    managedIdentityName,
    keyVaultName,
    azureDefaultHostName,
    primaryPublishUrl: `https://${azureDefaultHostName}`,
  };
}

export function buildPublishResourceTags({
  requestId,
  appName,
  templateSlug,
  repositoryOwner,
  repositoryName,
  ownerUserId,
  ownerUsername,
  supportReference,
}: PublishResourceTagInput): PublishResourceTags {
  return validateAzureTagValues({
    managedBy: "cu-app-portal",
    appRequestId: requestId,
    appName,
    templateSlug,
    repository: `${repositoryOwner}/${repositoryName}`,
    environment: "published",
    ownerUserId,
    ownerUsername,
    supportReference,
    createdBy: "portal-publish-worker",
  });
}

export function assertPortalOwnership(
  tags: Record<string, string | undefined> | null | undefined,
  requestId: string,
  resourceName: string,
) {
  if (tags?.managedBy === "cu-app-portal" && tags.appRequestId === requestId) {
    return;
  }

  throw new Error(
    `Azure resource ${resourceName} exists but is not tagged for this app request.`,
  );
}

export function toKeyVaultSecretName(key: string) {
  return key.replaceAll("_", "-");
}
