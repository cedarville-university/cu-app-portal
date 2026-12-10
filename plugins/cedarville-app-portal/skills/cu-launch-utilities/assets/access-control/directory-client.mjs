/** Server-only CU Launch directory client. Verify the app-local administrator before lookup. */
export const TENANT_ID = "81c32413-015d-4ba8-a93b-e1c28e355738";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;
const EMAIL = /^(?!\.)(?![^@]*\.\.)[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}(?<!\.)@cedarville\.edu$/i;
const MAX_BYTES = 65_536;
const DEADLINE_MS = 20_000;
const MESSAGES = {
  DIRECTORY_INVALID_CONFIGURATION: "Directory lookup is not configured. Ask the app owner to repair its CU Launch publishing setup.",
  DIRECTORY_INVALID_INPUT: "Enter an exact Cedarville email address or a group name prefix of 2 to 100 characters.",
  DIRECTORY_NOT_AUTHORIZED: "Directory lookup is not authorized. Ask the app owner to check its runtime identity and CU Launch setup.",
  DIRECTORY_NOT_FOUND: "This app is unavailable for directory lookup. Ask the app owner to check its CU Launch setup.",
  DIRECTORY_CONFLICT: "More than one directory account matches. Ask IT to resolve the account ambiguity before trying again.",
  DIRECTORY_RATE_LIMITED: "Too many directory lookups. Wait before trying again.",
  DIRECTORY_INVALID_RESPONSE: "The directory returned an invalid response. Try again or contact the app owner.",
  DIRECTORY_UNAVAILABLE: "Directory lookup is temporarily unavailable. Try again or contact the app owner.",
};
export class DirectoryLookupError extends Error {
  constructor(status, code, retryAfterSeconds) {
    const safeCode = Object.hasOwn(MESSAGES, code) ? code : "DIRECTORY_UNAVAILABLE";
    super(MESSAGES[safeCode]);
    this.name = "DirectoryLookupError";
    this.status = status;
    this.code = safeCode;
    if (Number.isInteger(retryAfterSeconds) && retryAfterSeconds >= 1) this.retryAfterSeconds = Math.min(300, retryAfterSeconds);
  }
}
const fail = (status, code, retry) => new DirectoryLookupError(status, code, retry);
const uuid = value => typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const keys = (value, expected) => object(value) && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
const label = (value, limit) => typeof value === "string" && value.length >= 1 && value.length <= limit && value.trim().length > 0 && !CONTROL.test(value);
function configuration(url, audience, appId, tenantId) {
  try {
    const destination = new URL(url);
    if (typeof url !== "string" || url.length > 2048 || destination.protocol !== "https:" ||
        destination.username || destination.password || /[?#]/.test(url) || destination.href !== url ||
        typeof appId !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(appId) ||
        destination.pathname !== `/api/managed-apps/${appId}/directory` || !uuid(tenantId) || !uuid(audience) ||
        ["00000003-0000-0000-c000-000000000000", "00000002-0000-0000-c000-000000000000"].includes(audience.toLowerCase())) throw Error();
  } catch { throw fail(503, "DIRECTORY_INVALID_CONFIGURATION"); }
}
function request(raw, tenantId) {
  const invalid = () => fail(400, "DIRECTORY_INVALID_INPUT");
  if (!keys(raw, ["kind", "query", "actorTenantId", "actorObjectId"]) || !uuid(raw.actorTenantId) || !uuid(raw.actorObjectId) || typeof raw.query !== "string") throw invalid();
  if (uuid(raw.actorTenantId) !== tenantId) throw fail(403, "DIRECTORY_NOT_AUTHORIZED");
  const query = raw.query.trim();
  if (CONTROL.test(raw.query) || !(raw.kind === "user" ? query.length <= 254 && EMAIL.test(query) : raw.kind === "group" && query.length >= 2 && query.length <= 100)) throw invalid();
  return { kind: raw.kind, query, actorTenantId: tenantId, actorObjectId: uuid(raw.actorObjectId) };
}
function response(raw, appId, tenantId, kind) {
  const invalid = () => fail(503, "DIRECTORY_INVALID_RESPONSE");
  if (!keys(raw, ["schemaVersion", "appId", "tenantId", "kind", "users", "groups", "hasMore"]) ||
      raw.schemaVersion !== 1 || raw.appId !== appId || uuid(raw.tenantId) !== tenantId || raw.kind !== kind ||
      typeof raw.hasMore !== "boolean" || !Array.isArray(raw.users) || !Array.isArray(raw.groups) ||
      raw.users.length > (kind === "user" ? 1 : 0) || raw.groups.length > (kind === "group" ? 25 : 0) || (kind === "user" && raw.hasMore)) throw invalid();
  const seen = new Set();
  const records = (items, isUser) => items.map(item => {
    if (!keys(item, isUser ? ["objectId", "name", "email"] : ["objectId", "name"]) || !uuid(item.objectId) || !label(item.name, 256) ||
        (isUser && (!label(item.email, 254) || !EMAIL.test(item.email))) || seen.has(uuid(item.objectId))) throw invalid();
    const objectId = uuid(item.objectId); seen.add(objectId);
    return isUser ? { objectId, name: item.name, email: item.email } : { objectId, name: item.name };
  });
  return { schemaVersion: 1, appId, tenantId, kind, users: records(raw.users, true), groups: records(raw.groups, false), hasMore: raw.hasMore };
}
function retryAfter(value) {
  if (typeof value !== "string") return undefined;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(300, Math.ceil(seconds)) : undefined;
}
function httpError(res) {
  const codes = { 401: "DIRECTORY_NOT_AUTHORIZED", 403: "DIRECTORY_NOT_AUTHORIZED", 404: "DIRECTORY_NOT_FOUND", 409: "DIRECTORY_CONFLICT", 429: "DIRECTORY_RATE_LIMITED", 503: "DIRECTORY_UNAVAILABLE" };
  const status = Object.hasOwn(codes, res.status) ? res.status : 503;
  return fail(status, codes[status] ?? "DIRECTORY_UNAVAILABLE", [429, 503].includes(status) ? retryAfter(res.headers.get("retry-after")) : undefined);
}
async function readJson(res, signal) {
  if (!res.body) throw fail(503, "DIRECTORY_INVALID_RESPONSE");
  const reader = res.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const chunks = []; let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw fail(503, "DIRECTORY_UNAVAILABLE");
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) { cancel(); throw fail(503, "DIRECTORY_INVALID_RESPONSE"); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw fail(503, "DIRECTORY_INVALID_RESPONSE"); }
  } finally { signal.removeEventListener("abort", cancel); reader.releaseLock(); }
}
export function createDirectoryLookupClient({ url, audience, appId, tenantId = TENANT_ID, fetchImpl = globalThis.fetch, getToken } = {}) {
  if (typeof window !== "undefined" || typeof fetchImpl !== "function" || (getToken !== undefined && typeof getToken !== "function")) throw fail(503, "DIRECTORY_INVALID_CONFIGURATION");
  configuration(url, audience, appId, tenantId);
  tenantId = uuid(tenantId);
  const scope = `api://${audience.toLowerCase()}/.default`;
  let credential;
  return {
    async lookup(raw) {
      const payload = request(raw, tenantId);
      const controller = new AbortController(); let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => { reject(fail(503, "DIRECTORY_UNAVAILABLE")); controller.abort(); }, DEADLINE_MS); });
      const work = async () => {
        let token;
        if (getToken) token = await getToken(scope);
        else {
          // ManagedIdentityCredential deliberately excludes developer, CLI and environment credentials.
          const { ManagedIdentityCredential } = await import("@azure/identity");
          if (controller.signal.aborted) throw fail(503, "DIRECTORY_UNAVAILABLE");
          credential ??= new ManagedIdentityCredential();
          token = (await credential.getToken(scope, { abortSignal: controller.signal }))?.token;
        }
        if (controller.signal.aborted) throw fail(503, "DIRECTORY_UNAVAILABLE");
        if (typeof token !== "string" || !/^[\x21-\x7e]{1,32768}$/.test(token)) throw fail(503, "DIRECTORY_UNAVAILABLE");
        const res = await fetchImpl(url, { method: "POST", redirect: "error", cache: "no-store", credentials: "omit", signal: controller.signal,
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(payload) });
        if (controller.signal.aborted) { void res.body?.cancel().catch(() => {}); throw fail(503, "DIRECTORY_UNAVAILABLE"); }
        if (res.redirected || (res.url && res.url !== url)) { void res.body?.cancel().catch(() => {}); throw fail(503, "DIRECTORY_INVALID_RESPONSE"); }
        if (res.status !== 200) { void res.body?.cancel().catch(() => {}); throw httpError(res); }
        return response(await readJson(res, controller.signal), appId, tenantId, payload.kind);
      };
      try { return await Promise.race([work(), timeout]); }
      catch (error) { if (error instanceof DirectoryLookupError) throw error; throw fail(503, "DIRECTORY_UNAVAILABLE"); }
      finally { clearTimeout(timer); }
    },
  };
}
