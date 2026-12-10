import { getPortalApiOrigin } from "@/features/portal-api/config";
export type AppDirectoryConfig = { tenantId: string; subscriptionId: string; resourceGroup: string; audience: string; issuer: string; portalOrigin: string };
export const directoryUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Environment = Record<string, string | undefined>;
function setting(env: Environment, name: string) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required for managed app directory lookup.`);
  return value;
}
function guid(env: Environment, name: string) {
  const value = setting(env, name).toLowerCase();
  if (!directoryUuid.test(value)) throw new Error(`${name} must be an Entra UUID.`);
  return value;
}
export function loadAppDirectoryConfig(env: Environment = process.env): AppDirectoryConfig | null {
  if (env.PORTAL_DIRECTORY_LOOKUP_ENABLED !== "true") return null;
  const tenantId = guid(env, "AZURE_PUBLISH_TENANT_ID");
  if(guid(env,"ENTRA_DIRECTORY_TENANT_ID")!==tenantId)throw new Error("The Graph directory tenant must match the managed app directory lookup tenant.");
  const subscriptionId = guid(env, "AZURE_PUBLISH_SUBSCRIPTION_ID");
  const resourceGroup = setting(env, "AZURE_PUBLISH_RESOURCE_GROUP");
  if (!/^[\w().-]{1,90}$/.test(resourceGroup) || resourceGroup.endsWith(".")) throw new Error("Invalid directory lookup resource group.");
  const audience = guid(env, "PORTAL_DIRECTORY_LOOKUP_AUDIENCE");
  const forbiddenAudiences = ["00000003-0000-0000-c000-000000000000", "00000002-0000-0000-c000-000000000000", ...[
    "AZURE_PUBLISH_ENTRA_CLIENT_ID", "AUTH_MICROSOFT_ENTRA_ID_ID", "PORTAL_MCP_ENTRA_AUDIENCE",
  ].map(name => env[name]?.trim().toLowerCase().replace(/^api:\/\//, ""))];
  if (forbiddenAudiences.includes(audience)) throw new Error("Directory lookup requires a dedicated API audience.");
  return { tenantId, subscriptionId, resourceGroup, audience, issuer: `https://login.microsoftonline.com/${tenantId}/v2.0`, portalOrigin: getPortalApiOrigin(env) };
}
export function buildAppDirectorySettings(appId: string, entraLogin: boolean, env: Environment = process.env): Record<string,string> {
  if (!entraLogin) return {};
  const config = loadAppDirectoryConfig(env);
  if (!config) return {};
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(appId)) throw new Error("Invalid managed app ID.");
  return { CU_LAUNCH_DIRECTORY_URL: `${config.portalOrigin}/api/managed-apps/${appId}/directory`, CU_LAUNCH_DIRECTORY_AUDIENCE: config.audience };
}
