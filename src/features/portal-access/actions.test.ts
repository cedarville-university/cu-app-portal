import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  apply: vi.fn(),
  audit: vi.fn(),
  revalidate: vi.fn(),
}));
vi.mock("@/features/admin/roles", () => ({ requireAdminUserId: mocks.admin }));
vi.mock("./management", () => ({ applyPortalAccessChange: mocks.apply }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: mocks.audit }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
import { managePortalAccessAction } from "./actions";
const form = (data: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.admin.mockResolvedValue("admin");
  mocks.apply.mockResolvedValue({
    message: "Saved.",
    event: "PORTAL_ACCESS_USER_ADDED",
    details: { entraOid: "id" },
  });
});
describe("access management server action", () => {
  it("requires admin access before any directory or policy operation", async () => {
    mocks.admin.mockRejectedValue(new Error("not admin"));
    expect(
      (
        await managePortalAccessAction(
          {},
          form({ intent: "add-user", email: "person@cedarville.edu" }),
        )
      ).error,
    ).toBeTruthy();
    expect(mocks.apply).not.toHaveBeenCalled();
  });
  it("requires explicit confirmation for enabling or pausing", async () => {
    for (const intent of ["enable", "pause"])
      expect(
        (await managePortalAccessAction({}, form({ intent }))).error,
      ).toMatch(/confirm/i);
    expect(mocks.apply).not.toHaveBeenCalled();
  });
  it("rejects outside addresses and invalid group IDs", async () => {
    expect(
      (
        await managePortalAccessAction(
          {},
          form({ intent: "add-user", email: "outside@example.org" }),
        )
      ).error,
    ).toBeTruthy();
    expect(
      (
        await managePortalAccessAction(
          {},
          form({ intent: "add-group", groupId: "bad" }),
        )
      ).error,
    ).toBeTruthy();
    expect(mocks.apply).not.toHaveBeenCalled();
  });
  it("saves through the shared transaction service, audits identity and refreshes the admin page", async () => {
    expect(
      await managePortalAccessAction(
        {},
        form({ intent: "add-user", email: "Person@Cedarville.edu" }),
      ),
    ).toEqual({ message: "Saved." });
    expect(mocks.apply).toHaveBeenCalledWith("admin", {
      type: "add-user",
      email: "person@cedarville.edu",
    });
    expect(mocks.audit).toHaveBeenCalledWith("PORTAL_ACCESS_USER_ADDED", {
      actorUserId: "admin",
      entraOid: "id",
    });
    expect(mocks.revalidate).toHaveBeenCalledWith("/admin/access");
  });
  it("never echoes provider bodies into error feedback", async () => {
    mocks.apply.mockRejectedValue(new Error("secret-token-provider-body"));
    const state = await managePortalAccessAction(
      {},
      form({ intent: "enable", confirm: "yes" }),
    );
    expect(state.error).toBeTruthy();
    expect(state.error).not.toContain("secret");
  });
});
