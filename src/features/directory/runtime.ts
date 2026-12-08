import { ClientSecretCredential } from "@azure/identity";
import { loadDirectoryConfig } from "./config";
import { createEntraDirectoryClient } from "./entra-directory";
import { createEntraGroupClient, createMembershipCache } from "./groups";
let runtime: ReturnType<typeof createRuntime> | undefined;
function createRuntime() {
  const config = loadDirectoryConfig();
  const credential = new ClientSecretCredential(
    config.tenantId,
    config.clientId,
    config.clientSecret,
  );
  const tokenProvider = async (signal?: AbortSignal) => {
    const token = await credential.getToken(
      "https://graph.microsoft.com/.default",
      { abortSignal: signal },
    );
    if (!token?.token) throw new Error("Directory lookup is unavailable.");
    return token.token;
  };
  const groups = createEntraGroupClient({ tokenProvider });
  return {
    ...groups,
    getUserGroupIds: createMembershipCache(groups.getUserGroupIds),
    findEligibleUserByEmail: createEntraDirectoryClient({
      tokenProvider,
      allowedEmailDomain: config.allowedEmailDomain,
    }).findEligibleUserByEmail,
  };
}
export function getPortalDirectory() {
  return (runtime ??= createRuntime());
}
