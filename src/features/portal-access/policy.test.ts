import { describe, expect, it, vi } from "vitest";
import { decidePortalAccess } from "./policy";
const identity = { entraOid: "USER-1", email: "Person@Cedarville.edu" };
const policy = {
  enabled: true,
  allowedUserIds: ["user-1"],
  allowedGroupIds: ["group-1"],
};
describe("portal access policy", () => {
  it("allows an explicit immutable user without Graph even during an outage", async () => {
    const groups = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await decidePortalAccess(identity, policy, groups)).toEqual({
      allowed: true,
      reason: "user",
    });
    expect(groups).not.toHaveBeenCalled();
  });
  it("allows any matching direct or nested group, without requiring a user entry", async () => {
    expect(
      await decidePortalAccess(
        identity,
        { ...policy, allowedUserIds: [] },
        async () => ["other", "GROUP-1"],
      ),
    ).toEqual({ allowed: true, reason: "group" });
  });
  it("denies an empty policy and unrelated groups", async () => {
    const groups = vi.fn(async () => ["other"]);
    expect(
      (
        await decidePortalAccess(
          identity,
          { ...policy, allowedUserIds: [], allowedGroupIds: [] },
          groups,
        )
      ).allowed,
    ).toBe(false);
    expect(groups).not.toHaveBeenCalled();
    expect(
      await decidePortalAccess(
        identity,
        { ...policy, allowedUserIds: [] },
        groups,
      ),
    ).toEqual({ allowed: false, reason: "denied" });
  });
  it("fails closed with a distinct unavailable reason for group lookup failures", async () => {
    expect(
      await decidePortalAccess(
        identity,
        { ...policy, allowedUserIds: [] },
        async () => {
          throw new Error("token secret");
        },
      ),
    ).toEqual({ allowed: false, reason: "unavailable" });
  });
  it("requires a Cedarville identity even in unrestricted mode", async () => {
    const groups = vi.fn();
    for (const email of ["user@notcedarville.edu", "user@outside.edu", ""]) {
      expect(
        (
          await decidePortalAccess(
            { ...identity, email },
            { ...policy, enabled: false },
            groups,
          )
        ).allowed,
      ).toBe(false);
    }
    expect(
      (await decidePortalAccess({ ...identity, entraOid: "" }, policy, groups))
        .allowed,
    ).toBe(false);
    expect(
      await decidePortalAccess(identity, { ...policy, enabled: false }, groups),
    ).toEqual({ allowed: true, reason: "open" });
    expect(groups).not.toHaveBeenCalled();
  });
});
