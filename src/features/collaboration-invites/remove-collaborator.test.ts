// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { revokeManagedRepositoryAccess } from "@/features/repositories/access";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { removeAppCollaborator, retryGitHubRemoval } from "./remove-collaborator";

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: (callback: (tx: unknown) => unknown) => callback(prisma),
    appRequest: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
    auditLog: { findFirst: vi.fn() },
    appAccess: { deleteMany: vi.fn() },
    user: { findUnique: vi.fn() },
    repositoryAccessGrant: {
      findMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(),
}));

vi.mock("@/features/notifications/safe-notify", () => ({
  safeNotifyAppEvent: vi.fn(),
}));

vi.mock("@/features/repositories/access", () => ({
  revokeManagedRepositoryAccess: vi.fn(),
  parseRepositoryAccessActorUsername: vi.fn(() => "casey-dev"),
}));

const appRequestId = "app-1";
const ownerUserId = "owner-1";
const targetUserId = "collab-1";
const actorUserId = "owner-1";
const supportReference = "SUP-1";

function mockApp(overrides: Record<string, unknown> = {}) {
  vi.mocked(prisma.appRequest.findUnique).mockResolvedValue({
    id: appRequestId,
    userId: ownerUserId,
    supportReference,
    repositoryAccessNote: "GitHub access is ready for @casey-dev.",
    repositoryStatus: "READY",
    repositoryOwner: "cedarville-it",
    repositoryName: "campus-dashboard",
    ...overrides,
  } as Awaited<ReturnType<typeof prisma.appRequest.findUnique>>);
}

describe("removeAppCollaborator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.appAccess.deleteMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: "casey-dev",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(prisma.appRequest.findUniqueOrThrow).mockResolvedValue({
      userId: ownerUserId, repositoryStatus: "READY", repositoryOwner: "cedarville-it", repositoryName: "campus-dashboard",
    } as never);
    vi.mocked(prisma.repositoryAccessGrant.findUniqueOrThrow).mockResolvedValue({ githubUsername: "casey-dev", actorUserId: targetUserId } as never);
    vi.mocked(prisma.repositoryAccessGrant.create).mockResolvedValue({ id: "grant-1" } as never);
    vi.mocked(prisma.repositoryAccessGrant.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.repositoryAccessGrant.findMany).mockResolvedValue([]);
    vi.mocked(prisma.repositoryAccessGrant.update).mockResolvedValue({} as never);
    vi.mocked(revokeManagedRepositoryAccess).mockResolvedValue(undefined);
  });

  it("deletes AppAccess, revokes GitHub, audits, and notifies when a row existed", async () => {
    mockApp();

    await expect(
      removeAppCollaborator({ appRequestId, targetUserId, actorUserId }),
    ).resolves.toEqual({ removed: true, github: "revoked" });

    expect(prisma.appAccess.deleteMany).toHaveBeenCalledWith({
      where: { appRequestId, userId: targetUserId },
    });
    expect(vi.mocked(prisma.appAccess.deleteMany).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.repositoryAccessGrant.findMany).mock.invocationCallOrder[0],
    );
    expect(revokeManagedRepositoryAccess).toHaveBeenCalledWith({
      owner: "cedarville-it",
      repositoryName: "campus-dashboard",
      githubUsername: "casey-dev",
    });
    expect(recordAuditEvent).toHaveBeenCalledWith("APP_COLLABORATOR_REMOVED", {
      actorUserId,
      appRequestId,
      supportReference,
      targetUserId,
      github: "revoked",
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId,
      eventKey: "COLLABORATOR_REMOVED",
      actorUserId,
      directRecipientUserIds: [targetUserId],
    });
  });

  it("rejects removing the app owner", async () => {
    mockApp();

    await expect(
      removeAppCollaborator({
        appRequestId,
        targetUserId: ownerUserId,
        actorUserId,
      }),
    ).rejects.toThrow("Cannot remove the app owner as a collaborator.");

    expect(prisma.appAccess.deleteMany).not.toHaveBeenCalled();
  });

  it("skips notify when no AppAccess row existed", async () => {
    mockApp({
      repositoryStatus: "NOT_STARTED",
      repositoryOwner: null,
      repositoryName: null,
    });
    vi.mocked(prisma.appAccess.deleteMany).mockResolvedValue({ count: 0 });

    await expect(
      removeAppCollaborator({ appRequestId, targetUserId, actorUserId }),
    ).resolves.toMatchObject({ removed: false, github: "skipped" });

    expect(safeNotifyAppEvent).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it("skips GitHub when username is missing", async () => {
    mockApp();
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);

    await expect(
      removeAppCollaborator({ appRequestId, targetUserId, actorUserId }),
    ).resolves.toEqual({ removed: true, github: "skipped" });

    expect(revokeManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("still removes portal access when GitHub revoke fails", async () => {
    mockApp();
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    vi.mocked(revokeManagedRepositoryAccess).mockRejectedValue(
      new Error("GitHub unavailable"),
    );

    await expect(
      removeAppCollaborator({ appRequestId, targetUserId, actorUserId }),
    ).resolves.toEqual({
      removed: true,
      github: "failed",
    });

    expect(recordAuditEvent).toHaveBeenCalledWith(
      "APP_COLLABORATOR_REMOVED",
      expect.objectContaining({
        github: "failed",
        }),
    );
    expect(prisma.repositoryAccessGrant.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ githubUsername: "casey-dev", revocationRequestedAt: expect.any(Date) }),
    }));
    expect(prisma.repositoryAccessGrant.update).not.toHaveBeenCalled();
    vi.mocked(revokeManagedRepositoryAccess).mockResolvedValue(undefined);
    expect(await retryGitHubRemoval(appRequestId, "grant-1", actorUserId)).toBe("revoked");
    expect(prisma.repositoryAccessGrant.update).toHaveBeenCalledWith({
      where: { id: "grant-1" }, data: { revokedAt: expect.any(Date), revocationRequestedAt: null },
    });
    expect(prisma.appAccess.deleteMany).toHaveBeenCalledOnce();
    expect(safeNotifyAppEvent).toHaveBeenCalledOnce();
    consoleErrorSpy.mockRestore();
  });

  it("revokes every recorded GitHub identity even after the profile changes", async () => {
    mockApp();
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: "current-name",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(prisma.repositoryAccessGrant.findUniqueOrThrow)
      .mockResolvedValueOnce({ githubUsername: "first-name", actorUserId: targetUserId } as never)
      .mockResolvedValueOnce({ githubUsername: "second-name", actorUserId: targetUserId } as never);
    vi.mocked(prisma.repositoryAccessGrant.findMany).mockResolvedValue([
      { id: "grant-1", githubUsername: "first-name" },
      { id: "grant-2", githubUsername: "second-name" },
    ] as never);

    await expect(
      removeAppCollaborator({ appRequestId, targetUserId, actorUserId }),
    ).resolves.toEqual({ removed: true, github: "revoked" });

    expect(prisma.repositoryAccessGrant.findMany).toHaveBeenCalledWith({
      where: {
        appRequestId,
        actorUserId: targetUserId,
      },
      select: { id: true, revokedAt: true },
    });
    expect(revokeManagedRepositoryAccess).toHaveBeenCalledTimes(2);
    expect(revokeManagedRepositoryAccess).toHaveBeenNthCalledWith(1, {
      owner: "cedarville-it",
      repositoryName: "campus-dashboard",
      githubUsername: "first-name",
    });
    expect(revokeManagedRepositoryAccess).toHaveBeenNthCalledWith(2, {
      owner: "cedarville-it",
      repositoryName: "campus-dashboard",
      githubUsername: "second-name",
    });
    expect(prisma.repositoryAccessGrant.update).toHaveBeenCalledTimes(2);
  });

  it("never retries a completed removal against a new grant or current portal membership", async () => {
    vi.mocked(prisma.repositoryAccessGrant.updateMany).mockResolvedValueOnce({ count: 0 });
    expect(await retryGitHubRemoval(appRequestId, "grant-1", actorUserId)).toBe("skipped");
    expect(prisma.appAccess.deleteMany).not.toHaveBeenCalled();
    expect(revokeManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("does not revoke the current username without a recorded binding", async () => {
    mockApp({ repositoryAccessNote: null });
    expect(await removeAppCollaborator({ appRequestId, targetUserId, actorUserId })).toMatchObject({ github: "skipped" });
    expect(revokeManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("throws when the app does not exist", async () => {
    vi.mocked(prisma.appRequest.findUnique).mockResolvedValue(null);

    await expect(
      removeAppCollaborator({ appRequestId, targetUserId, actorUserId }),
    ).rejects.toThrow("App request not found.");
  });
});
