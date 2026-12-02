import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimLaunchAliasAction } from "./actions";
import { prisma } from "@/lib/db";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { userHasAdminRole } from "@/features/app-requests/access";

vi.mock("@/lib/db", () => ({ prisma: { appRequest: { findFirst: vi.fn() }, appLaunchAlias: { create: vi.fn(), findUnique: vi.fn() } } }));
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
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("LAUNCH_SHARE_BASE_URL", "https://www.cedarville.edu/launch");
  vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("owner-123");
  vi.mocked(userHasAdminRole).mockResolvedValue(false);
  vi.mocked(prisma.appRequest.findFirst).mockResolvedValue(app as never);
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

  it("does not change an existing alias, even if the display name changed", async () => {
    vi.mocked(prisma.appRequest.findFirst).mockResolvedValue({ ...app, launchAlias: { alias: "original-name" } } as never);
    expect((await claim("new-name")).error).toBeTruthy();
    expect((await claim("original-name")).shareUrl).toBe("https://www.cedarville.edu/launch/original-name");
    expect(prisma.appLaunchAlias.create).not.toHaveBeenCalled();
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
