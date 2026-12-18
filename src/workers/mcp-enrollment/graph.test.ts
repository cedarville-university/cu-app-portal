// @vitest-environment node
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CEDARVILLE_TENANT,
  CHATGPT_CLIENT_ID,
  validCallback,
} from "../../features/mcp-servers/enrollment-policy";
import { enroll, type Job } from "./graph";
import { tick } from "./process";

const callback = "https://chatgpt.com/connector/oauth/abc123_XYZ-0";
const previous = "https://chatgpt.com/connector/oauth/another_conn";
const defaultRole = "00000000-0000-0000-0000-000000000000";
const clientId = "62a223e2-0a3a-4840-b31c-a01e22a0cf30";
const clientPath = "servicePrincipals/" + clientId;
const clientPost = clientPath + "/appRoleAssignedTo";
function fixture() {
  const job: Job = {
    appRequestId: randomUUID(),
    tenantId: CEDARVILLE_TENANT,
    endpointUrl: "https://example.azurewebsites.net/api/mcp",
    applicationObjectId: randomUUID(),
    applicationClientId: randomUUID(),
    servicePrincipalId: randomUUID(),
    scopeId: randomUUID(),
    entraOid: randomUUID(),
    enrollmentOperation: "ASSIGN",
    enrollmentRequest: randomUUID(),
    chatGptCallback: null,
    callbackManaged: false,
  };
  const recipientGrants: {id: string; principalType: string; principalId: string; resourceId: string; appRoleId: string}[] = [];
  const state = {
    recipientGrants,
    recipient: randomUUID(),
    kind: "User",
    uris: [previous],
    clientGrants: [{ principalId: randomUUID(), principalType: "Group", appRoleId: defaultRole, resourceId: clientId }],
    clientAppId: CHATGPT_CLIENT_ID as string,
    roleRequired: true,
    member: "Member",
    owner: "7bc4c952-3eb8-40b2-bbb6-651f0edb32b4",
    grants: [] as { principalType: string; principalId: string; appRoleId: string }[],
    writes: [] as string[],
  };
  const fetchImpl: typeof fetch = async (url, init) => {
    const path = String(url).replace("https://graph.microsoft.com/v1.0/", "").split("?")[0];
    const send = Response.json.bind(Response);
    if (init?.method !== "GET") state.writes.push(path);
    const resourcePath = "servicePrincipals/" + job.servicePrincipalId + "/appRoleAssignedTo";
    if (path === "users/" + state.recipient && state.kind === "User")
      return send({ accountEnabled: true, userType: "Member", userPrincipalName: "recipient@cedarville.edu" });
    if (path === (state.kind === "User" ? "users/" : "groups/") + state.recipient + "/appRoleAssignments") {
      const value = recipientGrants.filter(g => g.resourceId === clientId);
      return send({ value, "@odata.count": value.length });
    }
    if (init?.method === "DELETE") {
      const index = recipientGrants.findIndex(g => path === "servicePrincipals/" + g.resourceId + "/appRoleAssignedTo/" + g.id);
      if (index === -1) throw Error("Unmanaged deletion");
      recipientGrants.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    if (init?.method === "POST" && JSON.parse(String(init.body)).principalId === state.recipient) {
      const body = JSON.parse(String(init.body));
      expect(path).toBe("servicePrincipals/" + body.resourceId + "/appRoleAssignedTo");
      const grant = { ...body, principalType: state.kind, id: randomUUID() };
      recipientGrants.push(grant);
      return send(grant);
    }
    if (init?.method === "GET" && (path === clientPost || path === resourcePath))
      return send({ value: [...(path === clientPost ? state.clientGrants : state.grants),
        ...recipientGrants.filter(g => path === "servicePrincipals/" + g.resourceId + "/appRoleAssignedTo")] });
    if (path === clientPath) return send({
      appId: state.clientAppId, appOwnerOrganizationId: CEDARVILLE_TENANT, appRoles: [],
      accountEnabled: true, appRoleAssignmentRequired: true, servicePrincipalType: "Application",
    });
    if (path === "users/" + job.entraOid + "/appRoleAssignments") {
      expect(new URL(String(url)).searchParams.get("$filter")).toBe("resourceId eq " + clientId);
      expect(new Headers(init?.headers).get("ConsistencyLevel")).toBe("eventual");
      return send({ value: state.clientGrants, "@odata.count": state.clientGrants.length });
    }
    if (path === clientPost) {
      expect(init?.method).toBe("POST");
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({ principalId: job.entraOid, resourceId: clientId, appRoleId: defaultRole });
      const grant = { ...body, principalType: "User" };
      state.clientGrants.push(grant);
      return send(grant);
    }
    if (path === "applications/" + job.applicationObjectId)
      return send({
        appId: job.applicationClientId,
        signInAudience: "AzureADMyOrg",
        notes: "cu-launch-mcp:" + job.appRequestId,
        identifierUris: [job.endpointUrl],
        api: {
          oauth2PermissionScopes: [{ id: job.scopeId, isEnabled: true, value: "mcp.access", type: "Admin" }],
          preAuthorizedApplications: [{ appId: CHATGPT_CLIENT_ID, delegatedPermissionIds: [job.scopeId] }],
        },
      });
    if (path.endsWith("/owners")) return send({ value: [{ id: state.owner }] });
    if (path === "servicePrincipals/" + job.servicePrincipalId)
      return send({
        appId: job.applicationClientId,
        accountEnabled: true,
        appRoleAssignmentRequired: state.roleRequired,
        servicePrincipalType: "Application",
      });
    if (path === "users/" + job.entraOid)
      return send({
        userPrincipalName: "owner@cedarville.edu",
        userType: state.member,
        accountEnabled: true,
      });
    if (path === "servicePrincipals/" + job.servicePrincipalId + "/appRoleAssignedTo") {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body).toEqual({
          principalId: job.entraOid,
          resourceId: job.servicePrincipalId,
          appRoleId: defaultRole,
        });
        state.grants.push({ ...body, principalType: "User" });
      }
      return send({ value: state.grants });
    }
    if (path === "applications/cf99cad3-b75a-48d2-8aa0-4888dca5502f") {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        expect(Object.keys(body)).toEqual(["publicClient"]);
        state.uris = body.publicClient.redirectUris;
        return new Response(null, { status: 204 });
      }
      return send({
        appId: CHATGPT_CLIENT_ID,
        signInAudience: "AzureADMyOrg",
        publicClient: { redirectUris: state.uris },
      });
    }
    throw Error("Unexpected request");
  };
  const deps = {
    fetchImpl,
    token: async () => "fixture",
    current: vi.fn(async () => {}),
    reserve: vi.fn(async () => {}),
  };
  return { job, state, deps };
}

afterEach(() => vi.unstubAllEnvs());
describe("private MCP enrollment", () => {
  it.each(["User", "Group"] as const)("shares with a %s, permits owner repair and revokes only managed grants", async kind => {
    const { state, deps, job } = fixture();
    await enroll(job, deps);
    state.kind = kind;
    const target = { kind, principalId: state.recipient, state: "GRANTING" as const, resourceGrant: null as string | null };
    job.targetId = state.recipient;
    job.shares = [target];
    job.enrollmentOperation = "SHARE";
    const remember = async (side: string, id: string) => {
      if (side === "client") job.clientGrant = id;
      else target.resourceGrant = id;
    };
    await enroll(job, { ...deps, remember });
    await enroll(job, { ...deps, remember });
    expect(state.recipientGrants).toHaveLength(2);
    await enroll({ ...job, targetId: null, enrollmentOperation: "ASSIGN" }, deps);
    await enroll({ ...job, enrollmentOperation: "REVOKE", shares: [{ ...target, state: "REVOKING" }],
      clientInUse: kind === "Group" }, { ...deps, remember });
    expect(state.recipientGrants.map(g => g.resourceId)).toEqual(kind === "Group" ? [clientId] : []);
    expect(state.grants).toHaveLength(1);
  });
  it("assigns a new owner to both principals and reuses the shared assignment", async () => {
    const { job, state, deps } = fixture();
    state.clientGrants = [];
    await enroll(job, deps);
    await enroll(job, deps);
    expect(state.writes).toEqual(["servicePrincipals/" + job.servicePrincipalId + "/appRoleAssignedTo", clientPost]);
  });

  it("repairs existing callbacks and waits for client access without rewriting redirects", async () => {
    const { job, state, deps } = fixture();
    await enroll(job, deps);
    job.enrollmentOperation = "REGISTER";
    job.chatGptCallback = callback;
    job.callbackManaged = true;
    state.uris.push(callback);
    state.clientGrants = [];
    const original = deps.fetchImpl;
    let delayed = false;
    deps.fetchImpl = async (url, init) => {
      if (!delayed && state.clientGrants.length && String(url).includes("/appRoleAssignments?")) {
        delayed = true;
        return Response.json({ value: [], "@odata.count": 0 });
      }
      return original(url, init);
    };
    await enroll(job, deps);
    expect(delayed).toBe(true);
    expect(state.writes.slice(1)).toEqual([clientPost]);
    state.clientGrants = [];
    job.enrollmentOperation = "REMOVE";
    await enroll(job, deps);
    expect(state.clientGrants).toEqual([]);
  });

  it.each(["wrong client", "wrong owner", "incomplete", "expired", "timeout"])(
    "does not register a callback with unverified client access (%s)", async kind => {
      const { job, state, deps } = fixture();
      job.enrollmentOperation = "REGISTER";
      job.chatGptCallback = callback;
      state.grants.push({ principalId: job.entraOid, principalType: "User", appRoleId: defaultRole });
      state.clientGrants = [];
      if (kind === "wrong client") state.clientAppId = randomUUID();
      if (kind === "wrong owner") state.clientGrants.push({
        resourceId: clientId, principalId: randomUUID(), principalType: "User", appRoleId: defaultRole,
      });
      if (kind === "expired") deps.current.mockRejectedValueOnce(Error("Expired"));
      const original = deps.fetchImpl;
      deps.fetchImpl = async (url, init) => {
        if (String(url).includes("/appRoleAssignments?") && (kind === "incomplete" || kind === "timeout"))
          return Response.json({ value: [], "@odata.count": kind === "incomplete" ? 1 : 0 });
        return original(url, init);
      };
      vi.useFakeTimers();
      try {
        const result = expect(enroll(job, deps)).rejects.toThrow();
        await vi.runAllTimersAsync();
        await result;
        expect(state.writes).toEqual(kind === "timeout" ? [clientPost] : []);
        expect(deps.reserve).not.toHaveBeenCalled();
      } finally { vi.useRealTimers(); }
    },
  );

  it.each(["ASSIGN", "REGISTER", "REMOVE"] as const)("waits for delayed %s visibility with one write", async operation => {
    const { job, state, deps } = fixture();
    job.enrollmentOperation = operation;
    if (operation !== "ASSIGN") {
      job.chatGptCallback = callback;
      state.grants.push({ principalType: "User", principalId: job.entraOid, appRoleId: defaultRole });
    }
    if (operation === "REMOVE") {
      job.callbackManaged = true;
      state.uris.push(callback);
    }
    const before = [...state.uris];
    const original = deps.fetchImpl;
    vi.useFakeTimers();
    try {
      const start = Date.now();
      deps.fetchImpl = async (url, init) => {
        if (init?.method === "GET" && state.writes.length && Date.now() - start < 20_000) {
          return Response.json(operation === "ASSIGN" ? { value: [] } : {
            appId: CHATGPT_CLIENT_ID, signInAudience: "AzureADMyOrg", publicClient: { redirectUris: before },
          });
        }
        return original(url, init);
      };
      const pending = enroll(job, deps);
      await vi.runAllTimersAsync();
      await pending;
      expect(Date.now() - start).toBe(20_000);
      expect(state.writes).toHaveLength(1);
      expect(state.uris).toEqual(operation === "REGISTER" ? [previous, callback] : [previous]);
    } finally { vi.useRealTimers(); }
  });

  it.each(["timeout", "expired", "conflict"])("stops assignment verification on %s", async outcome => {
    const { job, state, deps } = fixture();
    const original = deps.fetchImpl;
    deps.fetchImpl = async (url, init) => {
      if (state.writes.length && init?.method === "GET") {
        return Response.json({ value: outcome === "conflict" ? [{ principalType: "Group" }] : [] });
      }
      return original(url, init);
    };
    if (outcome === "expired") deps.current.mockResolvedValueOnce(undefined).mockRejectedValue(Error("expired"));
    vi.useFakeTimers();
    try {
      const start = Date.now();
      const pending = expect(enroll(job, deps)).rejects.toThrow(outcome === "expired" ? "expired" : "Owner assignment");
      await vi.runAllTimersAsync();
      await pending;
      expect(state.writes).toHaveLength(1);
      expect(Date.now() - start).toBe(outcome === "timeout" ? 30_000 : outcome === "expired" ? 500 : 0);
    } finally { vi.useRealTimers(); }
  });
  it.each([
    callback + "?code=secret",
    callback + "#fragment",
    callback + "/",
    callback + "\n",
    callback.replace("chatgpt.com", "chatgpt.com.example.org"),
    callback.replace("oauth", "../oauth"),
    callback.replace("https", "http"),
    callback.replace("abc", "%61bc"),
  ])("rejects noncanonical redirects", (uri) => expect(validCallback(uri)).toBe(false));
  it.each(["foreign", "open", "guest", "group", "expired"])(
    "denies %s without Graph writes",
    async (kind) => {
      const { job, state, deps } = fixture();
      if (kind === "foreign") state.owner = randomUUID();
      if (kind === "open") state.roleRequired = false;
      if (kind === "guest") state.member = "Guest";
      if (kind === "group")
        state.grants.push({ principalType: "Group", principalId: randomUUID(), appRoleId: defaultRole });
      if (kind === "expired") deps.current.mockRejectedValueOnce(Error("Expired"));
      await expect(enroll(job, deps)).rejects.toThrow();
      expect(state.writes).toEqual([]);
    },
  );
  it("waits for a delayed assignment without posting twice", async () => {
    const { job, state, deps } = fixture();
    const original = deps.fetchImpl;
    let stale = true;
    deps.fetchImpl = async (url, init) => {
      if (
        stale &&
        init?.method === "GET" &&
        String(url).endsWith("/appRoleAssignedTo") &&
        state.grants.length
      ) {
        stale = false;
        return Response.json({ value: [] });
      }
      return original(url, init);
    };
    await enroll(job, deps);
    expect(state.writes).toHaveLength(1);
    expect(stale).toBe(false);
  });
  it("never claims or removes an unrelated existing callback", async () => {
    const { job, state, deps } = fixture();
    await enroll(job, deps);
    job.chatGptCallback = previous;
    for (const operation of ["REGISTER", "REMOVE"] as const) {
      job.enrollmentOperation = operation;
      await expect(enroll(job, deps)).rejects.toThrow("Unmanaged");
    }
    expect(state.writes).toHaveLength(1);
  });
  it("reuses owner access and the registered callback, preserving unrelated redirects on cleanup", async () => {
    const { job, state, deps } = fixture();
    await enroll(job, deps);
    await enroll(job, deps);
    job.enrollmentOperation = "REGISTER";
    job.chatGptCallback = callback;
    await enroll(job, deps);
    expect(deps.reserve).toHaveBeenCalledOnce();
    job.callbackManaged = true;
    await enroll(job, deps);
    expect(state.uris).toEqual([previous, callback]);
    job.enrollmentOperation = "REMOVE";
    await enroll(job, deps);
    expect(state.uris).toEqual([previous]);
    expect(state.writes).toHaveLength(3);
  });
});

it.skipIf(!process.env.MCP_ENROLLMENT_TEST_DATABASE_URL)(
  "round trips real leases and enrollment receipts with a restricted worker",
  async () => {
    const url = process.env.MCP_ENROLLMENT_TEST_DATABASE_URL!;
    for (const value of [url, process.env.DATABASE_URL!])
      if (new URL(value).hostname !== "127.0.0.1") throw Error("Use disposable PostgreSQL");
    const { prisma } = await import("../../lib/db");
    const { requestEnrollment, registerCallback } = await import("../../features/mcp-servers/enrollment");
    const { createMcpIdentityStore } = await import("../../features/mcp-servers/identity-store");
    const worker = new PrismaClient({ datasourceUrl: url });
    const { job, state, deps } = fixture();
    const id = job.appRequestId;
    vi.stubEnv("AZURE_PUBLISH_MCP_SELF_SERVICE", "true");
    vi.stubEnv("AZURE_PUBLISH_MCP_CLIENT_IDS", CHATGPT_CLIENT_ID);
    vi.stubEnv("AZURE_PUBLISH_MCP_AUTOMATION_ENABLED", "true");
    vi.stubEnv("AZURE_PUBLISH_TENANT_ID", CEDARVILLE_TENANT);
    const owner = await prisma.user.create({
      data: { entraOid: job.entraOid, email: id + "@cedarville.edu", displayName: "Fixture" },
    });
    const existing = await prisma.template.findUnique({ where: { slug: "mcp-server" } });
    const template =
      existing ??
      (await prisma.template.create({
        data: {
          slug: "mcp-server",
          name: "MCP",
          description: "Fixture",
          version: "1",
          status: "ACTIVE",
          inputSchema: {},
          hostingOptions: [],
        },
      }));
    try {
      await expect(worker.user.findMany()).rejects.toThrow();
      await prisma.appRequest.create({
        data: {
          id,
          userId: owner.id,
          templateId: template.id,
          templateVersion: "1",
          appName: id,
          submittedConfig: {},
          generationStatus: "SUCCEEDED",
          publishStatus: "SUCCEEDED",
          publishingSetupStatus: "READY",
          supportReference: id,
        },
      });
      const store = createMcpIdentityStore(prisma);
      const lease = await store.claim(id, job.endpointUrl, job.tenantId);
      await lease.save({
        applicationObjectId: job.applicationObjectId,
        applicationClientId: job.applicationClientId,
        scopeId: job.scopeId,
        servicePrincipalId: job.servicePrincipalId,
        setupStatus: "READY",
      });
      const execute = async <T>(pending: Promise<T>) => {
        const t = setInterval(() => void tick(worker, deps.token, deps.fetchImpl), 100);
        try {
          return await pending;
        } finally {
          clearInterval(t);
        }
      };
      state.clientGrants = [];
      await execute(requestEnrollment(lease, "ASSIGN"));
      expect(state.clientGrants).toEqual([
        { principalId: job.entraOid, principalType: "User", resourceId: clientId, appRoleId: defaultRole },
      ]);
      await lease.release();
      await expect(registerCallback(id, owner.id, callback)).rejects.toMatchObject({
        code: "ACTION_REQUIRED",
      });
      await prisma.appMcpConfiguration.update({
        where: { appRequestId: id },
        data: { probeStatus: "PASSED" },
      });
      await expect(registerCallback(id, randomUUID(), callback)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await execute(registerCallback(id, owner.id, callback));
      expect(state.uris).toEqual([previous, callback]);
      // Simulate a callback registered before the shared-client check was introduced.
      state.clientGrants = [];
      state.writes = [];
      await execute(registerCallback(id, owner.id, callback));
      expect(state.writes).toEqual([clientPost]);
      expect(state.uris).toEqual([previous, callback]);
      expect(state.clientGrants[0].principalId).toBe(job.entraOid);
      await expect(registerCallback(id, owner.id, previous)).rejects.toMatchObject({ code: "CONFLICT" });
      const { changeMcpAccess } = await import("../../features/mcp-servers/sharing");
      const share = { operation: "SHARE", kind: "User", principalId: state.recipient, label: "recipient@cedarville.edu" } as const;
      await expect(changeMcpAccess(id, randomUUID(), share)).rejects.toThrow();
      await expect(changeMcpAccess(id, owner.id, { ...share, principalId: job.entraOid })).rejects.toThrow();
      await execute(changeMcpAccess(id, owner.id, share));
      expect(state.recipientGrants).toHaveLength(2);
      await execute(registerCallback(id, owner.id, callback));
      await execute(changeMcpAccess(id, owner.id, { operation: "REVOKE", principalId: state.recipient }));
      expect(state.recipientGrants).toHaveLength(0);
      const remove = await store.claim(id, job.endpointUrl, job.tenantId);
      await execute(requestEnrollment(remove, "REMOVE"));
      await remove.release();
      expect(state.uris).toEqual([previous]);
      expect(await tick(worker, deps.token, deps.fetchImpl)).toBe(false);
    } finally {
      await prisma.appRequest.deleteMany({ where: { id } });
      if (!existing) await prisma.template.deleteMany({ where: { id: template.id } });
      await prisma.user.deleteMany({ where: { id: owner.id } });
      await worker.$disconnect();
    }
  },
  30000,
);
