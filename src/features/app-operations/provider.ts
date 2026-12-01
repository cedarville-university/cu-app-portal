import { DefaultAzureCredential } from "@azure/identity";
import { createAzureArmClient } from "@/features/publishing/azure/arm-client";
import { assertPortalOwnership } from "@/features/publishing/azure/naming";
import { PortalApiError } from "@/features/portal-api/errors";

export function appOperationsArmClient() {
  const subscriptionId = process.env.AZURE_PUBLISH_SUBSCRIPTION_ID;
  if (!subscriptionId || !/^[a-f0-9-]{36}$/i.test(subscriptionId)) throw new PortalApiError("ACTION_REQUIRED", "App operations require configured Azure access.");
  const credential = new DefaultAzureCredential();
  return createAzureArmClient({ subscriptionId, tokenProvider: async () => {
    const token = await credential.getToken("https://management.azure.com/.default", { abortSignal: AbortSignal.timeout(5_000) });
    if (!token?.token) throw new Error("App operation authorization is unavailable.");
    return token.token;
  } });
}

export function requireAppOperationTarget(app: { azureResourceGroup: string | null; azureWebAppName: string | null }) {
  if (!app.azureResourceGroup || !/^[A-Za-z0-9][A-Za-z0-9_.()-]{0,89}$/.test(app.azureResourceGroup)
    || !app.azureWebAppName || !/^[A-Za-z0-9-]{1,60}$/.test(app.azureWebAppName))
    throw new PortalApiError("ACTION_REQUIRED", "This app has no valid managed Web App target.");
  return { resourceGroup: app.azureResourceGroup, name: app.azureWebAppName };
}

export async function appOperationMetadata(app: { id: string; azureResourceGroup: string | null; azureWebAppName: string | null }) {
  const target = requireAppOperationTarget(app);
  const metadata = await appOperationsArmClient().getWebAppMetadata(target);
  if (metadata.exists) {
    try { assertPortalOwnership(metadata.tags, app.id, target.name); }
    catch { throw new PortalApiError("ACTION_REQUIRED", "The recorded Azure target could not be verified as owned by this app."); }
  }
  return metadata;
}
