import { randomBytes } from "node:crypto";

const PATH = "/api/cu-launch/diagnostics/database";
const CONSUME = "https://launch.cedarville.edu/api/cu-launch/diagnostics/consume";
const KEYS = ["appId", "issuedAt", "mode", "nonce", "operationId", "protocol"];
async function jsonBounded(response, limit = 2048) {
  const reader = response.body?.getReader(); if (!reader) throw new Error("Denied");
  let size = 0; const chunks = [];
  let timer;
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => { void reader.cancel().catch(() => {}); reject(new Error("Denied")); }, 5000); });
  try { for (;;) { const next = await Promise.race([reader.read(), deadline]); if (next.done) break; size += next.value.length; if (size > limit) throw new Error("Denied"); chunks.push(next.value); } }
  finally { clearTimeout(timer); void reader.cancel().catch(() => {}); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function valid(body, appId) {
  return body && Object.keys(body).sort().join() === KEYS.join() && body.protocol === "v1" && body.appId === appId
    && /^[0-9a-f-]{36}$/i.test(body.operationId) && /^[a-f0-9]{64}$/.test(body.nonce)
    && ["CONNECTIVITY", "SYNTHETIC_PERSISTENCE"].includes(body.mode) && Number.isSafeInteger(body.issuedAt)
    && body.issuedAt <= Date.now() + 5000 && Date.now() - body.issuedAt <= 60000;
}
function failure(error) {
  const code = error?.meta?.code ?? error?.code;
  return code === "42P01" ? "MIGRATION_REQUIRED" : code === "42501" ? "WRITE_DENIED" : "UNKNOWN";
}
export function createDatabaseProbeHandler({ connect, capability: artifactCapability, env = process.env, fetch: fetchImpl = fetch }) {
  return async function POST(request) {
    const denied = () => Response.json({ error: "Denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
    let body;
    try {
      if (request.method !== "POST" || new URL(request.url).pathname !== PATH || request.headers.get("content-type")?.split(";")[0] !== "application/json") return denied();
      const capability = request.headers.get("x-cu-launch-capability");
      if (!capability || !/^[A-Za-z0-9_-]{43}$/.test(capability) || !env.CU_LAUNCH_APP_ID) return denied();
      body = await jsonBounded(request);
      if (!valid(body, env.CU_LAUNCH_APP_ID)) return denied();
      if (!artifactCapability || artifactCapability.protocol !== "v1" || artifactCapability.path !== PATH || typeof artifactCapability.syntheticPersistence !== "boolean"
        || body.mode === "SYNTHETIC_PERSISTENCE" && !artifactCapability.syntheticPersistence)
        return Response.json({ error: "UNSUPPORTED" }, { status: 409, headers: { "Cache-Control": "no-store" } });
      const response = await fetchImpl(CONSUME, { method: "POST", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json", "x-cu-launch-capability": capability }, body: JSON.stringify(body) });
      if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== "application/json") { await response.body?.cancel(); return denied(); }
      const accepted = await jsonBounded(response);
      if (!valid(accepted, env.CU_LAUNCH_APP_ID) || KEYS.some(key => accepted[key] !== body[key])) return denied();
    } catch { return denied(); }
    const deploymentId = env.WEBSITE_DEPLOYMENT_ID;
    const result = { ...body, connectivity: "UNKNOWN", write: "NOT_REQUESTED", independentRead: "NOT_REQUESTED", cleanup: "NOT_REQUESTED",
      applicationWorkflows: "UNVERIFIED", runtimeDeploymentId: typeof deploymentId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(deploymentId) ? deploymentId : null };
    const reply = () => Response.json(result, { headers: { "Cache-Control": "no-store" } });
    if (!env.DATABASE_URL || env.DATABASE_URL.startsWith("@Microsoft.KeyVault(")) { result.connectivity = "NOT_CONFIGURED"; return reply(); }
    const query = async (command, args = []) => { const connection = await connect(env.DATABASE_URL); try { return await connection.query(command, args); } finally { await connection.close(); } };
    try { await query("PING"); result.connectivity = "PASSED"; } catch { return reply(); }
    if (body.mode === "CONNECTIVITY") return reply();
    const value = randomBytes(32).toString("hex");
    try { await query("INSERT", [body.operationId, value]); result.write = "PASSED"; }
    catch (error) { result.write = failure(error); }
    if (result.write === "PASSED") {
      try { const rows = await query("READ", [body.operationId]); result.independentRead = rows.length === 1 && rows[0].value === value ? "PASSED" : "FAILED"; }
      catch { result.independentRead = "UNKNOWN"; }
    }
    // Also try exact-row cleanup after an uncertain insert response.
    try { await query("DELETE", [body.operationId]); result.cleanup = "PASSED"; }
    catch { result.cleanup = "FAILED"; }
    return reply();
  };
}

// A separate opt-in maintenance routine for interrupted probes; never run for CONNECTIVITY.
export async function cleanupExpiredDiagnostics(connect, databaseUrl) {
  const connection = await connect(databaseUrl);
  try { await connection.query("EXPIRED"); } finally { await connection.close(); }
}
