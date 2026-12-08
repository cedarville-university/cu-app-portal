// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
const fixtures = vi.hoisted(() => ({
  db: undefined as PrismaClient | undefined,
  memberships: new Map<string, string[]>(),
  actor: "admin-a",
  membershipWait: undefined as undefined | (() => Promise<void>),
}));
const databaseUrl = process.env.PORTAL_ACCESS_TEST_DATABASE_URL;
if (databaseUrl) {
  const url = new URL(databaseUrl);
  if (
    !["127.0.0.1", "localhost"].includes(url.hostname) ||
    url.pathname !== "/portal_access_test"
  )
    throw new Error(
      "Integration tests require the disposable local portal_access_test database.",
    );
  fixtures.db = new PrismaClient({ datasourceUrl: databaseUrl });
}
vi.mock("@/lib/db", () => ({
  get prisma() {
    return fixtures.db;
  },
}));
vi.mock("@/features/directory/runtime", () => ({
  getPortalDirectory: () => ({
    getUserGroupIds: async (id: string) => {
      await fixtures.membershipWait?.();
      return fixtures.memberships.get(id) ?? [];
    },
    getUserMembershipEvidence: async (id: string) => {
      await fixtures.membershipWait?.();
      return {
        entraOid: id.toLowerCase(),
        groupIds: fixtures.memberships.get(id) ?? [],
        expiresAt: performance.now() + 240000,
      };
    },
    getGroup: async (id: string) => ({
      id,
      displayName: "Verified directory name",
    }),
    findEligibleUserByEmail: async (email: string) => ({
      entraOid: "dddddddd-1111-2222-3333-444444444444",
      email,
      displayName: "New Coworker",
    }),
  }),
}));
vi.mock("@/features/admin/roles", () => ({
  requireAdminUserId: async () => fixtures.actor,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn() }));
import { applyPortalAccessChange } from "./management";
import { withPortalAdmission } from "./transactions";
import { checkPortalAccess } from "./service";
import { removeAdminRoleAction } from "@/features/admin/actions";
const adminOid = "aaaaaaaa-1111-2222-3333-444444444444";
const otherOid = "bbbbbbbb-1111-2222-3333-444444444444";
const newOid = "cccccccc-1111-2222-3333-444444444444";
const groupId = "eeeeeeee-1111-2222-3333-444444444444";
const newcomer = {
  entraOid: newOid,
  email: "new@cedarville.edu",
  displayName: "New",
};
const db = () => fixtures.db!;
async function user(id: string, entraOid: string, admin = false) {
  return db().user.create({
    data: {
      id,
      entraOid,
      email: `${id}@cedarville.edu`,
      displayName: id,
      ...(admin ? { roles: { create: { role: "ADMIN" } } } : {}),
    },
  });
}
describe.skipIf(!databaseUrl)("portal access on disposable PostgreSQL", () => {
  beforeEach(async () => {
    fixtures.membershipWait = undefined;
    fixtures.memberships.clear();
    fixtures.actor = "admin-a";
    await db().auditLog.deleteMany();
    await db().userRole.deleteMany();
    await db().portalAllowedUser.deleteMany();
    await db().portalAllowedGroup.deleteMany();
    await db().user.deleteMany();
    await db().portalAccessPolicy.update({
      where: { id: "portal" },
      data: { enabled: false, firstActivatedAt: null, revision: 0 },
    });
    await user("admin-a", adminOid, true);
  });
  afterAll(async () => {
    await fixtures.db?.$disconnect();
  });
  it("starts in review mode and preserves every existing user, including null sign-in records", async () => {
    await user("plugin-only", otherOid);
    expect((await checkPortalAccess(newcomer)).reason).toBe("open");
    await applyPortalAccessChange("admin-a", { type: "enable" });
    expect(await db().portalAllowedUser.count()).toBe(2);
    expect(
      await db().portalAllowedUser.findUnique({
        where: { entraOid: otherOid },
      }),
    ).toMatchObject({ source: "preserved" });
    expect((await checkPortalAccess(newcomer)).allowed).toBe(false);
  });
  it("never re-adds removed users on repeated enable or pause/reactivation", async () => {
    await user("existing", otherOid);
    await applyPortalAccessChange("admin-a", { type: "enable" });
    await applyPortalAccessChange("admin-a", {
      type: "remove-user",
      entraOid: otherOid,
    });
    await applyPortalAccessChange("admin-a", { type: "enable" });
    await applyPortalAccessChange("admin-a", { type: "pause" });
    await user("arrived-while-paused", newOid);
    await applyPortalAccessChange("admin-a", { type: "enable" });
    expect(await db().portalAllowedUser.count()).toBe(1);
  });
  it("retains an unrestricted admission that overlaps activation in the preservation snapshot", async () => {
    let release!: () => void;
    let entered!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const admission = withPortalAdmission(newcomer, async (tx) => {
      entered();
      await paused;
      return tx.user.create({ data: newcomer });
    });
    await ready;
    const activation = applyPortalAccessChange("admin-a", { type: "enable" });
    release();
    await Promise.all([admission, activation]);
    expect(
      await db().portalAllowedUser.findUnique({ where: { entraOid: newOid } }),
    ).not.toBeNull();
    await expect(
      withPortalAdmission({ ...newcomer, entraOid: otherOid }, async (tx) =>
        tx.user.create({
          data: {
            ...newcomer,
            entraOid: otherOid,
            email: "other@cedarville.edu",
          },
        }),
      ),
    ).rejects.toMatchObject({ reason: "denied" });
  });
  it("keeps group-only users dependent on groups, with no automatic individual grant", async () => {
    await applyPortalAccessChange("admin-a", { type: "enable" });
    await applyPortalAccessChange("admin-a", { type: "add-group", groupId });
    fixtures.memberships.set(newOid, [groupId]);
    await withPortalAdmission(newcomer, (tx) =>
      tx.user.create({ data: newcomer }),
    );
    expect(
      await db().portalAllowedUser.findUnique({ where: { entraOid: newOid } }),
    ).toBeNull();
    fixtures.memberships.clear();
    expect((await checkPortalAccess(newcomer)).allowed).toBe(false);
  });
  it("re-resolves selected groups and preapproves user object IDs before first sign-in", async () => {
    await applyPortalAccessChange("admin-a", { type: "add-group", groupId });
    expect(
      await db().portalAllowedGroup.findUnique({ where: { groupId } }),
    ).toMatchObject({ displayName: "Verified directory name" });
    await applyPortalAccessChange("admin-a", {
      type: "add-user",
      email: "coworker@cedarville.edu",
    });
    expect(await db().user.count()).toBe(1);
    await applyPortalAccessChange("admin-a", { type: "enable" });
    expect(
      (
        await checkPortalAccess({
          entraOid: "dddddddd-1111-2222-3333-444444444444",
          email: "renamed@cedarville.edu",
        })
      ).reason,
    ).toBe("user");
  });
  it("rejects removal of the last explicitly allowed admin and rolls back", async () => {
    await applyPortalAccessChange("admin-a", { type: "enable" });
    await expect(
      applyPortalAccessChange("admin-a", {
        type: "remove-user",
        entraOid: adminOid,
      }),
    ).rejects.toThrow(/At least one admin/);
    expect(await db().portalAllowedUser.count()).toBe(1);
  });
  it("serializes simultaneous access removals so one explicitly allowed admin survives", async () => {
    await user("admin-b", otherOid, true);
    await applyPortalAccessChange("admin-a", { type: "enable" });
    const results = await Promise.allSettled([
      applyPortalAccessChange("admin-a", {
        type: "remove-user",
        entraOid: adminOid,
      }),
      applyPortalAccessChange("admin-a", {
        type: "remove-user",
        entraOid: otherOid,
      }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(await db().portalAllowedUser.count()).toBe(1);
  });
  it("shares its lock with admin-role removal to prevent simultaneous lockout", async () => {
    await user("admin-b", otherOid, true);
    await applyPortalAccessChange("admin-a", { type: "enable" });
    const results = await Promise.allSettled([
      removeAdminRoleAction("admin-a"),
      applyPortalAccessChange("admin-a", {
        type: "remove-user",
        entraOid: otherOid,
      }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const roles = await db().userRole.findMany({ include: { user: true } });
    const grants = await db().portalAllowedUser.findMany();
    expect(
      roles.some((role) =>
        grants.some((grant) => grant.entraOid === role.user.entraOid),
      ),
    ).toBe(true);
  });
  it("reauthorizes admins inside the lock even when the caller has an old admin identity", async () => {
    await applyPortalAccessChange("admin-a", { type: "enable" });
    await user("non-admin", otherOid);
    await expect(
      applyPortalAccessChange("non-admin", { type: "pause" }),
    ).rejects.toThrow(/Administrator/);
    expect(
      (
        await db().portalAccessPolicy.findUniqueOrThrow({
          where: { id: "portal" },
        })
      ).enabled,
    ).toBe(true);
  });
  it("does not hold the policy lock while waiting for group evidence", async () => {
    await applyPortalAccessChange("admin-a", { type: "enable" });
    await applyPortalAccessChange("admin-a", { type: "add-group", groupId });
    let release!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    fixtures.membershipWait = async () => {
      entered();
      await waiting;
    };
    const admission = withPortalAdmission(
      newcomer,
      async () => "group-admission",
    );
    admission.catch(() => undefined);
    await ready;
    try {
      const pause = applyPortalAccessChange("admin-a", { type: "pause" });
      expect(
        await Promise.race([
          pause.then(() => true),
          new Promise((resolve) => setTimeout(() => resolve(false), 500)),
        ]),
      ).toBe(true);
      await pause;
    } finally {
      release();
      fixtures.membershipWait = undefined;
      await admission.catch(() => undefined);
    }
  });
  it("rolls back an access change if its required audit event cannot be saved", async () => {
    await applyPortalAccessChange("admin-a", { type: "enable" });
    await db().$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION access_test_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event = 'PORTAL_ACCESS_PAUSED' THEN RAISE EXCEPTION 'test audit failure'; END IF; RETURN NEW; END; $$`,
    );
    await db().$executeRawUnsafe(
      `CREATE TRIGGER access_test_audit_failure BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION access_test_reject_audit()`,
    );
    try {
      await expect(
        applyPortalAccessChange("admin-a", { type: "pause" }),
      ).rejects.toThrow();
      expect(
        (
          await db().portalAccessPolicy.findUniqueOrThrow({
            where: { id: "portal" },
          })
        ).enabled,
      ).toBe(true);
    } finally {
      await db().$executeRawUnsafe(
        `DROP TRIGGER access_test_audit_failure ON "AuditLog"`,
      );
      await db().$executeRawUnsafe(`DROP FUNCTION access_test_reject_audit()`);
    }
  });

  it("records the actor and committed policy revision in the same access transaction", async () => {
    await applyPortalAccessChange("admin-a", { type: "enable" });
    const events = await db().auditLog.findMany({
      where: { event: "PORTAL_ACCESS_ENABLED" },
    });
    expect(events).toHaveLength(1);
    expect(events[0].details).toMatchObject({
      actorUserId: "admin-a",
      username: "admin-a",
      firstActivation: true,
      policyRevision: 1,
    });
  });
});
