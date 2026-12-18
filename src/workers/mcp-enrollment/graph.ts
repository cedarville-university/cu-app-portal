import { setTimeout as sleep } from "node:timers/promises";
import { waitForGraphReadback } from "../../features/mcp-servers/graph-readback";
import {
  CEDARVILLE_TENANT,
  CHATGPT_CLIENT_ID,
  validCallback,
} from "../../features/mcp-servers/enrollment-policy";

const clientObject = "cf99cad3-b75a-48d2-8aa0-4888dca5502f";
// Enterprise application for CU Launch MCP Plugins, distinct from its registration.
const clientPrincipalId = "62a223e2-0a3a-4840-b31c-a01e22a0cf30";
const defaultRole = "00000000-0000-0000-0000-000000000000";
const publishers = new Set(["7bc4c952-3eb8-40b2-bbb6-651f0edb32b4", "2a4cafec-578d-40b3-9968-31372d9403bb"]);
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export type Job = {
  appRequestId: string;
  tenantId: string;
  endpointUrl: string;
  applicationObjectId: string;
  applicationClientId: string;
  servicePrincipalId: string;
  scopeId: string;
  entraOid: string;
  enrollmentOperation: "ASSIGN" | "REGISTER" | "REMOVE";
  enrollmentRequest: string;
  chatGptCallback: string | null;
  callbackManaged: boolean;
};
type Page<T> = { value: T[]; "@odata.nextLink"?: string };
type Principal = {
  appId: string;
  appRoleAssignmentRequired: boolean;
  accountEnabled: boolean;
  servicePrincipalType: string;
};
type Assignment = { principalId: string; principalType: string; appRoleId: string };
type Resource = {
  appId: string;
  notes: string;
  identifierUris: string[];
  signInAudience: string;
  api: {
    oauth2PermissionScopes: { id: string; value: string; type: string; isEnabled: boolean }[];
    preAuthorizedApplications: { appId: string; delegatedPermissionIds: string[] }[];
  };
};
type Client = { appId: string; signInAudience: string; publicClient: { redirectUris: string[] } };
function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}
export async function enroll(
  job: Job,
  deps: {
    token: () => Promise<string>;
    current: () => Promise<void>;
    reserve: () => Promise<void>;
    fetchImpl?: typeof fetch;
  },
) {
  // Leave time to record the receipt inside the 40-second database transaction.
  const deadline = Date.now() + 34_000;
  const {
    applicationObjectId,
    applicationClientId,
    servicePrincipalId,
    scopeId,
    entraOid,
    chatGptCallback: callback,
    enrollmentOperation: op,
  } = job;
  check(
    job.tenantId === CEDARVILLE_TENANT &&
      [applicationObjectId, applicationClientId, servicePrincipalId, scopeId, entraOid].every((id) =>
        uuid.test(id),
      ) &&
      applicationClientId !== CHATGPT_CLIENT_ID &&
      /^https:\/\/[a-z0-9-]+\.azurewebsites\.net\/api\/mcp$/.test(job.endpointUrl),
    "Binding",
  );
  check(op === "ASSIGN" || ((op === "REGISTER" || op === "REMOVE") && validCallback(callback)), "Operation");
  async function request<T>(path: string, method = "GET", body?: unknown, retries = 2): Promise<T> {
    const token = await deps.token();
    if (method !== "GET") await deps.current();
    const remaining = deadline - Date.now();
    check(remaining > 0, "Enrollment deadline");
    const response = await (deps.fetchImpl ?? fetch)("https://graph.microsoft.com/v1.0/" + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        ...(path.includes("$count=true") ? { ConsistencyLevel: "eventual" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(6000, remaining)),
    });
    if (method === "GET" && response.status === 404 && retries > 0) {
      await sleep(1000);
      await deps.current();
      return request<T>(path, method, body, retries - 1);
    }
    if (!response.ok) {
      const id = response.headers.get("request-id");
      console.warn("MCP enrollment Graph failure", {
        method,
        resource: path.split("/")[0],
        status: response.status,
        requestId: id && uuid.test(id) ? id : null,
      });
      throw new Error("Graph");
    }
    return response.status === 204 ? (undefined as T) : response.json();
  }
  async function list<T>(path: string) {
    const page = await request<Page<T>>(path);
    check(!page["@odata.nextLink"] && Array.isArray(page.value), "Incomplete list");
    return page.value;
  }
  const app = "applications/" + applicationObjectId;
  const principal = "servicePrincipals/" + servicePrincipalId;
  const [resource, sp, owners] = await Promise.all([
    request<Resource>(app),
    request<Principal>(principal),
    list<{ id: string }>(app + "/owners?$select=id"),
  ]);
  check(
    owners.some((o) => publishers.has(o.id)) &&
      resource.notes === "cu-launch-mcp:" + job.appRequestId &&
      resource.appId === applicationClientId &&
      resource.signInAudience === "AzureADMyOrg" &&
      resource.identifierUris.length === 1 &&
      resource.identifierUris[0] === job.endpointUrl &&
      resource.api.oauth2PermissionScopes.some(
        (s) => s.id === scopeId && s.type === "Admin" && s.value === "mcp.access" && s.isEnabled,
      ) &&
      resource.api.preAuthorizedApplications.some(
        (c) => c.appId === CHATGPT_CLIENT_ID && c.delegatedPermissionIds.includes(scopeId),
      ) &&
      sp.appId === applicationClientId &&
      sp.servicePrincipalType === "Application" &&
      sp.appRoleAssignmentRequired,
    "Resource",
  );
  if (op !== "REMOVE") {
    const user = await request<{ accountEnabled: boolean; userType: string; userPrincipalName: string }>(
      "users/" + entraOid + "?$select=accountEnabled,userType,userPrincipalName",
    );
    check(
      sp.accountEnabled &&
        user.accountEnabled &&
        user.userType === "Member" &&
        /@cedarville\.edu$/i.test(user.userPrincipalName),
      "Member",
    );
    const path = principal + "/appRoleAssignedTo";
    const assignments = () => list<Assignment>(path);
    let grants = await assignments();
    if (!grants.length && op === "ASSIGN") {
      await request(path, "POST", {
        principalId: entraOid,
        resourceId: servicePrincipalId,
        appRoleId: defaultRole,
      });
      await waitForGraphReadback(async () => {
        grants = await assignments();
        // An unexpected assignment must fail the owner check immediately.
        return grants.length > 0;
      }, deps.current, deadline);
    }
    check(
      grants.length === 1 &&
        grants[0].principalType === "User" &&
        grants[0].principalId === entraOid &&
        grants[0].appRoleId === defaultRole,
      "Owner assignment",
    );
  }
  // The private resource and the interactive OAuth client each enforce assignment.
  // Only the shared client can accept membership through a group.
  async function ensureClientAccess() {
    const clientPath = "servicePrincipals/" + clientPrincipalId;
    const client = await request<Principal & { appOwnerOrganizationId: string; appRoles: unknown[] }>(
      clientPath + "?$select=appId,appOwnerOrganizationId,servicePrincipalType,appRoleAssignmentRequired,accountEnabled,appRoles",
    );
    check(
      client.appId === CHATGPT_CLIENT_ID &&
        client.appOwnerOrganizationId === CEDARVILLE_TENANT &&
        client.servicePrincipalType === "Application" &&
        client.accountEnabled && client.appRoleAssignmentRequired &&
        Array.isArray(client.appRoles) && client.appRoles.length === 0,
      "Shared client",
    );
    const hasAccess = async () => {
      const page = await request<Page<Assignment & { resourceId: string }> & { "@odata.count": number }>(
        "users/" + entraOid + "/appRoleAssignments?$filter=resourceId%20eq%20" + clientPrincipalId +
          "&$count=true&$select=principalId,resourceId,appRoleId,principalType",
      );
      check(
        Array.isArray(page.value) && !page["@odata.nextLink"] && page["@odata.count"] === page.value.length,
        "Incomplete client assignments",
      );
      check(
        page.value.every((grant) =>
          grant.resourceId === clientPrincipalId && grant.appRoleId === defaultRole &&
          ((grant.principalType === "User" && grant.principalId === entraOid) ||
            (grant.principalType === "Group" && uuid.test(grant.principalId))),
        ),
        "Unexpected client assignment",
      );
      return page.value.length > 0;
    };
    if (await hasAccess()) return;
    await request(clientPath + "/appRoleAssignedTo", "POST", {
      principalId: entraOid,
      resourceId: clientPrincipalId,
      appRoleId: defaultRole,
    });
    check(await waitForGraphReadback(hasAccess, deps.current, deadline), "Client assignment readback");
  }
  if (op === "ASSIGN") return ensureClientAccess();
  check(validCallback(callback), "Callback");
  const path = "applications/" + clientObject;
  async function redirects() {
    const client = await request<Client>(path + "?$select=appId,signInAudience,publicClient");
    check(
      client.appId === CHATGPT_CLIENT_ID &&
        client.signInAudience === "AzureADMyOrg" &&
        Array.isArray(client.publicClient.redirectUris),
      "Approved client",
    );
    return client.publicClient.redirectUris;
  }
  let existing = await redirects();
  if (op === "REGISTER") {
    check(job.callbackManaged || !existing.includes(callback), "Unmanaged callback");
    await ensureClientAccess();
    // Graph replaces the full redirect list. Refresh after waiting for assignment replication.
    existing = await redirects();
  }
  if (!job.callbackManaged) {
    // Never adopt or remove a pre-existing redirect owned outside CU Launch.
    check(op === "REGISTER" && !existing.includes(callback), "Unmanaged callback");
    await deps.reserve();
  }
  const desired =
    op === "REGISTER" ? [...new Set([...existing, callback])] : existing.filter((uri) => uri !== callback);
  if (desired.length !== existing.length)
    await request(path, "PATCH", { publicClient: { redirectUris: desired } });
  const verified = await waitForGraphReadback(async () => {
    const actual = await redirects();
    return actual.length === desired.length && desired.every((uri) => actual.includes(uri));
  }, deps.current, deadline);
  check(verified, "Callback readback");
}
