// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAppDirectoryService, type DirectoryServiceDependencies } from "./service";
import { AccessUserLookupError } from "@/features/directory/access-users";
const tenantId = "11111111-1111-4111-8111-111111111111";
const oid = "33333333-3333-4333-8333-333333333333";
const actorId = "44444444-4444-4444-8444-444444444444";
const config = {tenantId, audience:actorId, subscriptionId:oid, resourceGroup:"rg-config", issuer:`https://login.microsoftonline.com/${tenantId}/v2.0`,portalOrigin:"https://launch.example.edu"};
const body = {kind:"user",query:"Person@cedarville.edu",actorTenantId:tenantId,actorObjectId:actorId};
function dependencies() {
  const events: Array<Record<string,unknown>> = [];
  const app = {azureResourceGroup:"rg-recorded",azureWebAppName:"app-recorded",lastPublishedAt:new Date(),submittedConfig:{entraLogin:true},template:{slug:"web-app"}};
  const deps = { config,
    authenticate: async () => ({objectId:oid,clientId:actorId}), loadApp: vi.fn(async () => app),
    readRuntimeIdentity: vi.fn(async (_target:{resourceGroup:string;name:string},_signal:AbortSignal) => ({principalId:oid,type:"SystemAssigned",tenantId})),
    directory: { findEligibleUserByEmail:vi.fn(async () => ({entraOid:actorId,email:"person@cedarville.edu",displayName:"Person",aliases:["person@cedarville.edu"]})),searchGroups:vi.fn(async () => [{id:actorId,displayName:"Team"}]) },
    ledger: { claim:vi.fn(async (value:Record<string,unknown>) => {events.push(value);return "event-1";}), finish:vi.fn(async (_id:string,value:Record<string,unknown>) => {events.push(value);}) },
  } satisfies DirectoryServiceDependencies;
  return { deps, events, app };
}
describe("managed-app directory service", () => {
  let fixture:ReturnType<typeof dependencies>;
  beforeEach(() => {fixture=dependencies();});
  const lookup = (payload:unknown=body,appId="app-1") => createAppDirectoryService(fixture.deps).lookup({appId,authorization:"Bearer signed",body:payload});
  it("binds the runtime principal to the persisted target and returns minimal normalized results", async () => {
    const result = await lookup();
    expect(result).toEqual({schemaVersion:1,appId:"app-1",tenantId,kind:"user",users:[{objectId:actorId,name:"Person",email:"person@cedarville.edu"}],groups:[],hasMore:false});
    expect(fixture.deps.readRuntimeIdentity.mock.calls[0]?.[0]).toEqual({resourceGroup:"rg-recorded",name:"app-recorded"});
    expect(fixture.events).toEqual([{appId:"app-1",appReportedActorTenantId:tenantId,appReportedActorObjectId:actorId,workloadObjectId:oid,kind:"user"},{outcome:"SUCCESS",resultCount:1}]);
  });
  it("returns a successful empty result for a missing person", async () => {
    fixture.deps.directory.findEligibleUserByEmail.mockResolvedValue(null as never);
    expect(await lookup()).toMatchObject({users:[],hasMore:false});
  });
  it.each([{kind:"user",query:"x@example.com"},{kind:"user",query:"person@cedarville.edu\n"},{kind:"user",query:"a".repeat(255)+"@cedarville.edu"},{kind:"group",query:"a"},{kind:"group",query:"Group\u0085"},{kind:"group",query:"a".repeat(101)},{actorTenantId:oid},{actorObjectId:"bad"},{actor:"forged"}])("rejects invalid payloads %j before lookup", async change => {
    await expect(lookup({...body,...change})).rejects.toMatchObject({code:"DIRECTORY_INVALID_INPUT",status:400});
    expect(fixture.events).toEqual([]);
  });
  it.each(["missing","unpublished","no-target","no-entra","mcp"])("rejects ineligible app %s without inferring resource names", async change => {
    if(change==="missing") fixture.deps.loadApp.mockResolvedValue(null as never);
    if(change==="unpublished") fixture.app.lastPublishedAt=null as never;
    if(change==="no-target") fixture.app.azureWebAppName=null as never;
    if(change==="no-entra") fixture.app.submittedConfig.entraLogin=false;
    if(change==="mcp") fixture.app.template.slug="mcp-server";
    await expect(lookup()).rejects.toMatchObject({code:"DIRECTORY_NOT_FOUND",status:404});
    expect(fixture.events).toEqual([]);
  });
  it.each([{principalId:actorId},{type:"UserAssigned"},{tenantId:actorId},{principalId:undefined}])("rejects foreign/deployment/missing runtime identities %j", async change => {
    fixture.deps.readRuntimeIdentity.mockResolvedValue({principalId:oid,type:"SystemAssigned",tenantId,...change} as never);
    await expect(lookup()).rejects.toMatchObject({code:"DIRECTORY_NOT_FOUND",status:404});
    expect(fixture.events).toEqual([]);
  });
  it("keeps duplicate group names and marks the bounded group page for refinement", async () => {
    fixture.deps.directory.searchGroups.mockResolvedValue(Array.from({length:25},(_,index)=>({id:`00000000-0000-4000-8000-${String(index).padStart(12,"0")}`,displayName:"Same name"})));
    const result=await lookup({...body,kind:"group",query:"Same"});
    expect(result.groups).toHaveLength(25);expect(result.hasMore).toBe(true);expect(result.users).toEqual([]);
  });
  it.each(["provider","ambiguity","schema","finish","claim"])("fails closed on %s failures", async failure => {
    if(failure==="provider") fixture.deps.directory.findEligibleUserByEmail.mockRejectedValue(new Error("secret upstream detail"));
    if(failure==="ambiguity") fixture.deps.directory.findEligibleUserByEmail.mockRejectedValue(new AccessUserLookupError("ambiguous"));
    if(failure==="schema") fixture.deps.directory.findEligibleUserByEmail.mockResolvedValue({entraOid:"not-uuid"} as never);
    if(failure==="finish") fixture.deps.ledger.finish.mockRejectedValue(new Error("db details"));
    if(failure==="claim") fixture.deps.ledger.claim.mockRejectedValue(new Error("db details"));
    await expect(lookup()).rejects.toMatchObject({status:failure==="ambiguity"?409:503,code:failure==="ambiguity"?"DIRECTORY_CONFLICT":"DIRECTORY_UNAVAILABLE"});
    if(["provider","ambiguity","schema"].includes(failure)) expect(fixture.events.at(-1)).toEqual({outcome:failure==="ambiguity"?"DIRECTORY_CONFLICT":"DIRECTORY_UNAVAILABLE",resultCount:0});
  });
  it("bounds a directory adapter which ignores cancellation and records its failure",async()=>{
    vi.useFakeTimers();
    try {
      fixture.deps.directory.findEligibleUserByEmail.mockImplementation(()=>new Promise(()=>{}));
      const response=lookup();const assertion=expect(response).rejects.toMatchObject({code:"DIRECTORY_UNAVAILABLE",status:503});
      await vi.advanceTimersByTimeAsync(10600);await assertion;
      expect(fixture.events.at(-1)).toEqual({outcome:"DIRECTORY_UNAVAILABLE",resultCount:0});
    } finally {vi.useRealTimers();}
  });
  it("never starts Graph after the overall deadline has expired",async()=>{
    vi.useFakeTimers();
    try {
      fixture.deps.authenticate=()=>new Promise(resolve=>setTimeout(()=>resolve({objectId:oid,clientId:actorId}),5900));
      fixture.deps.loadApp.mockImplementation(()=>new Promise(resolve=>setTimeout(()=>resolve(fixture.app),2900)));
      fixture.deps.readRuntimeIdentity.mockImplementation(()=>new Promise(resolve=>setTimeout(()=>resolve({principalId:oid,type:"SystemAssigned",tenantId}),5900)));
      fixture.deps.ledger.claim.mockImplementation(()=>new Promise(resolve=>setTimeout(()=>resolve("event"),2900)));
      const response=lookup();const assertion=expect(response).rejects.toMatchObject({status:503});
      await vi.advanceTimersByTimeAsync(19000);await assertion;
      expect(fixture.deps.directory.findEligibleUserByEmail.mock.calls).toHaveLength(0);
    } finally {vi.useRealTimers();}
  });
});
