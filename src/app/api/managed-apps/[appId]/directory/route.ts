import { lookupManagedAppDirectory } from "@/features/app-directory/runtime";
import { DirectoryLookupError, directoryInvalid, directoryUnavailable } from "@/features/app-directory/errors";
import { withDirectoryDeadline } from "@/features/app-directory/deadline";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function readBody(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") throw directoryInvalid();
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length)>2048)) throw directoryInvalid();
  const reader = request.body?.getReader();
  if (!reader) throw directoryInvalid();
  try {
    return await withDirectoryDeadline(async signal => {
      const cancel = () => { void reader.cancel().catch(() => {}); };
      signal.addEventListener("abort",cancel,{once:true});
      try {
        const chunks:Uint8Array[]=[];let bytes=0;
        for (;;) {
          const next=await reader.read();
          if (signal.aborted) throw directoryUnavailable();
          if (next.done) break;
          bytes+=next.value.byteLength;
          if (bytes>2048) throw directoryInvalid();
          chunks.push(next.value);
        }
        try { return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks))); }
        catch { throw directoryInvalid(); }
      } finally { signal.removeEventListener("abort",cancel); }
    },3000);
  } finally { void reader.cancel().catch(() => {}); }
}
export async function POST(request:Request,context:{params:Promise<{appId:string}>}) {
  const headers:Record<string,string>={"Cache-Control":"no-store"};
  try {
    const body=await readBody(request);
    const {appId}=await context.params;
    const result=await lookupManagedAppDirectory({appId,authorization:request.headers.get("authorization"),body});
    return Response.json(result,{headers});
  } catch (error) {
    const safe=error instanceof DirectoryLookupError?error:directoryUnavailable();
    if (safe.retryAfter!==undefined) headers["Retry-After"]=String(Math.max(1,Math.ceil(safe.retryAfter)));
    return Response.json({error:{code:safe.code,message:safe.message}},{status:safe.status,headers});
  }
}
