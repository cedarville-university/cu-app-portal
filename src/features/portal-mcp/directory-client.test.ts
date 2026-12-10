// @vitest-environment node
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const assets = resolve("plugins/cedarville-app-portal/skills/cu-launch-utilities/assets/access-control");
const tenant = "81c32413-015d-4ba8-a93b-e1c28e355738";
const actor = "11111111-1111-1111-1111-111111111111";
const person = "22222222-2222-2222-2222-222222222222";
const audience = "33333333-3333-3333-3333-333333333333";
const appId = "cm-managed-app";
const url = `https://launch.example.edu/api/managed-apps/${appId}/directory`;
const query = { kind: "user", query: "person@cedarville.edu", actorTenantId: tenant, actorObjectId: actor };
const result = { schemaVersion: 1, appId, tenantId: tenant, kind: "user", users: [{ objectId: person, name: "Person Example", email: "person@cedarville.edu" }], groups: [], hasMore: false };
async function clientModule() { return import(/* @vite-ignore */ pathToFileURL(resolve(assets, "directory-client.mjs")).href); }
async function setup(body: unknown = result, status = 200, headers = {}) {
  const mod = await clientModule();
  const requests: { url: string; init: RequestInit }[] = [];
  const scopes: string[] = [];
  const client = mod.createDirectoryLookupClient({ url, audience, appId,
    getToken: async (scope: string) => { scopes.push(scope); return "fixture-workload-token"; },
    fetchImpl: async (destination: string, init: RequestInit) => { requests.push({ url: destination, init }); return new Response(JSON.stringify(body), { status, headers }); },
  });
  return { client, requests, scopes };
}
afterEach(() => vi.useRealTimers());

describe("packaged server directory client", () => {
  it("sends only the workload scope and four-field POST to the configured destination", async () => {
    const { client, requests, scopes } = await setup();
    expect(await client.lookup(query)).toEqual(result);
    expect(scopes).toEqual(["api://33333333-3333-3333-3333-333333333333/.default"]);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(url);
    expect(requests[0].init).toMatchObject({ method: "POST", redirect: "error", cache: "no-store", headers: { Authorization: "Bearer fixture-workload-token", "Content-Type": "application/json", Accept: "application/json" } });
    expect(JSON.parse(String(requests[0].init.body))).toEqual(query);
    expect(requests[0].init.signal).toBeInstanceOf(AbortSignal);
  });
  it.each([
    "http://launch.example.edu/api/managed-apps/cm-managed-app/directory", `${url}?q=x`, `${url}?`, `${url}#x`, `${url}#`,
    "https://user:password@launch.example.edu/api/managed-apps/cm-managed-app/directory", `${url}/`, url.replace(appId, "other-app"),
    url.replace("/api/", "/ignored/../api/"), url.replace("https:", "HTTPS:"),
  ])("rejects unsafe or nonexact destinations before acquiring credentials: %s", async destination => {
    const { createDirectoryLookupClient } = await clientModule();
    expect(() => createDirectoryLookupClient({ url: destination, audience, appId, getToken: () => { throw Error("credential must not run"); } })).toThrowError(expect.objectContaining({ status: 503 }));
  });
  it.each(["https://graph.microsoft.com/.default", "api://resource/.default", "00000003-0000-0000-c000-000000000000", "", "not-a-uuid"])("rejects nonresource or Graph audiences: %s", async badAudience => {
    const { createDirectoryLookupClient } = await clientModule();
    expect(() => createDirectoryLookupClient({ url, audience: badAudience, appId })).toThrowError(expect.objectContaining({ status: 503 }));
  });
  it.each([
    { ...query, query: "pe" }, { ...query, query: ".person@cedarville.edu" }, { ...query, query: "a..b@cedarville.edu" }, { ...query, query: "person@example.edu" }, { ...query, query: "a@cedarville.edu, b@cedarville.edu" },
    { ...query, actorObjectId: "email@cedarville.edu" }, { ...query, kind: "all" }, { ...query, secret: "extra" },
    { ...query, kind: "group", query: "a" }, { ...query, kind: "group", query: "x".repeat(101) }, { ...query, kind: "group", query: "IT\nadmins" },
  ])("rejects invalid input without sending it: %j", async input => {
    const { client, requests, scopes } = await setup();
    await expect(client.lookup(input)).rejects.toMatchObject({ status: 400, code: "DIRECTORY_INVALID_INPUT" });
    expect(requests).toHaveLength(0); expect(scopes).toHaveLength(0);
  });
  it("binds the app-reported actor tenant and normalizes UUID case", async () => {
    const { client, requests } = await setup();
    await expect(client.lookup({ ...query, actorTenantId: audience })).rejects.toMatchObject({ status: 403 });
    await client.lookup({ ...query, actorTenantId: tenant.toUpperCase() });
    expect(JSON.parse(String(requests[0].init.body)).actorTenantId).toBe(tenant);
  });
  it("keeps duplicate group names distinct and returns bounded pagination", async () => {
    const groups = [{ objectId: actor, name: "IT" }, { objectId: person, name: "IT" }];
    const response = { ...result, kind: "group", users: [], groups, hasMore: true };
    const { client } = await setup(response);
    expect(await client.lookup({ ...query, kind: "group", query: "IT" })).toEqual(response);
  });
  it.each([
    { ...result, schemaVersion: 2 }, { ...result, appId: "foreign" }, { ...result, tenantId: audience }, { ...result, kind: "group" },
    { ...result, users: [{ ...result.users[0], objectId: "invalid" }] }, { ...result, users: [result.users[0], result.users[0]] },
    { ...result, users: [{ ...result.users[0], name: "x".repeat(257) }] }, { ...result, users: [{ ...result.users[0], email: "x".repeat(255) }] },
    { ...result, users: [{ ...result.users[0], name: "Person\nsecret" }] }, { ...result, groups: [{ objectId: actor, name: "Extra" }] },
    { ...result, hasMore: "false" }, { ...result, hasMore: true }, { ...result, providerToken: "secret" },
  ])("rejects an untrusted successful payload: %j", async body => {
    const { client } = await setup(body);
    await expect(client.lookup(query)).rejects.toMatchObject({ status: 503, code: "DIRECTORY_INVALID_RESPONSE" });
  });
  it("rejects group overflow and repeated IDs while accepting empty matches", async () => {
    const { client } = await setup({ ...result, users: [] });
    expect((await client.lookup(query)).users).toEqual([]);
    const duplicate = { ...result, kind: "group", users: [], groups: [{ objectId: person, name: "IT" }, { objectId: person, name: "IT duplicate" }] };
    for (const groups of [duplicate.groups, Array.from({ length: 26 }, () => duplicate.groups[0])]) {
      await expect((await setup({ ...duplicate, groups })).client.lookup({ ...query, kind: "group", query: "IT" })).rejects.toMatchObject({ code: "DIRECTORY_INVALID_RESPONSE" });
    }
  });
  it("rejects redirected or destination-mismatched successful fetch results", async () => {
    const { createDirectoryLookupClient } = await clientModule();
    for (const properties of [{ redirected: true }, { url: "https://other.example/steal" }]) {
      const response = Response.json(result);
      for (const [key, value] of Object.entries(properties)) Object.defineProperty(response, key, { value });
      const client = createDirectoryLookupClient({ url, audience, appId, getToken: async () => "fixture", fetchImpl: async () => response });
      await expect(client.lookup(query)).rejects.toMatchObject({ status: 503, code: "DIRECTORY_INVALID_RESPONSE" });
    }
  });
  it("supports a canonical HTTPS port while rejecting invalid authorities", async () => {
    const { createDirectoryLookupClient } = await clientModule();
    const destination = url.replace("launch.example.edu", "launch.example.edu:8443");
    const client = createDirectoryLookupClient({ url: destination, audience, appId, getToken: async () => "fixture", fetchImpl: async (target: string) => {
      expect(target).toBe(destination); return Response.json(result);
    } });
    expect(await client.lookup(query)).toEqual(result);
  });
  it.each([401, 403, 404, 409, 429, 503, 302, 500])("returns a safe actionable error for HTTP %s", async status => {
    const { client } = await setup({ error: "secret provider token" }, status, { "retry-after": "9999999" });
    try { await client.lookup(query); throw new Error("Expected rejection"); }
    catch (error: any) {
      expect(error.name).toBe("DirectoryLookupError");
      expect(error.status).toBe([401, 403, 404, 409, 429, 503].includes(status) ? status : 503);
      expect(error.message).not.toContain("secret");
      expect(error.message.length).toBeGreaterThan(15);
      if (status === 429 || status === 503) expect(error.retryAfterSeconds).toBe(300);
    }
  });
  it("hides transport and credential errors, invalid tokens and oversized responses", async () => {
    const { createDirectoryLookupClient } = await clientModule();
    for (const options of [
      { getToken: async () => { throw new Error("secret token from identity provider"); } },
      { getToken: async () => "bad\r\ntoken" },
      { getToken: async () => "fixture", fetchImpl: async () => { throw Error("secret provider URL"); } },
      { getToken: async () => "fixture", fetchImpl: async () => new Response(" ".repeat(65_537)) },
      { getToken: async () => "fixture", fetchImpl: async () => new Response("not JSON") },
    ]) {
      const client = createDirectoryLookupClient({ url, audience, appId, ...options });
      await expect(client.lookup(query)).rejects.toMatchObject({ status: 503, message: expect.not.stringContaining("secret") });
    }
  });
  it("bounds the total deadline across credential acquisition and HTTP body reading", async () => {
    const { createDirectoryLookupClient } = await clientModule();
    vi.useFakeTimers();
    for (const phase of ["token", "fetch", "body"]) {
      const client = createDirectoryLookupClient({ url, audience, appId,
        getToken: () => phase === "token" ? new Promise(() => {}) : Promise.resolve("fixture"),
        fetchImpl: () => phase === "fetch" ? new Promise(() => {}) : Promise.resolve(new Response(new ReadableStream({ start() {} }))),
      });
      const assertion = expect(client.lookup(query)).rejects.toMatchObject({ status: 503, code: "DIRECTORY_UNAVAILABLE" });
      await vi.advanceTimersByTimeAsync(20_001); await assertion;
    }
  });
  it("uses only the runtime managed identity by default", () => {
    const script = `
      import { registerHooks } from "node:module";
      globalThis.acquisitions = [];
      registerHooks({ resolve(specifier, context, next) {
        if (specifier !== "@azure/identity") return next(specifier, context);
        const source = 'export class ManagedIdentityCredential { constructor(...args) { globalThis.acquisitions.push({ constructorArgs: args }); } async getToken(scope, options) { globalThis.acquisitions.push({ scope, hasAbortSignal: options.abortSignal instanceof AbortSignal }); return { token: "runtime-identity-token" }; } }';
        return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
      } });
      const { createDirectoryLookupClient } = await import(${JSON.stringify(pathToFileURL(resolve(assets, "directory-client.mjs")).href)});
      const client = createDirectoryLookupClient({ url: ${JSON.stringify(url)}, audience: ${JSON.stringify(audience)}, appId: ${JSON.stringify(appId)},
        fetchImpl: async (url, init) => { if (init.headers.Authorization !== "Bearer runtime-identity-token") throw Error("wrong identity"); return Response.json(${JSON.stringify(result)}); } });
      await client.lookup(${JSON.stringify(query)});
      process.stdout.write(JSON.stringify(globalThis.acquisitions));
    `;
    expect(JSON.parse(execFileSync(process.execPath, ["--input-type=module", "--eval", script], { encoding: "utf8" }))).toEqual([
      { constructorArgs: [] }, { scope: "api://33333333-3333-3333-3333-333333333333/.default", hasAbortSignal: true },
    ]);
  });
  it("executes the Python client's actual request, validation and redirect fixtures", () => {
    const output = execFileSync("python3", ["src/features/portal-mcp/fixtures/directory_client_checks.py", assets], { encoding: "utf8" });
    expect(output).toContain("OK: directory client Python");
  });
});
