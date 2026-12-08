import { ClientSecretCredential } from "@azure/identity";
import { loadDirectoryConfig } from "./config";
import { createAccessUserLookup } from "./access-users";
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
  const memberships = createMembershipCache(groups.getUserGroupIds);
  return {
    ...groups,
    getUserGroupIds: memberships,
    getUserMembershipEvidence: async (id: string) => {
      const evidence = await memberships.getEvidence(id);
      return {
        entraOid: id.toLowerCase(),
        groupIds: evidence.ids,
        expiresAt: evidence.expires,
      };
    },
    findEligibleUserByEmail: createAccessUserLookup({ tokenProvider }),
  };
}
export function getPortalDirectory() {
  return (runtime ??= createRuntime());
}
