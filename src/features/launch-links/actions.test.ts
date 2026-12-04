import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimLaunchAliasAction } from "./actions";
import { prisma } from "@/lib/db";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { userHasAdminRole } from "@/features/app-requests/access";
import { revalidatePath } from "next/cache";
import { recordAuditEvent } from "@/lib/audit";

vi.mock("@/lib/db", () => ({ prisma: { appRequest: { findFirst: vi.fn() }, appLaunchAlias: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() } } }));
vi.mock("@/features/app-requests/current-user", () => ({ getCurrentUserIdOrNull: vi.fn() }));
vi.mock("@/features/app-requests/access", () => ({ userHasAdminRole: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn() }));

const app = {
  publishStatus: "SUCCEEDED", lastPublishedAt: new Date(),
  azureWebAppName: "room-reservations-123", azureDefaultHostName: null,
  template: { slug: "web-app" }, launchAlias: null,
};
function claim(alias: string) {
  const form = new FormData();
  form.set("alias", alias);
  return claimLaunchAliasAction("app-123", { error: null }, form);
}
function change(alias: string, currentAlias = "original-name", confirmed = true) {
  const form = new FormData();
  form.set("alias", alias);
  form.set("currentAlias", currentAlias);
  if (confirmed) form.set("confirmChange", "on");
  return claimLaunchAliasAction("app-123", { error: null }, form);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("LAUNCH_SHARE_BASE_URL", "https://www.cedarville.edu/launch");
  vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("owner-123");
  vi.mocked(userHasAdminRole).mockResolvedValue(false);
  vi.mocked(prisma.appRequest.findFirst).mockResolvedValue(app as never);
  vi.mocked(prisma.appLaunchAlias.updateMany).mockResolvedValue({ count: 1 });
});
afterEach(() => vi.unstubAllEnvs());

describe("claim share link", () => {
  it("claims a normalized alias for an owned app", async () => {
    const result = await claim(" Room-Reservations ");
    expect(result).toEqual({ error: null, alias: "room-reservations", shareUrl: "https://www.cedarville.edu/launch/room-reservations" });
    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "app-123", userId: "owner-123" } }));
    expect(prisma.appLaunchAlias.create).toHaveBeenCalledWith({ data: { alias: "room-reservations", appRequestId: "app-123" } });
  });

  it("denies unauthenticated users and apps outside owner scope", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue(null);
    expect((await claim("room-reservations")).error).toBeTruthy();
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.appRequest.findFirst).mockResolvedValue(null);
    expect((await claim("room-reservations")).error).toBeTruthy();
    expect(prisma.appLaunchAlias.create).not.toHaveBeenCalled();
    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "app-123", userId: "collaborator-123" } }));
  });

  it("lets an administrator claim a link for another owner's app", async () => {
    vi.mocked(userHasAdminRole).mockResolvedValue(true);
    expect((await claim("room-reservations")).error).toBeNull();
    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "app-123" } }));
  });

  it("returns the existing link without a write when its normalized alias is unchanged", async () => {
    vi.mocked(prisma.appRequest.findFirst).mockResolvedValue({ ...app, launchAlias: { alias: "original-name" } } as never);
    expect((await claim(" ORIGINAL-NAME ")).shareUrl).toBe("https://www.cedarville.edu/launch/original-name");
    expect(prisma.appLaunchAlias.create).not.toHaveBeenCalled();
    expect(prisma.appLaunchAlias.updateMany).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it("reports collisions including retired aliases without exposing their owner", async () => {
    vi.mocked(prisma.appLaunchAlias.create).mockRejectedValue({ code: "P2002" });
    vi.mocked(prisma.appLaunchAlias.findUnique).mockResolvedValue(null);
    const result = await claim("room-reservations");
    expect(result.error).toMatch(/already reserved/i);
    expect(result.shareUrl).toBeUndefined();
  });

  it("recovers a concurrent claim of the same alias by this app", async () => {
    vi.mocked(prisma.appLaunchAlias.create).mockRejectedValue({ code: "P2002" });
    vi.mocked(prisma.appLaunchAlias.findUnique).mockResolvedValue({ alias: "room-reservations" } as never);
    expect((await claim("room-reservations")).error).toBeNull();
  });

  it("rejects invalid aliases and apps without a valid published browser deployment", async () => {
    expect((await claim("../evil")).error).toBeTruthy();
    for (const override of [{ publishStatus: "DELETED" }, { publishStatus: "FAILED", lastPublishedAt: null }, { template: { slug: "mcp-server" } }, { azureDefaultHostName: "evil.example" }]) {
      vi.mocked(prisma.appRequest.findFirst).mockResolvedValue({ ...app, ...override } as never);
      expect((await claim("room-reservations")).error).toBeTruthy();
    }
    expect(prisma.appLaunchAlias.create).not.toHaveBeenCalled();
  });
});

describe("change share link", () => {
  beforeEach(() => {
    vi.mocked(prisma.appRequest.findFirst).mockResolvedValue({ ...app, launchAlias: { alias: "original-name" } } as never);
  });

  it.each([false, true])("lets an authorized owner/admin replace the alias (admin: %s)", async isAdmin => {
    vi.mocked(userHasAdminRole).mockResolvedValue(isAdmin);
    expect(await change(" New-Name ")).toEqual({ error: null, alias: "new-name", shareUrl: "https://www.cedarville.edu/launch/new-name" });
    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: isAdmin ? { id: "app-123" } : { id: "app-123", userId: "owner-123" } }));
    expect(prisma.appLaunchAlias.updateMany).toHaveBeenCalledWith({ where: { appRequestId: "app-123", alias: "original-name", ...(!isAdmin ? { appRequest: { userId: "owner-123" } } : {}) }, data: { alias: "new-name" } });
    expect(prisma.appLaunchAlias.create).not.toHaveBeenCalled();
    expect(recordAuditEvent).toHaveBeenCalledWith("APP_LAUNCH_ALIAS_CHANGED", { requestId: "app-123", oldAlias: "original-name", newAlias: "new-name", actorUserId: "owner-123" });
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith("/download/app-123");
  });

  it("requires acknowledgement that the old link will break", async () => {
    expect((await change("new-name", "original-name", false)).error).toMatch(/old.*link.*stop working/i);
    expect(prisma.appLaunchAlias.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a stale form before overwriting another session's alias", async () => {
    expect((await change("new-name", "older-name")).error).toMatch(/changed.*refresh/i);
    expect(prisma.appLaunchAlias.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a concurrent alias change while saving", async () => {
    vi.mocked(prisma.appLaunchAlias.updateMany).mockResolvedValue({ count: 0 });
    expect((await change("new-name")).error).toMatch(/changed.*refresh/i);
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it("reports a reserved replacement without claiming a second alias", async () => {
    vi.mocked(prisma.appLaunchAlias.updateMany).mockRejectedValue({ code: "P2002" });
    expect((await change("taken-name")).error).toMatch(/already reserved/i);
    expect(prisma.appLaunchAlias.create).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it("denies collaborators and invalid replacement aliases", async () => {
    expect((await change("../unsafe")).error).toBeTruthy();
    vi.mocked(prisma.appRequest.findFirst).mockResolvedValue(null);
    expect((await change("new-name")).error).toMatch(/owner|administrator/i);
    expect(prisma.appLaunchAlias.updateMany).not.toHaveBeenCalled();
  });
});
