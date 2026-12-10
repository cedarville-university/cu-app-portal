// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { createAppDirectoryRuntime, createRuntimeIdentityReader } from "./runtime";
const tenant="11111111-1111-4111-8111-111111111111",audience="22222222-2222-4222-8222-222222222222",oid="33333333-3333-4333-8333-333333333333",actor="44444444-4444-4444-8444-444444444444";
const env={PORTAL_DIRECTORY_LOOKUP_ENABLED:"true",PORTAL_DIRECTORY_LOOKUP_AUDIENCE:audience,PORTAL_APP_URL:"https://launch.example.edu",AZURE_PUBLISH_TENANT_ID:tenant,ENTRA_DIRECTORY_TENANT_ID:tenant,AZURE_PUBLISH_SUBSCRIPTION_ID:oid,AZURE_PUBLISH_RESOURCE_GROUP:"rg-current"};
const config={tenantId:tenant,audience,portalOrigin:"https://launch.example.edu",issuer:`https://login.microsoftonline.com/${tenant}/v2.0`,subscriptionId:oid,resourceGroup:"rg-current"};
const body={kind:"user",query:"person@cedarville.edu",actorTenantId:tenant,actorObjectId:actor};
let keys:Awaited<ReturnType<typeof generateKeyPair>>;
beforeAll(async()=>{keys=await generateKeyPair("RS256");});
async function authorization(){return `Bearer ${await new SignJWT({tid:tenant,oid,azp:actor,idtyp:"app",ver:"2.0"}).setProtectedHeader({alg:"RS256"}).setSubject(oid).setIssuer(config.issuer).setAudience(audience).setExpirationTime("5m").setNotBefore("0s").sign(keys.privateKey)}`;}
describe("directory runtime provider boundaries",()=>{
  it("runs signed workload binding through read-only ARM before querying Graph",async()=>{
    const requests:Array<{url:string;options?:RequestInit}>=[];
    const completed:unknown[]=[];
    const runtime=createAppDirectoryRuntime({env,jwks:keys.publicKey,loadApp:async()=>({azureResourceGroup:"rg-recorded",azureWebAppName:"web-recorded",lastPublishedAt:new Date(),submittedConfig:{entraLogin:true},template:{slug:"web-app"}}),
      credential:{getToken:async(scope)=>{expect(scope).toBe("https://management.azure.com/.default");return {token:"arm-only-token",expiresOnTimestamp:Date.now()+60000};}},
      fetchImpl:async(input,options)=>{requests.push({url:String(input),options});return Response.json({identity:{type:"SystemAssigned",principalId:oid,tenantId:tenant}});},
      directory:{findEligibleUserByEmail:async()=>({entraOid:actor,email:"person@cedarville.edu",displayName:"Person",aliases:[]}),searchGroups:async()=>[]},
      ledger:{claim:async()=>"event",finish:async(_id,result)=>{completed.push(result);}},
    });
    const result=await runtime.lookup({appId:"app-1",authorization:await authorization(),body});
    expect(result.users).toEqual([{objectId:actor,name:"Person",email:"person@cedarville.edu"}]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({url:`https://management.azure.com/subscriptions/${oid}/resourceGroups/rg-recorded/providers/Microsoft.Web/sites/web-recorded?api-version=2025-03-01`,options:{method:"GET",redirect:"error",cache:"no-store",headers:{Authorization:"Bearer arm-only-token"}}});
    expect(completed).toEqual([{outcome:"SUCCESS",resultCount:1}]);
  });
  it("never touches providers while globally disabled",async()=>{
    const runtime=createAppDirectoryRuntime({env:{},credential:{getToken:async()=>{throw new Error("unexpected identity request");}},fetchImpl:async()=>{throw new Error("unexpected fetch");}});
    await expect(runtime.lookup({appId:"app-1",authorization:null,body})).rejects.toMatchObject({status:503,code:"DIRECTORY_UNAVAILABLE"});
  });
  it.each([302,401,403,500])("denies ARM response %s",async status=>{
    const read=createRuntimeIdentityReader(config,{tokenProvider:async()=>"token",fetchImpl:async()=>new Response(null,{status,headers:{location:"https://foreign.example"}})});
    await expect(read({resourceGroup:"rg-apps",name:"web-app"},new AbortController().signal)).rejects.toMatchObject({status:503});
  });
  it("treats missing ARM resources as unavailable identity",async()=>{
    const read=createRuntimeIdentityReader(config,{tokenProvider:async()=>"token",fetchImpl:async()=>new Response(null,{status:404})});
    expect(await read({resourceGroup:"rg-apps",name:"web-app"},new AbortController().signal)).toBeNull();
  });
  it("rejects malformed ARM identity evidence",async()=>{
    const read=createRuntimeIdentityReader(config,{tokenProvider:async()=>"token",fetchImpl:async()=>Response.json({identity:{principalId:oid,type:"SystemAssigned",tenantId:1}})});
    await expect(read({resourceGroup:"rg-apps",name:"web-app"},new AbortController().signal)).rejects.toMatchObject({status:503});
  });
});
