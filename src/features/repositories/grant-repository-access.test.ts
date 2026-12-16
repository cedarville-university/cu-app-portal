// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { PortalApiError } from "@/features/portal-api/errors";
import {
  grantRepositoryAccessForActor,
  type GrantRepositoryAccessDependencies,
} from "./grant-repository-access";

const request = {
  id: "request-123",
  repositoryStatus: "READY",
  repositoryOwner: "cedarville-it",
  repositoryName: "campus-dashboard",
  supportReference: "SUP-123",
};

type TestDependencies = GrantRepositoryAccessDependencies & {
  prisma: {
    appRequest: { update: ReturnType<typeof vi.fn> };
    repositoryAccessGrant: { findMany: ReturnType<typeof vi.fn> };
  };
};

function dependencies(): TestDependencies {
  return {
    prisma: {
      appRequest: {
        findFirst: vi.fn().mockResolvedValue(request),
        update: vi.fn().mockResolvedValue({}),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({ githubUsername: "actor-name" }),
        update: vi.fn().mockResolvedValue({}),
      },
      repositoryAccessGrant: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        upsert: vi.fn().mockResolvedValue({ id: "grant-1" }),
        update: vi.fn().mockResolvedValue({}),
      },
    },
    appAccessWhere: vi.fn((requestId, actorUserId, isAdmin) => ({
      id: requestId,
      actorUserId,
      isAdmin,
    })),
    userHasAdminRole: vi.fn().mockResolvedValue(false),
    parseGitHubUsername: vi.fn((username: unknown) => {
      if (username === "not valid!") {
        throw new Error("Enter a valid GitHub username.");
      }
      return String(username).trim();
    }),
    grantManagedRepositoryAccess: vi.fn().mockResolvedValue({
      status: "INVITED",
    }),
    revokeManagedRepositoryAccess: vi.fn().mockResolvedValue(undefined),
    recordAuditEvent: vi.fn().mockResolvedValue(undefined),
    persistRepositoryAccessOutcome: vi.fn().mockResolvedValue(undefined),
    buildSafeRepositoryAccessNote: vi.fn(
      (status, githubUsername) => `${status} @${githubUsername}`,
    ),
  };
}

describe("grantRepositoryAccessForActor", () => {
  let deps: TestDependencies;

  beforeEach(() => {
    deps = dependencies();
  });

  it.each([
    ["owner-123", false],
    ["collaborator-123", false],
    ["admin-123", true],
  ])(
    "grants access for an authorized %s actor",
    async (actorUserId, isAdmin) => {
      vi.mocked(deps.userHasAdminRole).mockResolvedValue(isAdmin);

      await expect(
        grantRepositoryAccessForActor(
          {
            requestId: "request-123",
            actorUserId,
            githubUsername: "actor-name",
            source: "codex-mcp",
            portalOperation: "request_github_access",
            idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
          },
          deps,
        ),
      ).resolves.toEqual({
        status: "INVITED",
        note: "INVITED @actor-name",
        githubUsername: "actor-name",
      });

      expect(deps.appAccessWhere).toHaveBeenLastCalledWith(
        "request-123",
        actorUserId,
        isAdmin,
      );
      expect(deps.recordAuditEvent).toHaveBeenCalledWith(
        "REPOSITORY_ACCESS_REQUESTED",
        expect.objectContaining({
          operation: "request_github_access",
          idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
        }),
      );
    },
  );

  it.each([
    [null, "REPOSITORY_ACCESS_REQUESTED", "invitation"],
    [{ status: "INVITED", revokedAt: null }, "REPOSITORY_ACCESS_CONFIRMATION_REQUESTED", "confirmation"],
    [{ status: "GRANTED", revokedAt: null }, "REPOSITORY_ACCESS_CONFIRMATION_REQUESTED", "confirmation"],
    [{ status: "INVITED", revokedAt: new Date() }, "REPOSITORY_ACCESS_REQUESTED", "invitation"],
  ] as const)("classifies prior access %j and correlates the result", async (prior, event, accessPurpose) => {
    vi.mocked(deps.prisma.repositoryAccessGrant.findUnique).mockResolvedValue(prior);
    await grantRepositoryAccessForActor({ requestId: "request-123", actorUserId: "actor-123", githubUsername: "actor-name", source: "codex-mcp", idempotencyKey: "correlation-123", portalOperation: "request_github_access" }, deps);
    expect(deps.recordAuditEvent).toHaveBeenCalledWith(event, expect.objectContaining({ accessPurpose, correlationKey: "correlation-123" }));
    expect(deps.persistRepositoryAccessOutcome).toHaveBeenCalledWith(expect.objectContaining({ accessPurpose, correlationKey: "correlation-123", idempotencyKey: "correlation-123" }));
  });

  it("blocks new invitations while prior removal is unresolved", async () => {
    vi.mocked(deps.prisma.repositoryAccessGrant.findUnique).mockResolvedValue({
      status: "GRANTED", revokedAt: null, revocationRequestedAt: new Date(),
    });
    await expect(grantRepositoryAccessForActor({
      requestId: "request-123", actorUserId: "actor-123", githubUsername: "actor-name",
      source: "portal-ui", accessPurpose: "invitation",
    }, deps)).rejects.toMatchObject({ code: "ACTION_REQUIRED" });
    expect(deps.grantManagedRepositoryAccess).not.toHaveBeenCalled();
    expect(deps.prisma.repositoryAccessGrant.upsert).not.toHaveBeenCalled();
  });
  it("generates a shared correlation key for portal requests", async () => {
    await grantRepositoryAccessForActor({ requestId: "request-123", actorUserId: "actor-123", githubUsername: "actor-name", source: "portal-ui", accessPurpose: "confirmation" }, deps);
    const details = vi.mocked(deps.recordAuditEvent).mock.calls[0][1];
    expect(details.correlationKey).toEqual(expect.any(String));
    expect(deps.persistRepositoryAccessOutcome).toHaveBeenCalledWith(expect.objectContaining({ correlationKey: details.correlationKey, accessPurpose: "confirmation" }));
  });

  it("uses the same quiet not-found result for a foreign or missing app", async () => {
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue(null);

    const missing = await grantRepositoryAccessForActor(
      {
        requestId: "missing",
        actorUserId: "actor-123",
        githubUsername: "actor-name",
        source: "codex-mcp",
      },
      deps,
    ).catch((error: unknown) => error);
    const foreign = await grantRepositoryAccessForActor(
      {
        requestId: "foreign",
        actorUserId: "actor-123",
        githubUsername: "actor-name",
        source: "codex-mcp",
      },
      deps,
    ).catch((error: unknown) => error);

    expect(missing).toEqual(foreign);
    expect(deps.grantManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("hides invalid usernames behind the same quiet missing or foreign result", async () => {
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue(null);

    const missing = await grantRepositoryAccessForActor(
      {
        requestId: "missing",
        actorUserId: "actor-123",
        githubUsername: "not valid!",
        source: "codex-mcp",
      },
      deps,
    ).catch((error: unknown) => error);
    const foreign = await grantRepositoryAccessForActor(
      {
        requestId: "foreign",
        actorUserId: "actor-123",
        githubUsername: "not valid!",
        source: "codex-mcp",
      },
      deps,
    ).catch((error: unknown) => error);

    expect(missing).toEqual(foreign);
    expect(missing).toEqual(new PortalApiError("NOT_FOUND", "App not found."));
    expect(deps.parseGitHubUsername).not.toHaveBeenCalled();
    expect(deps.prisma.user.update).not.toHaveBeenCalled();
    expect(deps.grantManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("rejects access when the managed repository is not ready", async () => {
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({
      ...request,
      repositoryStatus: "PENDING",
    });

    await expect(
      grantRepositoryAccessForActor(
        {
          requestId: "request-123",
          actorUserId: "actor-123",
          githubUsername: "actor-name",
          source: "codex-mcp",
        },
        deps,
      ),
    ).rejects.toMatchObject({
      code: "ACTION_REQUIRED",
      message: "Managed repository is not ready for GitHub access grants.",
    });

    expect(deps.grantManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("validates the GitHub username before persistence or provider work", async () => {
    await expect(
      grantRepositoryAccessForActor(
        {
          requestId: "request-123",
          actorUserId: "actor-123",
          githubUsername: "not valid!",
          source: "codex-mcp",
        },
        deps,
      ),
    ).rejects.toThrow("Enter a valid GitHub username.");

    expect(deps.prisma.user.update).not.toHaveBeenCalled();
    expect(deps.grantManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("rejects a username that differs from the actor's saved GitHub identity", async () => {
    vi.mocked(deps.prisma.user.findUnique).mockResolvedValue({
      githubUsername: "actor-name",
    });

    await expect(
      grantRepositoryAccessForActor(
        {
          requestId: "request-123",
          actorUserId: "actor-123",
          githubUsername: "outside-account",
          source: "codex-mcp",
        },
        deps,
      ),
    ).rejects.toMatchObject({ code: "ACTION_REQUIRED" });

    expect(deps.grantManagedRepositoryAccess).not.toHaveBeenCalled();
    expect(deps.prisma.user.update).not.toHaveBeenCalled();
  });

  it("requires the actor to save a GitHub identity before requesting access", async () => {
    vi.mocked(deps.prisma.user.findUnique).mockResolvedValue({
      githubUsername: null,
    });

    await expect(
      grantRepositoryAccessForActor(
        {
          requestId: "request-123",
          actorUserId: "actor-123",
          githubUsername: "actor-name",
          source: "portal-ui",
        },
        deps,
      ),
    ).rejects.toMatchObject({ code: "ACTION_REQUIRED" });

    expect(deps.grantManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("records the actor binding before granting provider access", async () => {
    vi.mocked(deps.prisma.user.findUnique).mockResolvedValue({
      githubUsername: "Actor-Name",
    });

    await grantRepositoryAccessForActor(
      {
        requestId: "request-123",
        actorUserId: "actor-123",
        githubUsername: "actor-name",
        source: "codex-mcp",
      },
      deps,
    );

    expect(deps.prisma.repositoryAccessGrant.upsert).toHaveBeenCalledWith({
      where: {
        appRequestId_actorUserId_githubUsername: {
          appRequestId: "request-123",
          actorUserId: "actor-123",
          githubUsername: "actor-name",
        },
      },
      create: {
        appRequestId: "request-123",
        actorUserId: "actor-123",
        githubUsername: "actor-name",
        status: "PENDING",
      },
      update: { revokedAt: null, status: "PENDING" },
      select: { id: true },
    });
    expect(
      vi.mocked(deps.prisma.repositoryAccessGrant.upsert).mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(deps.grantManagedRepositoryAccess).mock.invocationCallOrder[0],
    );
    expect(deps.prisma.repositoryAccessGrant.update).toHaveBeenCalledWith({
      where: { id: "grant-1" },
      data: { status: "INVITED" },
    });
    expect(deps.prisma.user.update).not.toHaveBeenCalled();
  });

  it.each(["INVITED", "GRANTED"] as const)(
    "returns and persists a safe %s provider result for the requesting actor",
    async (status) => {
      vi.mocked(deps.prisma.user.findUnique).mockResolvedValue({
        githubUsername: "collaborator-name",
      });
      vi.mocked(deps.grantManagedRepositoryAccess).mockResolvedValue(status === "INVITED" ? { status, invitationId: null } : { status });

      await expect(
        grantRepositoryAccessForActor(
          {
            requestId: "request-123",
            actorUserId: "collaborator-123",
            githubUsername: "collaborator-name",
            source: "portal-ui",
          },
          deps,
        ),
      ).resolves.toEqual({
        status,
        note: `${status} @collaborator-name`,
        githubUsername: "collaborator-name",
      });

      expect(deps.prisma.user.update).not.toHaveBeenCalled();
      expect(deps.persistRepositoryAccessOutcome).toHaveBeenCalledWith({
        requestId: "request-123",
        actorUserId: "collaborator-123",
        githubUsername: "collaborator-name",
        status,
        supportReference: "SUP-123",
        source: "portal-ui",
        accessPurpose: "invitation",
        correlationKey: expect.any(String),
      });
      expect(deps.prisma.appRequest.update).not.toHaveBeenCalled();
    },
  );

  it("returns and persists a safe failed result without provider details", async () => {
    vi.mocked(deps.prisma.user.findUnique).mockResolvedValue({
      githubUsername: "collaborator-name",
    });
    vi.mocked(deps.grantManagedRepositoryAccess).mockRejectedValue(
      new Error("token=provider-secret"),
    );

    await expect(
      grantRepositoryAccessForActor(
        {
          requestId: "request-123",
          actorUserId: "collaborator-123",
          githubUsername: "collaborator-name",
          source: "codex-mcp",
        },
        deps,
      ),
    ).resolves.toEqual({
      status: "FAILED",
      note: "FAILED @collaborator-name",
      githubUsername: "collaborator-name",
    });

    expect(deps.persistRepositoryAccessOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "collaborator-123",
        status: "FAILED",
        source: "codex-mcp",
      }),
    );
    expect(deps.prisma.repositoryAccessGrant.update).toHaveBeenCalledWith({
      where: { id: "grant-1" },
      data: { status: "FAILED" },
    });
    expect(JSON.stringify(vi.mocked(deps.persistRepositoryAccessOutcome).mock.calls)).not.toContain(
      "provider-secret",
    );
  });

  it("rechecks portal authorization immediately before the GitHub grant", async () => {
    vi.mocked(deps.prisma.user.findUnique).mockResolvedValue({
      githubUsername: "collaborator-name",
    });
    vi.mocked(deps.prisma.appRequest.findFirst)
      .mockResolvedValueOnce(request)
      .mockResolvedValueOnce(null);

    await expect(
      grantRepositoryAccessForActor(
        {
          requestId: "request-123",
          actorUserId: "collaborator-123",
          githubUsername: "collaborator-name",
          source: "portal-ui",
        },
        deps,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "App not found." });

    expect(deps.userHasAdminRole).toHaveBeenCalledTimes(2);
    expect(deps.prisma.appRequest.findFirst).toHaveBeenCalledTimes(2);
    expect(deps.grantManagedRepositoryAccess).not.toHaveBeenCalled();
  });

  it("revokes a completed provider grant when portal access is removed in flight", async () => {
    vi.mocked(deps.prisma.user.findUnique).mockResolvedValue({
      githubUsername: "collaborator-name",
    });
    vi.mocked(deps.prisma.appRequest.findFirst)
      .mockResolvedValueOnce(request)
      .mockResolvedValueOnce(request)
      .mockResolvedValueOnce(null);

    await expect(
      grantRepositoryAccessForActor(
        {
          requestId: "request-123",
          actorUserId: "collaborator-123",
          githubUsername: "collaborator-name",
          source: "codex-mcp",
        },
        deps,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(deps.grantManagedRepositoryAccess).toHaveBeenCalledOnce();
    expect(deps.revokeManagedRepositoryAccess).toHaveBeenCalledWith({
      owner: "cedarville-it",
      repositoryName: "campus-dashboard",
      githubUsername: "collaborator-name",
    });
    expect(deps.prisma.repositoryAccessGrant.update).toHaveBeenCalledWith({
      where: { id: "grant-1" },
      data: { status: "INVITED", revokedAt: expect.any(Date), revocationRequestedAt: null },
    });
  });
});
