// Server-side only. Identity MUST come from the app's validated Entra session.
import { TENANT_ID } from "./audiences.mjs";
export { TENANT_ID, AUDIENCES } from "./audiences.mjs";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export class AccessError extends Error {
  constructor(status, code, message) { super(message); this.name = "AccessError"; this.status = status; this.code = code; }
}
const unavailable = () => new AccessError(503, "ACCESS_UNAVAILABLE", "Access control is temporarily unavailable.");
const invalid = () => new AccessError(400, "INVALID_POLICY", "Supply a valid access policy with at least one administrator.");
const forbidden = () => new AccessError(403, "ACCESS_DENIED", "Access denied.");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = value => typeof value === "string" && value.length === 36 && uuid.test(value) ? value.toLowerCase() : null;

export function validatePolicy(raw) {
  const keys = ["schemaVersion", "tenantId", "allowedUsers", "allowedGroups", "administrators"];
  if (!object(raw) || Object.keys(raw).length !== keys.length || keys.some(k => !Object.hasOwn(raw, k)) ||
      raw.schemaVersion !== 1 || id(raw.tenantId) !== TENANT_ID) throw invalid();
  const policy = { schemaVersion: 1, tenantId: TENANT_ID };
  for (const key of keys.slice(2)) {
    if (!Array.isArray(raw[key]) || raw[key].length > 1000 || raw[key].some(value => !id(value))) throw invalid();
    policy[key] = [...new Set(raw[key].map(id))];
  }
  if (!policy.administrators.length) throw invalid();
  return policy;
}

function principal(identity) {
  if (!object(identity) || !id(identity.tenantId) || !id(identity.objectId)) {
    throw new AccessError(401, "SIGN_IN_REQUIRED", "Sign in with your Cedarville account.");
  }
  const result = { tenantId: id(identity.tenantId), objectId: id(identity.objectId) };
  if (result.tenantId !== TENANT_ID) throw forbidden();
  return result;
}
function stored(raw) {
  try {
    if (!object(raw) || !Number.isSafeInteger(raw.revision) || raw.revision < 1) throw invalid();
    return { revision: raw.revision, policy: validatePolicy(raw.policy) };
  } catch { throw unavailable(); }
}
async function safe(work) {
  try { return await work(); } catch (error) { if (error instanceof AccessError) throw error; throw unavailable(); }
}
function administrator(snapshot, actor) {
  if (!snapshot.policy.administrators.includes(actor.objectId)) throw forbidden();
}

export async function requireAccess(store, identity, loadGroupIds) {
  const actor = principal(identity);
  return safe(async () => {
    const current = stored(await store.read());
    if (current.policy.administrators.includes(actor.objectId)) return { reason: "administrator" };
    if (current.policy.allowedUsers.includes(actor.objectId)) return { reason: "user" };
    if (!current.policy.allowedGroups.length) throw forbidden();
    let groups;
    try {
      groups = await loadGroupIds();
      if (!Array.isArray(groups) || groups.some(group => !id(group))) throw unavailable();
    } catch (error) { if (error instanceof AccessError && error.status === 401) throw error; throw unavailable(); }
    if (groups.some(group => current.policy.allowedGroups.includes(id(group)))) return { reason: "group" };
    throw forbidden();
  });
}

export async function readAccessPolicy(store, identity) {
  const actor = principal(identity);
  return safe(async () => {
    const current = stored(await store.read());
    administrator(current, actor);
    return current;
  });
}

/** store.transaction must hold one database transaction/row lock through audit. */
export async function updateAccessPolicy(store, identity, expectedRevision, candidate) {
  const actor = principal(identity);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw invalid();
  return safe(() => store.transaction(async tx => {
    // Re-authorize under the same lock as the write: a revoked admin cannot save.
    const current = stored(await tx.readForUpdate());
    administrator(current, actor);
    if (current.revision !== expectedRevision) throw new AccessError(409, "POLICY_CONFLICT", "Access changed. Reload and review before saving.");
    const policy = validatePolicy(candidate);
    if (!policy.administrators.includes(actor.objectId)) throw new AccessError(400, "ADMIN_LOCKOUT", "Another administrator must remove your administrator access.");
    const next = { revision: current.revision + 1, policy };
    if (!Number.isSafeInteger(next.revision) || !await tx.write(next, current.revision)) {
      throw new AccessError(409, "POLICY_CONFLICT", "Access changed. Reload and review before saving.");
    }
    await tx.audit({ event: "access-policy.updated", actor, revision: next.revision,
      before: current.policy, after: policy, occurredAt: new Date().toISOString() });
    return next;
  }));
}
