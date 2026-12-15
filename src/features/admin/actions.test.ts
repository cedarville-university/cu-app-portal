import { AccessManagementError } from "@/features/portal-access/policy";
import { withAccessAdministration } from "@/features/portal-access/transactions";
vi.mock("@/features/portal-access/transactions", () => ({ withAccessAdministration: vi.fn() }));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { removeAppCollaborator } from "@/features/collaboration-invites/remove-collaborator";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import {
  changeAdminRoleAction,
  addAppCollaboratorAction,
  grantAdminRoleAction,
  reassignAppOwnerAction,
  removeAdminRoleAction,
  removeAppCollaboratorAction,
  updateUserGithubUsernameAction,
} from "./actions";
import { requireAdminUserId } from "./roles";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(),
}));

vi.mock("@/features/notifications/safe-notify", () => ({
  safeNotifyAppEvent: vi.fn(),
}));

vi.mock("@/features/collaboration-invites/remove-collaborator", () => ({
  removeAppCollaborator: vi.fn(),
}));

vi.mock("./roles", () => ({
  requireAdminUserId: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(async()=>[]),
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    userRole: {
      count: vi.fn(),
      findUnique: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    appRequest: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    appAccess: {
      upsert: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

const adminUserId = "admin-user";
const targetUserId = "target-user";
const appRequestId = "app-request-123";
const ownerUserId = "owner-user";
const supportReference = "SUP-123";

function mockUser(id = targetUserId) {
  vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
    id,
    entraOid: `${id}-oid`,
    email: `${id}@cedarville.edu`,
    displayName: id,
    githubUsername: null,
    lastLoginAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  });
}

function mockApp(userId = ownerUserId) {
  vi.mocked(prisma.appRequest.findUnique).mockResolvedValueOnce({
    id: appRequestId,
    userId,
    supportReference,
  } as Awaited<ReturnType<typeof prisma.appRequest.findUnique>>);
}

describe("admin actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(withAccessAdministration).mockImplementation(async (_actor, callback) => callback(prisma as never));
    vi.mocked(safeNotifyAppEvent).mockReset();
    vi.mocked(requireAdminUserId).mockResolvedValue(adminUserId);
    vi.mocked(prisma.$queryRaw).mockResolvedValue([]);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => {
      if (typeof callback !== "function") {
        throw new Error("Expected interactive transaction callback.");
      }

      return callback(prisma);
    });
  });

  it("returns an actionable role-removal safeguard instead of a masked server error", async () => {
    vi.mocked(withAccessAdministration).mockRejectedValueOnce(new AccessManagementError("At least one admin must remain explicitly allowed."));
    const form = new FormData(); form.set("userId", targetUserId); form.set("operation", "remove");
    expect(await changeAdminRoleAction({}, form)).toEqual({ error: "At least one admin must remain explicitly allowed." });
  });
  it("grantAdminRoleAction requires an admin, ensures the target user exists, upserts ADMIN role, records audit, and revalidates admin views", async () => {
    mockUser();

    await grantAdminRoleAction(targetUserId);

    expect(requireAdminUserId).toHaveBeenCalled();
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: targetUserId },
    });
    expect(prisma.userRole.upsert).toHaveBeenCalledWith({
      where: {
        userId_role: {
          userId: targetUserId,
          role: "ADMIN",
        },
      },
      update: {},
      create: {
        userId: targetUserId,
        role: "ADMIN",
      },
    });
    expect(recordAuditEvent).toHaveBeenCalledWith("ADMIN_ROLE_GRANTED", {
      actorUserId: adminUserId,
      targetUserId,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
  });

  it("grantAdminRoleAction throws when the target user does not exist", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null);

    await expect(grantAdminRoleAction(targetUserId)).rejects.toThrow(
      "User not found.",
    );

    expect(requireAdminUserId).toHaveBeenCalled();
    expect(prisma.userRole.upsert).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it("removeAdminRoleAction does not throw, delete, or audit when the target is not an admin", async () => {
    vi.mocked(prisma.userRole.findUnique).mockResolvedValueOnce(null);

    await removeAdminRoleAction(targetUserId);

    expect(requireAdminUserId).toHaveBeenCalled();
    expect(withAccessAdministration).toHaveBeenCalledWith(adminUserId, expect.any(Function));
    expect(prisma.userRole.findUnique).toHaveBeenCalledWith({
      where: {
        userId_role: {
          userId: targetUserId,
          role: "ADMIN",
        },
      },
    });
    expect(prisma.userRole.count).not.toHaveBeenCalled();
    expect(prisma.userRole.delete).not.toHaveBeenCalled();
    expect(prisma.userRole.deleteMany).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
  });

  it("removeAdminRoleAction requires an admin and blocks removing the last actual admin", async () => {
    vi.mocked(prisma.userRole.findUnique).mockResolvedValueOnce({
      id: "role-123",
      userId: targetUserId,
      role: "ADMIN",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    vi.mocked(prisma.userRole.count).mockResolvedValueOnce(1);

    await expect(removeAdminRoleAction(targetUserId)).rejects.toThrow(
      "At least one admin must remain.",
    );

    expect(requireAdminUserId).toHaveBeenCalled();
    expect(prisma.userRole.count).toHaveBeenCalledWith({
      where: { role: "ADMIN" },
    });
    expect(prisma.userRole.delete).not.toHaveBeenCalled();
    expect(prisma.userRole.deleteMany).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it("removeAdminRoleAction uses shared access administration, deletes ADMIN by compound key otherwise, records audit, and revalidates admin views", async () => {
    vi.mocked(prisma.userRole.findUnique).mockResolvedValueOnce({
      id: "role-123",
      userId: targetUserId,
      role: "ADMIN",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    vi.mocked(prisma.userRole.count).mockResolvedValueOnce(2);

    await removeAdminRoleAction(targetUserId);

    expect(requireAdminUserId).toHaveBeenCalled();
    expect(withAccessAdministration).toHaveBeenCalledWith(adminUserId, expect.any(Function));
    expect(prisma.userRole.findUnique).toHaveBeenCalledWith({
      where: {
        userId_role: {
          userId: targetUserId,
          role: "ADMIN",
        },
      },
    });
    expect(prisma.userRole.count).toHaveBeenCalledWith({
      where: { role: "ADMIN" },
    });
    expect(prisma.userRole.delete).toHaveBeenCalledWith({
      where: {
        userId_role: {
          userId: targetUserId,
          role: "ADMIN",
        },
      },
    });
    expect(prisma.userRole.deleteMany).not.toHaveBeenCalled();
    expect(recordAuditEvent).toHaveBeenCalledWith("ADMIN_ROLE_REMOVED", {
      actorUserId: adminUserId,
      targetUserId,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
  });

  it("addAppCollaboratorAction requires an admin, ensures user and app exist, upserts collaborator idempotently, records audit, and revalidates app views", async () => {
    mockUser();
    mockApp();

    await addAppCollaboratorAction(appRequestId, targetUserId);

    expect(requireAdminUserId).toHaveBeenCalled();
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: targetUserId },
    });
    expect(prisma.appRequest.findUnique).toHaveBeenCalledWith({
      where: { id: appRequestId },
    });
    expect(prisma.appAccess.upsert).toHaveBeenCalledWith({
      where: {
        appRequestId_userId: {
          appRequestId,
          userId: targetUserId,
        },
      },
      update: {},
      create: {
        appRequestId,
        userId: targetUserId,
      },
    });
    expect(recordAuditEvent).toHaveBeenCalledWith("APP_COLLABORATOR_ADDED", {
      actorUserId: adminUserId,
      appRequestId,
      supportReference,
      targetUserId,
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId,
      eventKey: "APP_SHARED",
      actorUserId: adminUserId,
      directRecipientUserIds: [targetUserId],
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith(`/download/${appRequestId}`);
  });

  it("addAppCollaboratorAction accepts a FormData userId for admin page forms", async () => {
    mockUser();
    mockApp();
    const formData = new FormData();
    formData.set("userId", targetUserId);

    await addAppCollaboratorAction(appRequestId, formData);

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: targetUserId },
    });
    expect(prisma.appAccess.upsert).toHaveBeenCalledWith({
      where: {
        appRequestId_userId: {
          appRequestId,
          userId: targetUserId,
        },
      },
      update: {},
      create: {
        appRequestId,
        userId: targetUserId,
      },
    });
  });

  it("addAppCollaboratorAction does not add AppAccess when the target is the owner", async () => {
    mockUser(ownerUserId);
    mockApp(ownerUserId);

    await addAppCollaboratorAction(appRequestId, ownerUserId);

    expect(prisma.appAccess.upsert).not.toHaveBeenCalled();
    expect(recordAuditEvent).toHaveBeenCalledWith("APP_COLLABORATOR_ADDED", {
      actorUserId: adminUserId,
      appRequestId,
      supportReference,
      targetUserId: ownerUserId,
    });
  });

  it("addAppCollaboratorAction throws when the app does not exist", async () => {
    mockUser();
    vi.mocked(prisma.appRequest.findUnique).mockResolvedValueOnce(null);

    await expect(
      addAppCollaboratorAction(appRequestId, targetUserId),
    ).rejects.toThrow("App request not found.");

    expect(prisma.appAccess.upsert).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it("removeAppCollaboratorAction requires an admin, delegates to shared remove service, and revalidates app views", async () => {
    vi.mocked(removeAppCollaborator).mockResolvedValue({
      removed: true,
      github: "skipped",
    });

    await removeAppCollaboratorAction(appRequestId, targetUserId);

    expect(requireAdminUserId).toHaveBeenCalled();
    expect(removeAppCollaborator).toHaveBeenCalledWith({
      appRequestId,
      targetUserId,
      actorUserId: adminUserId,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith(`/download/${appRequestId}`);
  });

  it("reassignAppOwnerAction requires an admin, ensures the new owner and app exist, transfers ownership, adjusts collaborator rows, records audit, and revalidates app views", async () => {
    const newOwnerUserId = "new-owner-user";
    mockUser(newOwnerUserId);
    mockApp(ownerUserId);

    await reassignAppOwnerAction(appRequestId, newOwnerUserId);

    expect(requireAdminUserId).toHaveBeenCalled();
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: newOwnerUserId },
    });
    expect(prisma.appRequest.findUnique).toHaveBeenCalledWith({
      where: { id: appRequestId },
    });
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: appRequestId },
      data: { userId: newOwnerUserId },
    });
    expect(prisma.appAccess.upsert).toHaveBeenCalledWith({
      where: {
        appRequestId_userId: {
          appRequestId,
          userId: ownerUserId,
        },
      },
      update: {},
      create: {
        appRequestId,
        userId: ownerUserId,
      },
    });
    expect(prisma.appAccess.deleteMany).toHaveBeenCalledWith({
      where: {
        appRequestId,
        userId: newOwnerUserId,
      },
    });
    expect(recordAuditEvent).toHaveBeenCalledWith("APP_OWNER_REASSIGNED", {
      actorUserId: adminUserId,
      appRequestId,
      supportReference,
      oldOwnerUserId: ownerUserId,
      newOwnerUserId,
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId,
      eventKey: "OWNER_REASSIGNED",
      actorUserId: adminUserId,
      directRecipientUserIds: [ownerUserId, newOwnerUserId],
    });
    expect(revalidatePath).toHaveBeenCalledWith("/admin");
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith(`/download/${appRequestId}`);
  });

  it("does not transfer an enrolled server while its Entra assignment belongs to the old owner",async()=>{
    mockUser("new-owner");
    mockApp(ownerUserId);
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{blocked:true}]);
    await expect(reassignAppOwnerAction(appRequestId,"new-owner")).rejects.toThrow(/Entra access/);
    expect(prisma.appRequest.update).not.toHaveBeenCalled();
  });

  it("reassignAppOwnerAction accepts a FormData userId for admin page forms", async () => {
    const newOwnerUserId = "new-owner-user";
    mockUser(newOwnerUserId);
    mockApp(ownerUserId);
    const formData = new FormData();
    formData.set("userId", newOwnerUserId);

    await reassignAppOwnerAction(appRequestId, formData);

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: newOwnerUserId },
    });
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: appRequestId },
      data: { userId: newOwnerUserId },
    });
  });

  describe("updateUserGithubUsernameAction", () => {
    it("updates the github username and records an audit event", async () => {
      vi.mocked(requireAdminUserId).mockResolvedValueOnce(adminUserId);
      mockUser();
      const formData = new FormData();
      formData.set("githubUsername", "octocat");

      await updateUserGithubUsernameAction(targetUserId, formData);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: targetUserId },
        data: { githubUsername: "octocat" },
      });
      expect(recordAuditEvent).toHaveBeenCalledWith("USER_PROFILE_UPDATED", {
        actorUserId: adminUserId,
        targetUserId,
        githubUsername: "octocat",
      });
      expect(revalidatePath).toHaveBeenCalledWith("/admin/users");
      expect(revalidatePath).toHaveBeenCalledWith(`/admin/users/${targetUserId}`);
    });

    it("clears the github username when the input is empty", async () => {
      vi.mocked(requireAdminUserId).mockResolvedValueOnce(adminUserId);
      mockUser();
      const formData = new FormData();
      formData.set("githubUsername", "   ");

      await updateUserGithubUsernameAction(targetUserId, formData);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: targetUserId },
        data: { githubUsername: null },
      });
    });

    it("rejects an invalid github username without saving", async () => {
      vi.mocked(requireAdminUserId).mockResolvedValueOnce(adminUserId);
      mockUser();
      const formData = new FormData();
      formData.set("githubUsername", "not a valid username!");

      await expect(
        updateUserGithubUsernameAction(targetUserId, formData),
      ).rejects.toThrow();
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it("requires the target user to exist", async () => {
      vi.mocked(requireAdminUserId).mockResolvedValueOnce(adminUserId);
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null);
      const formData = new FormData();
      formData.set("githubUsername", "octocat");

      await expect(
        updateUserGithubUsernameAction(targetUserId, formData),
      ).rejects.toThrow("User not found.");
    });
  });
});
