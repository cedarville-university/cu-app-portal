// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createMcpIdentityClient, mcpOwnership } from "./mcp-identity-client";

describe("MCP Microsoft Graph ownership boundary", () => {
  it("stops on denied creation without surfacing the Graph body", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(Response.json({ value: [] }))
      .mockResolvedValueOnce(new Response("sensitive", { status: 403 }));
    const client = createMcpIdentityClient({ tokenProvider: async () => "token", clientIds: [], fetchImpl });
    await expect(client.ensureServicePrincipal("resource")).rejects.toMatchObject({ status: 403, operation: "POST servicePrincipals" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("rejects an existing shared application before writing", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ id: "shared", appId: "shared-client", notes: "browser login" }));
    const client = createMcpIdentityClient({ tokenProvider: async () => "token", clientIds: [], fetchImpl });
    await expect(client.ensureApplication({ appId: "request-a", endpointUrl: "https://a.azurewebsites.net/api/mcp", applicationObjectId: "shared", scopeId: null })).rejects.toThrow(/ownership/i);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("creates only a marked single-tenant resource with a delegated scope", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(Response.json({ value: [] })).mockResolvedValueOnce(Response.json({ id: "owned", appId: "resource", notes: mcpOwnership("request-a") }));
    const client = createMcpIdentityClient({ tokenProvider: async () => "token", clientIds: [], fetchImpl });
    await expect(client.ensureApplication({ appId: "request-a", endpointUrl: "https://a.azurewebsites.net/api/mcp", applicationObjectId: null, scopeId: null })).resolves.toMatchObject({ applicationObjectId: "owned", applicationClientId: "resource", created: true });
    const body = JSON.parse(fetchImpl.mock.calls[1][1].body);
    expect(body).toMatchObject({ signInAudience: "AzureADMyOrg", notes: mcpOwnership("request-a"), identifierUris: ["https://a.azurewebsites.net/api/mcp"], api: { requestedAccessTokenVersion: 2, oauth2PermissionScopes: [expect.objectContaining({ value: "mcp.access", type: "Admin" })] } });
    expect(body).not.toHaveProperty("passwordCredentials");
    expect(body.api).not.toHaveProperty("preAuthorizedApplications");
  });
  it("will not report READY without approved clients and restricted admission", async () => {
    const fetchImpl = vi.fn();
    const client = createMcpIdentityClient({ tokenProvider: async () => "token", clientIds: [], fetchImpl });
    expect(await client.isReady("a", "b", "c")).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

it("preauthorizes only the configured client for the newly generated server scope",async()=>{
  const fetchImpl=vi.fn().mockResolvedValueOnce(Response.json({value:[]})).mockResolvedValueOnce(Response.json({id:"app",appId:"api"}));
  const client=createMcpIdentityClient({clientIds:["approved"],autoEnrollClient:"approved",tokenProvider:async()=>"mock",fetchImpl});
  const result=await client.ensureApplication({appId:"a",endpointUrl:"https://a.azurewebsites.net/api/mcp",scopeId:null,applicationObjectId:null});
  expect(JSON.parse(fetchImpl.mock.calls[1][1].body).api.preAuthorizedApplications).toEqual([{appId:"approved",delegatedPermissionIds:[result.scopeId]}]);
});
it("does not overwrite other enrollments during repair",async()=>{
 const endpointUrl="https://a.azurewebsites.net/api/mcp";
 const fetchImpl=vi.fn().mockResolvedValueOnce(Response.json({id:"app",appId:"api",notes:mcpOwnership("a"),identifierUris:[endpointUrl],signInAudience:"AzureADMyOrg",api:{requestedAccessTokenVersion:2,oauth2PermissionScopes:[{id:"s",value:"mcp.access",isEnabled:true,type:"Admin"}],preAuthorizedApplications:[{appId:"another",delegatedPermissionIds:["s"]}]}}));
 const client=createMcpIdentityClient({clientIds:["approved"],autoEnrollClient:"approved",tokenProvider:async()=>"mock",fetchImpl});
 await expect(client.ensureApplication({appId:"a",endpointUrl,scopeId:"s",applicationObjectId:"app"})).rejects.toThrow(/Unexpected/);
 expect(fetchImpl).toHaveBeenCalledOnce();
});
