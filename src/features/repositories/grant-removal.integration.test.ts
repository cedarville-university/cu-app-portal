// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { removeAppCollaborator, pendingRevocations, retryGitHubRemoval } from "@/features/collaboration-invites/remove-collaborator";
import { prisma } from "@/lib/db";
import { batchRepositoryAccessForActor, resolveRepositoryAccessForActor } from "./actor-access";
import { revokeManagedRepositoryAccess } from "./access";

vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { prisma: new PrismaClient({ datasourceUrl: process.env.CU_LAUNCH_HEALTH_REPAIR_TEST_DATABASE_URL }) };
});
vi.mock("@/features/notifications/safe-notify", () => ({ safeNotifyAppEvent: vi.fn() }));
vi.mock("./access", async original => ({
  ...await original<typeof import("./access")>(),
  revokeManagedRepositoryAccess: vi.fn(),
}));

const url = process.env.CU_LAUNCH_HEALTH_REPAIR_TEST_DATABASE_URL;
describe.skipIf(!url)("repository removal in disposable PostgreSQL", () => {
  afterAll(async () => { await prisma.$disconnect(); });

  it("preserves a failed cleanup, retries the original name, and suppresses stale audit success after readmission", async () => {
    const target = new URL(url!);
    if (!["127.0.0.1", "localhost"].includes(target.hostname)
        || target.pathname !== "/cu_launch_health_repair_test"
        || target.searchParams.get("schema") !== "health_repair_regression") {
      throw new Error("Use the isolated local regression database.");
    }
    const id = randomUUID();
    const owner = randomUUID();
    const collaborator = randomUUID();
    const grant = { appRequestId: id, actorUserId: collaborator, githubUsername: "old-name" };
    const access = { appRequestId: id, userId: collaborator };
    const actor = { requestId: id, actorUserId: collaborator, githubUsername: "OLD-name",
      legacyStatus: "GRANTED" as const, legacyNote: "GitHub access is ready for @old-name." };
    const apps = [{ id, repositoryAccessStatus: "NOT_REQUESTED" as const, repositoryAccessNote: null }];
    try {
      await prisma.user.createMany({ data: [owner, collaborator].map(userId => ({
        id: userId, entraOid: userId, displayName: userId, email: `${userId}@example.test`,
        githubUsername: userId === collaborator ? "new-name" : null,
      })) });
      await prisma.template.create({ data: {
        id, slug: id, name: "Fixture", description: "Test only", version: "1",
        status: "DISABLED", inputSchema: {}, hostingOptions: [],
      } });
      await prisma.appRequest.create({ data: {
        id, userId: owner, templateId: id, templateVersion: "1", appName: id,
        submittedConfig: {}, generationStatus: "SUCCEEDED", supportReference: id,
        repositoryStatus: "READY", repositoryOwner: "fixture", repositoryName: id,
      } });
      await prisma.appAccess.create({ data: access });
      await prisma.auditLog.create({ data: { event: "REPOSITORY_ACCESS_SUCCEEDED", details: {
        ...actor, accessStatus: "GRANTED",
      } } });
      expect((await batchRepositoryAccessForActor(collaborator, "old-name", apps))[0].status).toBe("GRANTED");
      await prisma.repositoryAccessGrant.create({ data: { ...grant, status: "GRANTED" } });
      vi.mocked(revokeManagedRepositoryAccess).mockRejectedValueOnce(new Error("simulated provider failure"));
      expect(await removeAppCollaborator({
        appRequestId: id, targetUserId: collaborator, actorUserId: owner,
      })).toEqual({ removed: true, github: "failed" });
      expect(await prisma.appAccess.count({ where: access })).toBe(0);
      const [pending] = await pendingRevocations(id);
      expect(pending.githubUsername).toBe("old-name");
      expect((await resolveRepositoryAccessForActor(actor)).status).toBe("NOT_REQUESTED");
      expect(await retryGitHubRemoval(id, pending.id, owner)).toBe("revoked");
      expect(await pendingRevocations(id)).toHaveLength(0);
      await prisma.appAccess.create({ data: access });
      expect((await resolveRepositoryAccessForActor(actor)).status).toBe("NOT_REQUESTED");
      expect((await batchRepositoryAccessForActor(collaborator, "old-name", apps))[0].status).toBe("NOT_REQUESTED");
      await prisma.repositoryAccessGrant.update({
        where: { id: pending.id }, data: { status: "INVITED", revokedAt: null },
      });
      expect(await retryGitHubRemoval(id, pending.id, owner)).toBe("skipped");
      expect((await resolveRepositoryAccessForActor(actor)).status).toBe("INVITED");
      expect(revokeManagedRepositoryAccess).toHaveBeenCalledTimes(2);
      expect(await prisma.appAccess.count({ where: access })).toBe(1);
    } finally {
      await prisma.auditLog.deleteMany({ where: { OR: [
        { details: { path: ["requestId"], equals: id } },
        { details: { path: ["appRequestId"], equals: id } },
      ] } });
      await prisma.appRequest.deleteMany({ where: { id } });
      await prisma.template.deleteMany({ where: { id } });
      await prisma.user.deleteMany({ where: { id: { in: [owner, collaborator] } } });
    }
  });
});
