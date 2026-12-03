import { consumeDatabaseProbe } from "@/features/app-operations/probe-auth";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") throw new Error("Denied");
    const reader = request.body?.getReader();
    if (!reader) throw new Error("Denied");
    let length = 0; const chunks: Uint8Array[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { void reader.cancel().catch(() => {}); reject(new Error("Denied")); }, 5000); });
    try { for (;;) { const next = await Promise.race([reader.read(), deadline]); if (next.done) break; length += next.value.length; if (length > 2048) throw new Error("Denied"); chunks.push(next.value); } }
    finally { clearTimeout(timer); void reader.cancel().catch(() => {}); }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const result = await consumeDatabaseProbe(body, request.headers.get("x-cu-launch-capability"));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ error: "Denied" }, { status: 403, headers: { "Cache-Control": "no-store" } }); }
}
