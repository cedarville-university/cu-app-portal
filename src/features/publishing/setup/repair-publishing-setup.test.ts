// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appAccessWhere } from "@/features/app-requests/access";
import { PortalApiError } from "@/features/portal-api/errors";
import { recordAuditEvent } from "@/lib/audit";
import {
  getPublishEligibility,
  getPublishingSetupRepairEligibility,
} from "@/features/publishing/eligibility";
import type { QueuePublishDependencies } from "../queue-publish";
import { retryPublishForActor } from "../retry-publish";
import {
  addAppDatabaseForActor,
  repairPublishingSetupForActor,
  type RepairPublishingSetupDependencies,
} from "./repair-publishing-setup";

const repairableRequest = {
  id: "request-123",
  sourceOfTruth: "PORTAL_MANAGED_REPO" as const,
  repositoryStatus: "READY" as const,
  publishStatus: "FAILED" as const,
  publishingSetupStatus: "NEEDS_REPAIR" as const,
  publishingSetupErrorSummary: "Previous safe summary.",
  repositoryImport: null,
  template: { slug: "web-app" },
  submittedConfig: { databaseProvider: "none", entraLogin: true, description: "Preserve me" },
  updatedAt: new Date("2026-11-30T12:00:00Z"),
  azureDatabaseName: null,
  azurePostgresServer: "shared-postgres", azureResourceGroup: "rg-apps",
};

function createDependencies(): RepairPublishingSetupDependencies {
  return {
    prisma: {
      appRequest: {
        findFirst: vi.fn().mockResolvedValue(repairableRequest),
        findUnique: vi.fn().mockResolvedValue({
          publishingSetupStatus: "READY",
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    },
    appAccessWhere: vi.fn(appAccessWhere),
    userHasAdminRole: vi.fn().mockResolvedValue(false),
    getPublishingSetupRepairEligibility,
    repairPublishingSetup: vi.fn().mockResolvedValue(undefined),
    safeNotifyAppEvent: vi.fn().mockResolvedValue(undefined),
    recordAuditEvent: vi.fn(recordAuditEvent).mockResolvedValue(undefined),
  } as unknown as RepairPublishingSetupDependencies;
}

describe("addAppDatabaseForActor", () => {
  it.each([
    ["none", null, "NEEDS_REPAIR", "PROVISIONED"],
    ["postgresql", "existing", "READY", "ALREADY_ENABLED"],
    ["postgresql", "existing", "NEEDS_REPAIR", "REPAIRED"],
  ] as const)("distinguishes %s/%s/%s as %s", async (databaseProvider, azureDatabaseName, publishingSetupStatus, additionOutcome) => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest,
      submittedConfig: { databaseProvider }, azureDatabaseName, publishingSetupStatus });
    expect(await addAppDatabaseForActor({ requestId: "request-123", actorUserId: "owner", source: "codex-mcp" }, deps))
      .toMatchObject({ status: "READY", additionOutcome });
  });

  const input = { requestId: "request-123", actorUserId: "owner-123", source: "codex-mcp" as const,
    portalOperation: "add_app_database", idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f" };

  it.each([["owner", false], ["collaborator", false], ["admin", true]] as const)(
    "checks current app permissions for %s", async (actorUserId, isAdmin) => {
      const deps = createDependencies();
      vi.mocked(deps.userHasAdminRole).mockResolvedValue(isAdmin);
      await addAppDatabaseForActor({ ...input, actorUserId }, deps);
      expect(deps.appAccessWhere).toHaveBeenLastCalledWith(input.requestId, actorUserId, isAdmin);
      const authorize = vi.mocked(deps.repairPublishingSetup).mock.calls[0][2]!.authorizeProviderMutation!;
      vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValueOnce(null);
      await expect(authorize()).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

  it.each(["QUEUED", "PROVISIONING", "DEPLOYING", "DELETED"] as const)("blocks additions during %s publishing", async (publishStatus) => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest, publishStatus });
    await expect(addAppDatabaseForActor(input, deps)).rejects.toMatchObject({ code: "ACTION_REQUIRED" });
    expect(deps.prisma.appRequest.updateMany).not.toHaveBeenCalled();
    expect(deps.repairPublishingSetup).not.toHaveBeenCalled();
  });

  it("atomically saves PostgreSQL with the setup claim and preserves the other choices", async () => {
    const deps = createDependencies();
    expect(await addAppDatabaseForActor(input, deps)).toEqual({ status: "READY", additionOutcome: "PROVISIONED" });
    expect(deps.prisma.appRequest.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: expect.objectContaining({ updatedAt: repairableRequest.updatedAt, publishingSetupStatus: "NEEDS_REPAIR" }),
      data: expect.objectContaining({ publishingSetupStatus: "REPAIRING", submittedConfig: {
        ...repairableRequest.submittedConfig, databaseProvider: "postgresql",
      } }),
    }));
    expect(deps.repairPublishingSetup).toHaveBeenCalledWith(input.requestId, undefined,
      expect.objectContaining({ statusAlreadyClaimed: true, authorizeProviderMutation: expect.any(Function) }));
    expect(deps.recordAuditEvent).toHaveBeenCalledWith("PUBLISHING_SETUP_REPAIR_REQUESTED",
      expect.objectContaining({ operation: "add_app_database", databaseProvider: "postgresql" }));
  });

  it("adds to an unpublished app whose previous setup was already READY", async () => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest,
      publishingSetupStatus: "READY", publishStatus: "NOT_STARTED" });
    expect(await addAppDatabaseForActor(input, deps)).toEqual({ status: "READY", additionOutcome: "PROVISIONED" });
    expect(deps.repairPublishingSetup).toHaveBeenCalledOnce();
  });

  it("keeps imported feature choices consistent while preserving authentication and runtime", async () => {
    const deps = createDependencies();
    const submittedConfig = { ...repairableRequest.submittedConfig, entraLogin: false,
      importFeatures: { databaseProvider: "none", entraLogin: false },
      importRuntime: { framework: "express" } };
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest,
      sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig,
      repositoryImport: { preparationStatus: "COMMITTED" } });
    await addAppDatabaseForActor(input, deps);
    expect(deps.prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ repositoryImport: { is: { preparationStatus: "COMMITTED" } } }),
      data: expect.objectContaining({ submittedConfig: { ...submittedConfig, databaseProvider: "postgresql",
        importFeatures: { databaseProvider: "postgresql", entraLogin: false } } }),
    }));
  });

  it("persists explicit imported feature choices for legacy imports so later preparation retains PostgreSQL", async () => {
    const deps = createDependencies();
    const submittedConfig = { databaseProvider: "none", entraLogin: false, importRuntime: { framework: "express" } };
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest,
      sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig,
      repositoryImport: { preparationStatus: "COMMITTED" } });
    await addAppDatabaseForActor(input, deps);
    expect(deps.prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ submittedConfig: { ...submittedConfig, databaseProvider: "postgresql",
        importFeatures: { databaseProvider: "postgresql", entraLogin: false } } }),
    }));
  });

  it("does not reuse old READY status when the new setup status cannot be read", async () => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest,
      publishingSetupStatus: "READY", publishStatus: "SUCCEEDED" });
    vi.mocked(deps.prisma.appRequest.findUnique).mockRejectedValue(new Error("database unavailable"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await addAppDatabaseForActor(input, deps)).toEqual({ status: "NEEDS_REPAIR", additionOutcome: "INCOMPLETE" });
    } finally { errorLog.mockRestore(); }
  });

  it.each(["http-server", "unknown"])("rejects unsupported imported %s before writing", async (framework) => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest,
      sourceOfTruth: "IMPORTED_REPOSITORY", repositoryImport: { preparationStatus: "COMMITTED" },
      submittedConfig: { databaseProvider: "none", importRuntime: { framework } } });
    await expect(addAppDatabaseForActor(input, deps)).rejects.toMatchObject({ code: "ACTION_REQUIRED" });
    expect(deps.prisma.appRequest.updateMany).not.toHaveBeenCalled();
    expect(deps.repairPublishingSetup).not.toHaveBeenCalled();
  });

  it("returns ready without reconfiguring an existing ready database", async () => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest,
      publishingSetupStatus: "READY", azureDatabaseName: "db_existing",
      submittedConfig: { databaseProvider: "postgresql" } });
    expect(await addAppDatabaseForActor(input, deps)).toEqual({ status: "READY", additionOutcome: "ALREADY_ENABLED" });
    expect(deps.prisma.appRequest.updateMany).not.toHaveBeenCalled();
    expect(deps.repairPublishingSetup).not.toHaveBeenCalled();
  });

  it.each(["CHECKING", "REPAIRING"] as const)("rejects busy %s setup", async (publishingSetupStatus) => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue({ ...repairableRequest, publishingSetupStatus });
    await expect(addAppDatabaseForActor(input, deps)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(deps.prisma.appRequest.updateMany).not.toHaveBeenCalled();
  });

  it("rejects stale configuration claims before provider calls", async () => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.updateMany).mockResolvedValue({ count: 0 });
    await expect(addAppDatabaseForActor(input, deps)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(deps.repairPublishingSetup).not.toHaveBeenCalled();
  });

  it("returns quiet not-found without mutations", async () => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValue(null);
    await expect(addAppDatabaseForActor(input, deps)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(deps.prisma.appRequest.updateMany).not.toHaveBeenCalled();
  });

  it("retains enabled configuration after a provider failure for a safe later repair", async () => {
    const deps = createDependencies();
    vi.mocked(deps.repairPublishingSetup).mockRejectedValue(new Error("private provider failure"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await addAppDatabaseForActor(input, deps)).toEqual({ status: "NEEDS_REPAIR", additionOutcome: "INCOMPLETE" });
      expect(deps.prisma.appRequest.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
        data: { setupRepairToken: null, setupRepairStartedAt: null, publishingSetupStatus: "NEEDS_REPAIR", publishingSetupErrorSummary: expect.any(String) },
      }));
    } finally { errorLog.mockRestore(); }
  });

  it("restores the saved choices if authorization is lost before provider work", async () => {
    const deps = createDependencies();
    vi.mocked(deps.prisma.appRequest.findFirst).mockResolvedValueOnce(repairableRequest).mockResolvedValueOnce(null);
    await expect(addAppDatabaseForActor(input, deps)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(deps.prisma.appRequest.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ submittedConfig: repairableRequest.submittedConfig }),
    }));
    expect(deps.repairPublishingSetup).not.toHaveBeenCalled();
  });
});

describe("repairPublishingSetupForActor", () => {
  let dependencies: RepairPublishingSetupDependencies;
  let consoleError: ReturnType<typeof vi.spyOn>;
  let consoleWarn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    dependencies = createDependencies();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    consoleWarn.mockRestore();
  });

  it("finishes first-time imported setup and makes the app eligible to publish", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue({
      ...repairableRequest,
      sourceOfTruth: "IMPORTED_REPOSITORY",
      publishStatus: "NOT_STARTED",
      publishingSetupStatus: "NOT_CHECKED",
      publishingSetupErrorSummary: null,
      repositoryImport: { preparationStatus: "COMMITTED" },
    });
    const outcome = await repairPublishingSetupForActor({
      requestId: "request-123", actorUserId: "owner-123", source: "portal-ui",
    }, dependencies);
    expect(outcome.status).toBe("READY");
    expect(dependencies.prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        publishingSetupStatus: "NOT_CHECKED",
        repositoryImport: { is: { preparationStatus: "COMMITTED" } },
      }),
      data: expect.objectContaining({ publishingSetupStatus: "REPAIRING" }),
    }));
    expect(dependencies.repairPublishingSetup).toHaveBeenCalledWith("request-123", undefined,
      expect.objectContaining({ statusAlreadyClaimed: true, authorizeProviderMutation: expect.any(Function) }));
    expect(getPublishEligibility({
      sourceOfTruth: "IMPORTED_REPOSITORY", repositoryStatus: "READY",
      preparationStatus: "COMMITTED", publishingSetupStatus: outcome.status,
      publishStatus: "NOT_STARTED",
    }, { allowedPublishStatuses: ["NOT_STARTED"] })).toEqual({ eligible: true });
  });

  it.each([
    ["owner-123", false],
    ["collaborator-123", false],
    ["admin-123", true],
  ])("repairs for an authorized %s actor", async (actorUserId, isAdmin) => {
    vi.mocked(dependencies.userHasAdminRole).mockResolvedValue(isAdmin);

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId,
          source: "codex-mcp",
        },
        dependencies,
      ),
    ).resolves.toEqual({ status: "READY" });

    expect(dependencies.appAccessWhere).toHaveBeenLastCalledWith(
      "request-123",
      actorUserId,
      isAdmin,
    );
  });

  it("uses the same quiet not-found result for a foreign or missing app", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue(null);

    const missing = await repairPublishingSetupForActor(
      {
        requestId: "missing",
        actorUserId: "actor-123",
        source: "codex-mcp",
      },
      dependencies,
    ).catch((error: unknown) => error);
    const foreign = await repairPublishingSetupForActor(
      {
        requestId: "foreign",
        actorUserId: "actor-123",
        source: "codex-mcp",
      },
      dependencies,
    ).catch((error: unknown) => error);

    expect(missing).toEqual(foreign);
    expect(missing).toEqual(new PortalApiError("NOT_FOUND", "App not found."));
    expect(dependencies.prisma.appRequest.updateMany).not.toHaveBeenCalled();
    expect(dependencies.repairPublishingSetup).not.toHaveBeenCalled();
  });

  it("atomically claims setup state and passes the claim identity to the provider service", async () => {
    await repairPublishingSetupForActor(
      {
        requestId: "request-123",
        actorUserId: "owner-123",
        source: "portal-ui",
      },
      dependencies,
    );

    expect(dependencies.prisma.appRequest.updateMany).toHaveBeenNthCalledWith(
      1,
      {
        where: {
          id: "request-123",
          OR: [{ maintenanceLeaseToken: null }, { maintenanceLeaseExpiresAt: { lte: expect.any(Date) } }],
          sourceOfTruth: "PORTAL_MANAGED_REPO",
          repositoryStatus: "READY",
          publishStatus: "FAILED",
          publishingSetupStatus: "NEEDS_REPAIR",
        },
        data: {
          publishingSetupStatus: "REPAIRING",
          publishingSetupErrorSummary: null,
          setupRepairToken: expect.any(String),
          setupRepairStartedAt: expect.any(Date),
        },
      },
    );
    const setupRepairToken = vi.mocked(
      dependencies.prisma.appRequest.updateMany,
    ).mock.calls[0]?.[0].data.setupRepairToken;
    expect(dependencies.repairPublishingSetup).toHaveBeenCalledWith(
      "request-123",
      undefined,
      {
        statusAlreadyClaimed: true,
        setupRepairToken,
        authorizeProviderMutation: expect.any(Function),
      },
    );
  });

  it("records Codex repair correlation without dispatching a publish", async () => {
    await repairPublishingSetupForActor(
      {
        requestId: "request-123",
        actorUserId: "owner-123",
        source: "codex-mcp",
        portalOperation: "repair_publishing_setup",
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
      },
      dependencies,
    );

    expect(dependencies.recordAuditEvent).toHaveBeenCalledWith(
      "PUBLISHING_SETUP_REPAIR_REQUESTED",
      expect.objectContaining({
        requestId: "request-123",
        actorUserId: "owner-123",
        source: "codex-mcp",
        operation: "repair_publishing_setup",
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
      }),
    );
  });

  it("rejects a duplicate stale claim before any provider mutation", async () => {
    vi.mocked(dependencies.prisma.appRequest.updateMany).mockResolvedValue({
      count: 0,
    });

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Publishing setup is already being checked or repaired.",
    });

    expect(dependencies.repairPublishingSetup).not.toHaveBeenCalled();
  });

  it("rechecks actor access immediately before provider setup mutations", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst)
      .mockResolvedValueOnce(repairableRequest)
      .mockResolvedValueOnce(null);

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "collaborator-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "App not found." });

    expect(dependencies.repairPublishingSetup).not.toHaveBeenCalled();
    expect(dependencies.prisma.appRequest.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: "request-123",
        publishingSetupStatus: "REPAIRING",
        setupRepairToken: expect.any(String),
      },
      data: {
        setupRepairToken: null, setupRepairStartedAt: null,
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary: "Previous safe summary.",
      },
    });
  });

  it("returns BLOCKED and notifies only the explicit actor when repair remains blocked", async () => {
    vi.mocked(dependencies.prisma.appRequest.findUnique).mockResolvedValue({
      publishingSetupStatus: "BLOCKED",
    });

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "collaborator-123",
          source: "codex-mcp",
        },
        dependencies,
      ),
    ).resolves.toEqual({ status: "BLOCKED" });

    expect(dependencies.safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-123",
      eventKey: "PUBLISHING_SETUP_BLOCKED",
      actorUserId: "collaborator-123",
      directRecipientUserIds: ["collaborator-123"],
    });
  });

  it("notifies the explicit actor once when the provider persists BLOCKED before throwing", async () => {
    vi.mocked(dependencies.repairPublishingSetup).mockRejectedValue(
      new Error("provider detail"),
    );
    vi.mocked(dependencies.prisma.appRequest.updateMany)
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    vi.mocked(dependencies.prisma.appRequest.findUnique).mockResolvedValue({
      publishingSetupStatus: "BLOCKED",
    });

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "collaborator-123",
          source: "codex-mcp",
        },
        dependencies,
      ),
    ).resolves.toEqual({ status: "BLOCKED" });

    expect(dependencies.safeNotifyAppEvent).toHaveBeenCalledTimes(1);
    expect(dependencies.safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-123",
      eventKey: "PUBLISHING_SETUP_BLOCKED",
      actorUserId: "collaborator-123",
      directRecipientUserIds: ["collaborator-123"],
    });
  });

  it("does not misclassify a completed repair when status inspection fails", async () => {
    vi.mocked(dependencies.prisma.appRequest.findUnique).mockRejectedValue(
      new Error("database inspection unavailable"),
    );

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).resolves.toEqual({ status: "NEEDS_REPAIR" });

    expect(dependencies.prisma.appRequest.updateMany).toHaveBeenCalledTimes(1);
    expect(dependencies.safeNotifyAppEvent).not.toHaveBeenCalled();
  });

  it("persists a safe failure state without returning or logging provider details", async () => {
    vi.mocked(dependencies.repairPublishingSetup).mockRejectedValue(
      new Error("Azure secret=PROVIDER_SECRET"),
    );

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "codex-mcp",
        },
        dependencies,
      ),
    ).resolves.toEqual({ status: "NEEDS_REPAIR" });

    expect(dependencies.prisma.appRequest.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: "request-123",
        publishingSetupStatus: "REPAIRING",
        setupRepairToken: expect.any(String),
      },
      data: {
        setupRepairToken: null, setupRepairStartedAt: null,
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary:
          "Publishing setup could not be completed. Share the support reference with the portal support team.",
      },
    });
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      "PROVIDER_SECRET",
    );
  });

  it("treats a stale provider outcome as a no-op without rollback or notification", async () => {
    const staleError = new Error(
      "This publishing setup repair attempt is no longer current.",
    );
    staleError.name = "StalePublishingSetupRepairAttemptError";
    vi.mocked(dependencies.repairPublishingSetup).mockRejectedValue(staleError);
    vi.mocked(dependencies.prisma.appRequest.findUnique).mockResolvedValue({
      publishingSetupStatus: "READY",
    });

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).resolves.toEqual({ status: "READY" });

    expect(dependencies.prisma.appRequest.updateMany).toHaveBeenCalledTimes(1);
    expect(dependencies.safeNotifyAppEvent).not.toHaveBeenCalled();
    expect(consoleWarn).toHaveBeenCalledWith(
      "Publishing setup repair attempt skipped after its claim changed.",
      { requestId: "request-123", source: "portal-ui" },
    );
  });

  it("rejects ineligible setup repair without implicitly publishing or repairing", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue({
      ...repairableRequest,
      publishStatus: "QUEUED",
    });

    await expect(
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).rejects.toMatchObject({
      code: "ACTION_REQUIRED",
      message:
        "Publishing setup cannot be changed while publishing is active or unavailable.",
    });

    expect(dependencies.prisma.appRequest.updateMany).not.toHaveBeenCalled();
    expect(dependencies.repairPublishingSetup).not.toHaveBeenCalled();
  });

  it("allows exactly one provider operation when retry and repair race", async () => {
    const state: {
      publishStatus: "FAILED" | "QUEUED";
      publishingSetupStatus: "NEEDS_REPAIR" | "REPAIRING";
    } = {
      publishStatus: "FAILED",
      publishingSetupStatus: "NEEDS_REPAIR",
    };
    let releaseQueueClaim!: () => void;
    const queueClaimed = new Promise<void>((resolve) => {
      releaseQueueClaim = resolve;
    });
    const publishAttemptCreate = vi
      .fn()
      .mockResolvedValue({ id: "attempt-race" });
    const runPublishAttempt = vi.fn().mockResolvedValue(undefined);
    const repairProvider = vi.fn().mockResolvedValue(undefined);
    const request = () => ({
      ...repairableRequest,
      publishStatus: state.publishStatus,
      publishingSetupStatus: state.publishingSetupStatus,
    });
    const queueDependencies = {
      prisma: {
        appRequest: { findFirst: vi.fn(async () => request()) },
        $transaction: vi.fn(async (callback) =>
          callback({
            appRequest: {
              updateMany: vi.fn(async (args) => {
                const matches =
                  state.publishStatus === "FAILED" &&
                  state.publishingSetupStatus === "NEEDS_REPAIR";
                if (matches) {
                  state.publishStatus = "QUEUED";
                  releaseQueueClaim();
                  return { count: 1 };
                }
                return { count: 0 };
              }),
            },
            publishAttempt: { create: publishAttemptCreate },
          }),
        ),
      },
      appAccessWhere: vi.fn(appAccessWhere),
      userHasAdminRole: vi.fn().mockResolvedValue(false),
      getPublishEligibility,
      recordAuditEvent: vi.fn().mockResolvedValue(undefined),
      queue: { send: runPublishAttempt },
    } as unknown as QueuePublishDependencies;
    const repairDependencies = {
      prisma: {
        appRequest: {
          findFirst: vi.fn(async () => request()),
          findUnique: vi.fn(async () => ({
            publishingSetupStatus: state.publishingSetupStatus,
          })),
          updateMany: vi.fn(async (args) => {
            await queueClaimed;
            const where = args.where as {
              publishStatus?: string;
              publishingSetupStatus?: string;
            };
            const matches =
              (!where.publishStatus ||
                where.publishStatus === state.publishStatus) &&
              (!where.publishingSetupStatus ||
                where.publishingSetupStatus === state.publishingSetupStatus);
            if (matches) {
              state.publishingSetupStatus = "REPAIRING";
              return { count: 1 };
            }
            return { count: 0 };
          }),
        },
      },
      appAccessWhere: vi.fn(appAccessWhere),
      userHasAdminRole: vi.fn().mockResolvedValue(false),
      getPublishingSetupRepairEligibility,
      repairPublishingSetup: repairProvider,
      safeNotifyAppEvent: vi.fn().mockResolvedValue(undefined),
    } as unknown as RepairPublishingSetupDependencies;

    const outcomes = await Promise.allSettled([
      retryPublishForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "portal-ui",
        },
        queueDependencies,
      ),
      repairPublishingSetupForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "portal-ui",
        },
        repairDependencies,
      ),
    ]);

    expect(outcomes.filter(({ status }) => status === "fulfilled")).toHaveLength(
      1,
    );
    expect(runPublishAttempt.mock.calls.length + repairProvider.mock.calls.length).toBe(
      1,
    );
  });
});
