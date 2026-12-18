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

type Recipient = {
  principalId: string;
  kind: "User" | "Group";
  state: "GRANTING" | "ACTIVE" | "REVOKING";
  resourceGrant: string | null;
};
export type Job = {
  shares?: Recipient[];
  targetId?: string | null;
  clientGrant?: string | null;
  clientInUse?: boolean;
  appRequestId: string;
  tenantId: string;
  endpointUrl: string;
  applicationObjectId: string;
  applicationClientId: string;
  servicePrincipalId: string;
  scopeId: string;
  entraOid: string;
  enrollmentOperation: "ASSIGN" | "REGISTER" | "REMOVE" | "SHARE" | "REVOKE";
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
type Assignment = { id?: string; resourceId?: string; principalId: string; principalType: string; appRoleId: string };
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
    remember?: (side: "client" | "resource", id: string) => Promise<void>;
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
  const shares = job.shares ?? [];
  const sharing = op === "SHARE" || op === "REVOKE";
  const target = shares.find(s => s.principalId === job.targetId);
  check(shares.every(s => uuid.test(s.principalId) && s.principalId !== entraOid &&
    (s.kind === "Group" || s.kind === "User")), "Invalid audience");
  if (sharing) check(target && target.state === (op === "SHARE" ? "GRANTING" : "REVOKING") &&
    deps.remember, "Missing access request");
  check(sharing || op === "ASSIGN" || ((op === "REGISTER" || op === "REMOVE") && validCallback(callback)), "Operation");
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
    const items: T[] = [];
    let next = path;
    const seen = new Set<string>();
    while (next) {
      check(!seen.has(next), "Repeated Graph page");
      seen.add(next);
      const page: Page<T> = await request<Page<T>>(next);
      check(Array.isArray(page.value), "Incomplete list");
      items.push(...page.value);
      const link = page["@odata.nextLink"];
      if (!link) break;
      const url = new URL(link);
      check(url.origin === "https://graph.microsoft.com" && url.pathname === "/v1.0/" + path.split("?")[0] &&
        !url.username && !url.password && !url.hash && url.search, "Unexpected Graph page");
      next = path.split("?")[0] + url.search;
    }
    return items;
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
  const resourcePath = principal + "/appRoleAssignedTo";
  const assignments = () => list<Assignment>(resourcePath);
  async function member(id: string) {
    const user = await request<{ accountEnabled: boolean; userType: string; userPrincipalName: string }>(
      "users/" + id + "?$select=accountEnabled,userType,userPrincipalName",
    );
    check(
      sp.accountEnabled &&
        user.accountEnabled &&
        user.userType === "Member" &&
        /@cedarville\.edu$/i.test(user.userPrincipalName),
      "Member",
    );
  }
  if (op !== "REMOVE" && op !== "REVOKE") {
    await member(entraOid);
    if (target?.kind === "User") await member(target.principalId);
    const path = resourcePath;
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
      grants.filter(g => g.principalType === "User" && g.principalId === entraOid).length === 1 &&
        grants.every(g => g.appRoleId === defaultRole && (g.principalId === entraOid && g.principalType === "User" ||
          shares.some(s => s.resourceGrant && s.resourceGrant === g.id &&
            s.principalId === g.principalId && s.kind === g.principalType))),
      "Owner assignment",
    );
  }
  // The private resource and the interactive OAuth client each enforce assignment.
  // Never adopt a manual resource grant or delete an assignment by principal alone.
  const safeGrant = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
  const clientPath = "servicePrincipals/" + clientPrincipalId;
  async function grant(side: "resource" | "client") {
    check(target && deps.remember, "Recipient");
    const resourceId = side === "client" ? clientPrincipalId : servicePrincipalId;
    const created = await request<Assignment>("servicePrincipals/" + resourceId + "/appRoleAssignedTo", "POST",
      { resourceId, principalId: target.principalId, appRoleId: defaultRole });
    check(safeGrant(created.id) && created.resourceId === resourceId && created.principalId === target.principalId &&
      created.principalType === target.kind && created.appRoleId === defaultRole, "Assignment receipt");
    await deps.remember(side, created.id);
    return created.id;
  }
  async function revoke(path: string, id: string, resourceId: string) {
    check(safeGrant(id) && target, "Grant binding");
    const present = async () => {
      const found = (await list<Assignment>(path)).find(g => g.id === id);
      if (!found) return false;
      check(found.principalId === target.principalId && found.principalType === target.kind &&
        found.resourceId === resourceId && found.appRoleId === defaultRole, "Revocation binding");
      return true;
    };
    if (!await present()) return;
    await request(path + "/" + id, "DELETE");
    check(await waitForGraphReadback(async () => !await present(), deps.current, deadline), "Revocation readback");
  }
  async function ensureClientAccess() {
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
    const subject = target?.principalId ?? entraOid;
    const kind = target?.kind ?? "User";
    const hasAccess = async () => {
      const page = await request<Page<Assignment & { resourceId: string }> & { "@odata.count": number }>(
        (kind === "Group" ? "groups/" : "users/") + subject + "/appRoleAssignments?$filter=resourceId%20eq%20" + clientPrincipalId +
          "&$count=true&$select=principalId,resourceId,appRoleId,principalType",
      );
      check(
        Array.isArray(page.value) && !page["@odata.nextLink"] && page["@odata.count"] === page.value.length,
        "Incomplete client assignments",
      );
      check(
        page.value.every((grant) =>
          grant.resourceId === clientPrincipalId && grant.appRoleId === defaultRole &&
          ((grant.principalType === kind && grant.principalId === subject) ||
            (kind === "User" && grant.principalType === "Group" && uuid.test(grant.principalId))),
        ),
        "Unexpected client assignment",
      );
      return page.value.length > 0;
    };
    if (await hasAccess()) {
      if (target && job.clientGrant) await deps.remember!("client", job.clientGrant);
      return;
    }
    if (target) {
      await grant("client");
      check(await waitForGraphReadback(hasAccess, deps.current, deadline), "Shared client readback");
      return;
    }
    await request(clientPath + "/appRoleAssignedTo", "POST", {
      principalId: entraOid,
      resourceId: clientPrincipalId,
      appRoleId: defaultRole,
    });
    check(await waitForGraphReadback(hasAccess, deps.current, deadline), "Client assignment readback");
  }
  if (op === "REVOKE" && target) {
    if (target.resourceGrant) await revoke(resourcePath, target.resourceGrant, servicePrincipalId);
    check(!(await assignments()).some(g => g.principalId === target.principalId), "Unmanaged grant");
    if (job.clientGrant && job.clientInUse === false)
      await revoke(clientPath + "/appRoleAssignedTo", job.clientGrant, clientPrincipalId);
    return;
  }
  if (op === "SHARE" && target) {
    await ensureClientAccess();
    const prior = target.resourceGrant;
    const id = prior && (await assignments()).some(g => g.id === prior) ? prior : await grant("resource");
    check(await waitForGraphReadback(async () => (await assignments()).some(g =>
      g.id === id && g.principalType === target.kind && g.principalId === target.principalId &&
      g.appRoleId === defaultRole && g.resourceId === servicePrincipalId), deps.current, deadline), "Share readback");
    return;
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
