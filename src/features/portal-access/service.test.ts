import { beforeEach, describe, expect, it, vi } from "vitest";
const groups = vi.hoisted(() => vi.fn());
vi.mock("@/features/directory/runtime", () => ({
  getPortalDirectory: () => ({ getUserGroupIds: groups }),
}));
import { checkPortalAccess, type AccessStore } from "./service";
const identity = { entraOid: "OID", email: "person@cedarville.edu" };
const store = {
  portalAccessPolicy: { findUnique: vi.fn() },
  portalAllowedUser: { findUnique: vi.fn() },
  portalAllowedGroup: { findMany: vi.fn() },
};
const check = () =>
  checkPortalAccess(identity, store as unknown as AccessStore);
beforeEach(() => {
  vi.resetAllMocks();
  store.portalAccessPolicy.findUnique.mockResolvedValue({ enabled: true });
  store.portalAllowedUser.findUnique.mockResolvedValue(null);
  store.portalAllowedGroup.findMany.mockResolvedValue([{ groupId: "group" }]);
  groups.mockResolvedValue(["group"]);
});
describe("current portal policy service", () => {
  it("fails closed when the singleton is missing or the database fails", async () => {
    store.portalAccessPolicy.findUnique.mockResolvedValue(null);
    expect(await check()).toEqual({ allowed: false, reason: "unavailable" });
    store.portalAccessPolicy.findUnique.mockRejectedValue(
      new Error("database"),
    );
    expect((await check()).allowed).toBe(false);
  });
  it("checks current allowances each request instead of caching a previous allow decision", async () => {
    store.portalAllowedUser.findUnique.mockResolvedValueOnce({
      entraOid: "oid",
    });
    expect((await check()).reason).toBe("user");
    store.portalAllowedGroup.findMany.mockResolvedValue([]);
    expect((await check()).allowed).toBe(false);
    expect(groups).not.toHaveBeenCalled();
  });
  it("group access does not create an individual allowance", async () => {
    expect((await check()).reason).toBe("group");
    expect(Object.keys(store.portalAllowedUser)).toEqual(["findUnique"]);
  });
});
