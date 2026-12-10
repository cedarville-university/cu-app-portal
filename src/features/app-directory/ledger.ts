import type { PrismaClient, Prisma } from "@prisma/client";
import type { DirectoryLedger } from "./service";
import { DirectoryLookupError, directoryUnavailable } from "./errors";
type Database=Pick<PrismaClient,"$transaction">;
const options={maxWait:2000,timeout:3000};
async function limits(tx:Prisma.TransactionClient) {
  await tx.$executeRaw`SET LOCAL statement_timeout = '2000ms'`;
  await tx.$executeRaw`SET LOCAL lock_timeout = '1500ms'`;
}
async function safe<T>(work:()=>Promise<T>):Promise<T> {
  try{return await work();}catch(error){if(error instanceof DirectoryLookupError)throw error;throw directoryUnavailable();}
}
export function createDirectoryLookupLedger(db:Database):DirectoryLedger {
  return {
    claim:input=>safe(()=>db.$transaction(async tx=>{
      await limits(tx);
      // All kinds and all app-reported actors share the same durable per-app lock.
      const apps=await tx.$queryRaw<Array<{id:string}>>`SELECT "id" FROM "AppRequest" WHERE "id" = ${input.appId} FOR UPDATE`;
      if(!apps.length)throw new DirectoryLookupError(404,"DIRECTORY_NOT_FOUND","This app is unavailable for directory lookup.");
      // Take wall-clock time after acquiring the lock; worker clocks never decide the window.
      const [clock]=await tx.$queryRaw<Array<{now:Date}>>`SELECT clock_timestamp() AS "now"`;
      if(!clock?.now)throw directoryUnavailable();
      const since=new Date(clock.now.getTime()-60000);
      const retention=new Date(clock.now.getTime()-30*86400000);
      // Retention is 30 days. Bound cleanup work to 500 expired rows for this app per claim.
      await tx.$executeRaw`DELETE FROM "DirectoryLookupEvent" WHERE "id" IN
        (SELECT "id" FROM "DirectoryLookupEvent" WHERE "appId" = ${input.appId} AND "startedAt" < ${retention} ORDER BY "startedAt" ASC LIMIT 500)`;
      const recent=await tx.directoryLookupEvent.findMany({where:{appId:input.appId,startedAt:{gt:since}},select:{startedAt:true},orderBy:{startedAt:"asc"},take:60});
      if(recent.length>=60)throw new DirectoryLookupError(429,"DIRECTORY_RATE_LIMITED","Too many directory lookups. Wait before trying again.",Math.max(1,Math.ceil((recent[0].startedAt.getTime()+60000-clock.now.getTime())/1000)));
      const event=await tx.directoryLookupEvent.create({data:{...input,startedAt:clock.now},select:{id:true}});
      return event.id;
    },options)),
    finish:(id,result)=>safe(()=>db.$transaction(async tx=>{
      await limits(tx);
      const completed=await tx.directoryLookupEvent.updateMany({where:{id,outcome:"PENDING"},data:{outcome:result.outcome,resultCount:result.resultCount,completedAt:new Date()}});
      if(completed.count!==1)throw directoryUnavailable();
    },options)),
  };
}
