import { beforeEach, describe, expect, it, vi } from "vitest";
import { renameAppAction } from "./rename-action";
import { prisma } from "@/lib/db";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";

vi.mock("@/lib/db", () => ({ prisma: {
  $transaction: vi.fn(), userRole: { findFirst: vi.fn() },
  appRequest: { findFirst: vi.fn(), updateMany: vi.fn() }, auditLog: { create: vi.fn() },
} }));
vi.mock("@/features/app-requests/current-user", () => ({ getCurrentUserIdOrNull: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

function rename(name: string) {
  const form = new FormData(); form.set("appName", name);
  return renameAppAction("app-123", { error: null, savedName: null }, form);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("owner-123");
  vi.mocked(prisma.$transaction).mockImplementation(async execute => execute(prisma as never));
  vi.mocked(prisma.userRole.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.appRequest.findFirst)
    .mockResolvedValueOnce({ id: "app-123", appName: "Old Name" } as never)
    .mockResolvedValue(null);
  vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 1 });
});

describe("rename app", () => {
  it("updates only the display label/key and audits old and new names in the transaction", async () => {
    expect(await rename(" New Display Name ")).toEqual({ error: null, savedName: "New Display Name" });
    expect(prisma.appRequest.findFirst).toHaveBeenNthCalledWith(1, { where: { id: "app-123", userId: "owner-123" }, select: { id: true, appName: true } });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({ where: { id: "app-123", appName: "Old Name", userId: "owner-123" }, data: { appName: "New Display Name", appNameKey: "new display name" } });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: { event: "APP_DISPLAY_NAME_CHANGED", details: { requestId: "app-123", actorUserId: "owner-123", appName: "New Display Name", oldName: "Old Name", newName: "New Display Name" } } });
  });

  it("rejects unauthenticated users and users without ownership", async () => {
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue(null);
    expect((await rename("New Name")).error).toBeTruthy();
    vi.mocked(getCurrentUserIdOrNull).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.appRequest.findFirst).mockReset().mockResolvedValue(null);
    expect((await rename("New Name")).error).toBeTruthy();
    expect(prisma.appRequest.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("lets administrators rename an app owned by someone else", async () => {
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({ id: "admin-role" } as never);
    expect((await rename("New Name")).error).toBeNull();
    expect(prisma.appRequest.findFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { id: "app-123" } }));
  });

  it("handles legacy-name collisions and unique-constraint races", async () => {
    vi.mocked(prisma.appRequest.findFirst).mockResolvedValueOnce({ id: "other-app" } as never);
    expect((await rename("Old Name")).savedName).toBe("Old Name");
    vi.mocked(prisma.appRequest.findFirst).mockReset()
      .mockResolvedValueOnce({ id: "app-123", appName: "Old Name" } as never)
      .mockResolvedValueOnce({ id: "legacy-app" } as never);
    expect((await rename("Taken Name")).error).toMatch(/already in use/i);
    expect(prisma.appRequest.updateMany).not.toHaveBeenCalled();
    vi.mocked(prisma.appRequest.findFirst).mockReset()
      .mockResolvedValueOnce({ id: "app-123", appName: "Old Name" } as never).mockResolvedValue(null);
    vi.mocked(prisma.appRequest.updateMany).mockRejectedValue({ code: "P2002" });
    expect((await rename("Concurrent Name")).error).toMatch(/already in use/i);
  });

  it("rejects blank, excessive, control-only, and punctuation-only names", async () => {
    for (const name of [" ", "x".repeat(101), "Bad\nName", "Bad\u0085Name", "Bad\u2028Name", "Bad\u2029Name", "!!!"]) {
      expect((await rename(name)).error).toBeTruthy();
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("does not record a stale old name when another rename wins", async () => {
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 0 });
    expect((await rename("New Name")).error).toMatch(/changed/i);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it("accepts a case-only change and human-readable Unicode display names", async () => {
    expect((await rename("old name")).savedName).toBe("old name");
    vi.mocked(prisma.appRequest.findFirst).mockReset()
      .mockResolvedValueOnce({ id: "app-123", appName: "old name" } as never).mockResolvedValue(null);
    expect((await rename("Équipe — Planning")).savedName).toBe("Équipe — Planning");
  });
});
