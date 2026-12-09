// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const fixture=vi.hoisted(()=>({lookup:vi.fn()}));
vi.mock("@/features/app-directory/runtime",()=>({lookupManagedAppDirectory:fixture.lookup}));
import { POST } from "./route";
import { DirectoryLookupError } from "@/features/app-directory/errors";
const body={kind:"user",query:"person@cedarville.edu",actorTenantId:"11111111-1111-4111-8111-111111111111",actorObjectId:"22222222-2222-4222-8222-222222222222"};
const context={params:Promise.resolve({appId:"app-1"})};
const request=(payload:BodyInit=JSON.stringify(body),headers:HeadersInit={})=>new Request("https://launch.example.edu/api/managed-apps/app-1/directory",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer signed",...headers},body:payload});
describe("managed app directory HTTP boundary",()=>{
  beforeEach(()=>{fixture.lookup.mockReset();fixture.lookup.mockResolvedValue({schemaVersion:1,appId:"app-1",tenantId:body.actorTenantId,kind:"user",users:[],groups:[],hasMore:false});});
  it("passes only the bearer and JSON payload and prevents response caching",async()=>{
    const response=await POST(request(),context);
    expect(response.status).toBe(200);expect(await response.json()).toMatchObject({schemaVersion:1,users:[]});
    expect(response.headers.get("cache-control")).toBe("no-store");expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(fixture.lookup.mock.calls[0]?.[0]).toEqual({appId:"app-1",authorization:"Bearer signed",body});
  });
  it.each(["text/plain","application/x-www-form-urlencoded"])("rejects %s",async type=>{
    const response=await POST(request(JSON.stringify(body),{"content-type":type}),context);expect(response.status).toBe(400);
  });
  it.each(["{broken",JSON.stringify({...body,query:"x".repeat(2100)})])("rejects malformed or oversized bytes",async payload=>{
    expect((await POST(request(payload),context)).status).toBe(400);expect(fixture.lookup.mock.calls).toHaveLength(0);
  });
  it("does not accept portal cookies as credentials",async()=>{
    fixture.lookup.mockRejectedValue(new DirectoryLookupError(401,"DIRECTORY_NOT_AUTHORIZED","Sign in"));
    const response=await POST(new Request("https://launch.example.edu/api/managed-apps/app-1/directory",{method:"POST",headers:{"content-type":"application/json",cookie:"authjs.session-token=portal"},body:JSON.stringify(body)}),context);
    expect(response.status).toBe(401);expect(fixture.lookup.mock.calls[0]?.[0].authorization).toBeNull();
  });
  it("returns safe throttling with Retry-After",async()=>{
    fixture.lookup.mockRejectedValue(new DirectoryLookupError(429,"DIRECTORY_RATE_LIMITED","Wait",23));
    const response=await POST(request(),context);expect(response.status).toBe(429);expect(response.headers.get("retry-after")).toBe("23");
    expect(await response.json()).toEqual({error:{code:"DIRECTORY_RATE_LIMITED",message:"Wait"}});
  });
  it("hides unknown exception details",async()=>{
    fixture.lookup.mockRejectedValue(new Error("SQL secret connection details"));
    const response=await POST(request(),context);expect(response.status).toBe(503);expect(await response.text()).not.toContain("SQL secret");
  });
});
