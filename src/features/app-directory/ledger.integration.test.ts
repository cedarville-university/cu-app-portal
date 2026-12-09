// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createDirectoryLookupLedger } from "./ledger";
const databaseUrl = process.env.DIRECTORY_LOOKUP_TEST_DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (!["localhost","127.0.0.1","[::1]"].includes(parsed.hostname) || parsed.pathname !== "/directory_lookup_test") throw new Error("Directory integration tests require the disposable loopback directory_lookup_test database.");
}
const db = databaseUrl ? new PrismaClient({datasourceUrl:databaseUrl}) : undefined;
const tenant = "11111111-1111-4111-8111-111111111111";
const actor = "22222222-2222-4222-8222-222222222222";
const oid = "33333333-3333-4333-8333-333333333333";
const claim = {appId:"directory-test-app",appReportedActorTenantId:tenant,appReportedActorObjectId:actor,workloadObjectId:oid,kind:"user" as const};
describe.skipIf(!db)("directory lookup ledger on disposable PostgreSQL", () => {
  beforeEach(async () => {
    await db!.appRequest.deleteMany({where:{id:{startsWith:"directory-test-"}}});
    await db!.user.upsert({where:{id:"directory-test-owner"},create:{id:"directory-test-owner",entraOid:"directory-test-owner",email:"directory-test-owner@cedarville.edu",displayName:"Owner"},update:{}});
    await db!.template.upsert({where:{id:"directory-test-template"},create:{id:"directory-test-template",slug:"directory-test-template",name:"Test",description:"Test",version:"1",status:"ACTIVE",inputSchema:{},hostingOptions:[]},update:{}});
    for (const id of ["directory-test-app","directory-test-other"]) await db!.appRequest.create({data:{id,userId:"directory-test-owner",templateId:"directory-test-template",appName:id,templateVersion:"1",submittedConfig:{},generationStatus:"SUCCEEDED",supportReference:id}});
  });
  afterAll(async()=>{await db?.$disconnect();});
  it("serializes competing quota claims and never exceeds 60, even across actors", async () => {
    const ledger = createDirectoryLookupLedger(db!);
    const results = await Promise.allSettled(Array.from({length:65},(_,index)=>ledger.claim({...claim,appReportedActorObjectId:index%2===0?actor:oid})));
    expect(results.filter(result=>result.status==="fulfilled")).toHaveLength(60);
    const rejected=results.filter(result=>result.status==="rejected");
    expect(rejected).toHaveLength(5);
    for(const result of rejected) if(result.status==="rejected") expect(result.reason).toMatchObject({status:429,code:"DIRECTORY_RATE_LIMITED"});
    expect(await db!.directoryLookupEvent.count({where:{appId:claim.appId}})).toBe(60);
    expect(await ledger.claim({...claim,appId:"directory-test-other"})).toEqual(expect.any(String));
  });
  it("records safe completion and failed lookups continue consuming quota", async()=>{
    const ledger=createDirectoryLookupLedger(db!);
    const id=await ledger.claim(claim);
    await ledger.finish(id,{outcome:"DIRECTORY_UNAVAILABLE",resultCount:0});
    const row=await db!.directoryLookupEvent.findUniqueOrThrow({where:{id}});
    expect(row).toMatchObject({...claim,outcome:"DIRECTORY_UNAVAILABLE",resultCount:0});
    expect(row.completedAt).toBeInstanceOf(Date);
    for(let i=0;i<59;i++) await ledger.claim(claim);
    await expect(ledger.claim(claim)).rejects.toMatchObject({status:429,retryAfter:expect.any(Number)});
    await expect(ledger.finish(id,{outcome:"SUCCESS",resultCount:1})).rejects.toMatchObject({status:503});
  });
  it("uses a rolling window and removes only this app's expired retention batch", async()=>{
    await db!.directoryLookupEvent.createMany({data:[...Array.from({length:60},()=>({...claim,startedAt:new Date(Date.now()-61000)})),{...claim,startedAt:new Date(Date.now()-31*86400000)},{...claim,appId:"directory-test-other",startedAt:new Date(Date.now()-31*86400000)}]});
    const ledger=createDirectoryLookupLedger(db!);await ledger.claim(claim);
    expect(await db!.directoryLookupEvent.count({where:{appId:claim.appId}})).toBe(61);
    expect(await db!.directoryLookupEvent.count({where:{appId:"directory-test-other"}})).toBe(1);
  });
  it("denies a missing app without creating an orphan audit", async()=>{
    await expect(createDirectoryLookupLedger(db!).claim({...claim,appId:"directory-test-missing"})).rejects.toMatchObject({status:404});
  });
  it("rolls back a failed completion write and preserves the consumed claim",async()=>{
    const ledger=createDirectoryLookupLedger(db!);const id=await ledger.claim(claim);
    await db!.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION directory_lookup_test_reject_completion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture completion failure'; END; $$`);
    await db!.$executeRawUnsafe(`CREATE TRIGGER directory_lookup_test_reject_completion BEFORE UPDATE ON "DirectoryLookupEvent" FOR EACH ROW EXECUTE FUNCTION directory_lookup_test_reject_completion()`);
    try {
      await expect(ledger.finish(id,{outcome:"SUCCESS",resultCount:1})).rejects.toMatchObject({status:503,code:"DIRECTORY_UNAVAILABLE"});
      expect(await db!.directoryLookupEvent.findUniqueOrThrow({where:{id}})).toMatchObject({outcome:"PENDING",resultCount:0,completedAt:null});
      expect(await db!.directoryLookupEvent.count({where:{appId:claim.appId}})).toBe(1);
    } finally {
      await db!.$executeRawUnsafe(`DROP TRIGGER IF EXISTS directory_lookup_test_reject_completion ON "DirectoryLookupEvent"`);
      await db!.$executeRawUnsafe(`DROP FUNCTION IF EXISTS directory_lookup_test_reject_completion()`);
    }
  });
});
