// The public client used by CU Launch MCP Plugins, never the portal login app.
export const CHATGPT_CLIENT_ID = "5a02b6a3-85a5-4224-ab4b-89e103db41f2";
export const CEDARVILLE_TENANT = "81c32413-015d-4ba8-a93b-e1c28e355738";
export function selfServiceEnabled() {
  return process.env.AZURE_PUBLISH_MCP_SELF_SERVICE === "true";
}

export function validCallback(value: unknown): value is string {
  // Check the original string. URL parsing would normalize ports and dot segments.
  return (
    typeof value === "string" &&
    /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{8,128}$/.test(value)
  );
}

export function approvedClient() {
  if (
    process.env.AZURE_PUBLISH_MCP_CLIENT_IDS?.trim() !== CHATGPT_CLIENT_ID ||
    process.env.AZURE_PUBLISH_TENANT_ID !== CEDARVILLE_TENANT ||
    process.env.AZURE_PUBLISH_MCP_AUTOMATION_ENABLED !== "true"
  ) {
    throw new Error("Check CU Launch MCP enrollment configuration.");
  }
  return CHATGPT_CLIENT_ID;
}
