// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const assets = resolve("plugins/cedarville-app-portal/skills/cu-launch-utilities/assets/access-control");
const tenant = "81c32413-015d-4ba8-a93b-e1c28e355738";
const admin = "11111111-1111-1111-1111-111111111111";
const user = "22222222-2222-2222-2222-222222222222";
const otherAdmin = "33333333-3333-3333-3333-333333333333";
const employee = "8226eecd-aa94-4b2a-ba1b-9f5dc735b230";
const principal = (objectId = user) => ({ tenantId: tenant, objectId });
const policy = (patch = {}) => ({ schemaVersion: 1, tenantId: tenant, allowedUsers: [], allowedGroups: [], administrators: [admin], ...patch });
const snapshot = (patch = {}) => ({ revision: 1, policy: policy(patch) });
async function engine() { return import(/* @vite-ignore */ pathToFileURL(resolve(assets, "access-control.mjs")).href); }

// Serialized transactions with rollback model the storage adapter's required contract.
function store(initial: unknown = snapshot(), failAudit = false) {
  let state: any = structuredClone(initial);
  let tail = Promise.resolve();
  const events: any[] = [];
  return {
    events, read: async () => structuredClone(state),
    transaction: async (work: (tx: any) => Promise<unknown>) => {
      const previous = tail; let release!: () => void;
      tail = new Promise<void>(resolve => { release = resolve; }); await previous;
      const before = structuredClone(state); const count = events.length;
      try {
        return await work({ readForUpdate: async () => structuredClone(state),
          write: async (next: any, revision: number) => { if (state.revision !== revision) return false; state = structuredClone(next); return true; },
          audit: async (event: any) => { if (failAudit) throw new Error("database credentials must not leak"); events.push(event); },
        });
      } catch (error) { state = before; events.length = count; throw error; }
      finally { release(); }
    },
  };
}

describe("packaged access-control policy service", () => {
  it("resolves each built-in name to its verified group, including Employees separately from Staff/Faculty", async () => {
    const { AUDIENCES } = await engine();
    expect(AUDIENCES.map((x: any) => [x.alias, x.id])).toEqual([
      ["auth_employee", employee], ["auth_staff", "428f4827-0bac-492b-b44d-b31b4b41a3ce"],
      ["auth_faculty", "b9c12b77-70ae-48d1-b65e-5514e2b38743"], ["auth_student", "88b3b49d-74c8-4a9e-8aa3-c04543f085b4"],
    ]);
  });
  it.each([null, {}, { email: "admin@cedarville.edu" }, { tenantId: tenant, objectId: "bad" }])("denies unverified/malformed identity %s", async identity => {
    const { requireAccess } = await engine();
    await expect(requireAccess(store(), identity, async () => [])).rejects.toMatchObject({ status: 401 });
  });
  it("denies a matching object ID from another tenant and ignores spoofed email/admin fields", async () => {
    const { requireAccess } = await engine();
    await expect(requireAccess(store(), { tenantId: otherAdmin, objectId: admin }, async () => [])).rejects.toMatchObject({ status: 403 });
    await expect(requireAccess(store(), { ...principal(), email: "admin@cedarville.edu", admin: true }, async () => [])).rejects.toMatchObject({ status: 403 });
  });
  it("admits explicit users and administrators without depending on Graph", async () => {
    const { requireAccess } = await engine();
    const unavailable = async () => { throw new Error("must not call Graph"); };
    await expect(requireAccess(store({ revision: 1, policy: policy({ allowedUsers: [user] }) }), principal(), unavailable)).resolves.toMatchObject({ reason: "user" });
    await expect(requireAccess(store(), principal(admin), unavailable)).resolves.toMatchObject({ reason: "administrator" });
  });
  it("admits membership in any selected group and denies nonmembers", async () => {
    const { requireAccess } = await engine();
    const data = store(snapshot({ allowedGroups: [employee, otherAdmin] }));
    await expect(requireAccess(data, principal(), async () => [employee.toUpperCase()])).resolves.toMatchObject({ reason: "group" });
    await expect(requireAccess(data, principal(), async () => [])).rejects.toMatchObject({ status: 403 });
  });
  it.each([null, { revision: 0, policy: policy() }, snapshot({ administrators: [] }), snapshot({ allowedUsers: ["user@cedarville.edu"] }), snapshot({ schemaVersion: 2 })])("fails closed for invalid stored policy %s", async value => {
    const { requireAccess } = await engine();
    await expect(requireAccess(store(value), principal(admin), async () => [])).rejects.toMatchObject({ status: 503 });
  });
  it("does not reuse a grant after the database policy changes", async () => {
    const { requireAccess, updateAccessPolicy } = await engine();
    const data = store(snapshot({ allowedUsers: [user] }));
    await requireAccess(data, principal(), async () => []);
    await updateAccessPolicy(data, principal(admin), 1, policy());
    await expect(requireAccess(data, principal(), async () => [])).rejects.toMatchObject({ status: 403 });
  });
  it.each([async () => { throw new Error("secret token"); }, async () => ["bad-id"], async () => null])("denies when required group verification fails", async load => {
    const { requireAccess } = await engine();
    await expect(requireAccess(store(snapshot({ allowedGroups: [employee] })), principal(), load)).rejects.toMatchObject({ status: 503, code: "ACCESS_UNAVAILABLE" });
  });
  it("keeps group membership separate from administrator privileges", async () => {
    const { readAccessPolicy, updateAccessPolicy } = await engine();
    const data = store(snapshot({ allowedGroups: [employee] }));
    await expect(readAccessPolicy(data, principal())).rejects.toMatchObject({ status: 403 });
    await expect(updateAccessPolicy(data, principal(), 1, policy({ administrators: [user] }))).rejects.toMatchObject({ status: 403 });
  });
  it("preserves a recognized expired-session error from the group adapter", async () => {
    const { requireAccess, AccessError } = await engine();
    await expect(requireAccess(store(snapshot({ allowedGroups: [employee] })), principal(), async () => { throw new AccessError(401, "SIGN_IN_REQUIRED", "Sign in again."); })).rejects.toMatchObject({ status: 401 });
  });
  it("audits one revision atomically and rejects stale edits", async () => {
    const { updateAccessPolicy } = await engine(); const data = store();
    await expect(updateAccessPolicy(data, principal(admin), 1, policy({ allowedUsers: [user] }))).resolves.toMatchObject({ revision: 2 });
    expect(data.events).toHaveLength(1);
    expect(data.events[0]).toMatchObject({ actor: principal(admin), revision: 2, before: policy(), after: policy({ allowedUsers: [user] }) });
    await expect(updateAccessPolicy(data, principal(admin), 1, policy())).rejects.toMatchObject({ status: 409 });
    expect(data.events).toHaveLength(1);
  });
  it("rolls back policy when the audit write fails and hides database details", async () => {
    const { updateAccessPolicy } = await engine(); const data = store(snapshot(), true);
    await expect(updateAccessPolicy(data, principal(admin), 1, policy({ allowedUsers: [user] }))).rejects.toMatchObject({ status: 503, message: "Access control is temporarily unavailable." });
    expect(await data.read()).toEqual(snapshot());
  });
  it("protects last/current administrators, tenant binding and strict policy input", async () => {
    const { updateAccessPolicy } = await engine();
    for (const candidate of [policy({ administrators: [] }), policy({ administrators: [otherAdmin] }), policy({ tenantId: user }), policy({ allowedGroups: ["auth_staff"] }), { ...policy(), bypass: true }]) {
      await expect(updateAccessPolicy(store(), principal(admin), 1, candidate)).rejects.toMatchObject({ status: 400 });
    }
  });
  it("serializes conflicting administrator removals and rechecks a revoked administrator", async () => {
    const { updateAccessPolicy } = await engine();
    const data = store(snapshot({ administrators: [admin, otherAdmin] }));
    const results = await Promise.allSettled([
      updateAccessPolicy(data, principal(admin), 1, policy()),
      updateAccessPolicy(data, principal(otherAdmin), 1, policy({ administrators: [otherAdmin] })),
    ]);
    expect(results.filter(x => x.status === "fulfilled")).toHaveLength(1);
    expect((await data.read()).policy.administrators).toEqual([admin]);
    await expect(updateAccessPolicy(data, principal(otherAdmin), 2, policy({ administrators: [otherAdmin] }))).rejects.toMatchObject({ status: 403 });
  });
  it("executes the Python service's equivalent authorization and transaction checks without third-party packages", () => {
    const output = execFileSync("python3", ["src/features/portal-mcp/fixtures/access_control_checks.py", assets], { encoding: "utf8" });
    expect(output).toContain("OK: access control Python");
  });
});
