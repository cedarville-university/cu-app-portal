// @vitest-environment node

vi.mock("@/features/notifications/safe-notify", () => ({ safeNotifyAppEvent: vi.fn() }));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { appAccessWhere } from "@/features/app-requests/access";
import { PortalApiError } from "@/features/portal-api/errors";
import { recordAuditEvent } from "@/lib/audit";
import { getPublishEligibility } from "./eligibility";
import {
  queuePublishForActor,
  type QueuePublishDependencies,
} from "./queue-publish";

const generatedRequest = {
  id: "request-123",
  sourceOfTruth: "PORTAL_MANAGED_REPO" as const,
  repositoryStatus: "READY" as const,
  publishStatus: "NOT_STARTED" as const,
  publishErrorSummary: null,
  publishingSetupStatus: "READY" as const,
  repositoryImport: null,
};

function createDependencies(): QueuePublishDependencies {
  const transactionClient = {
    appRequest: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    publishAttempt: {
      create: vi.fn().mockResolvedValue({ id: "attempt-123" }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };

  return {
    prisma: {
      appRequest: {
        findFirst: vi.fn().mockResolvedValue(generatedRequest),
      },
      $transaction: vi.fn(async (callback) => callback(transactionClient)),
    },
    appAccessWhere: vi.fn(appAccessWhere),
    userHasAdminRole: vi.fn().mockResolvedValue(false),
    getPublishEligibility,
    recordAuditEvent: vi.fn(recordAuditEvent).mockResolvedValue(undefined),
    assertImportedLoginReviewForFirstPublish: vi.fn().mockResolvedValue(null),
    queue: { send: vi.fn().mockResolvedValue(undefined) },
  } as unknown as QueuePublishDependencies;
}

describe("queuePublishForActor", () => {
  let dependencies: QueuePublishDependencies;

  beforeEach(() => {
    dependencies = createDependencies();
  });
  it("does not queue an imported sign-in app without a current login review", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue({
      ...generatedRequest, sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig: { entraLogin: true },
      repositoryImport: { preparationStatus: "COMMITTED" },
    });
    vi.mocked(dependencies.assertImportedLoginReviewForFirstPublish).mockRejectedValue(new PortalApiError("ACTION_REQUIRED", "Review sign-in first."));
    await expect(queuePublishForActor({ requestId: "request-123", actorUserId: "owner", source: "codex-mcp" }, dependencies)).rejects.toMatchObject({ code: "ACTION_REQUIRED" });
    expect(dependencies.prisma.$transaction).not.toHaveBeenCalled();
    expect(dependencies.queue!.send).not.toHaveBeenCalled();
  });

  it.each([
    ["owner-123", false],
    ["collaborator-123", false],
    ["admin-123", true],
  ])("queues for an authorized %s actor", async (actorUserId, isAdmin) => {
    vi.mocked(dependencies.userHasAdminRole).mockResolvedValue(isAdmin);

    await expect(
      queuePublishForActor(
        {
          requestId: "request-123",
          actorUserId,
          source: "codex-mcp",
        },
        dependencies,
      ),
    ).resolves.toEqual({ attemptId: "attempt-123", status: "QUEUED" });

    expect(dependencies.appAccessWhere).toHaveBeenLastCalledWith(
      "request-123",
      actorUserId,
      isAdmin,
    );
  });

  it("uses the same quiet not-found result for a foreign or missing app", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue(null);

    const missing = await queuePublishForActor(
      {
        requestId: "missing",
        actorUserId: "actor-123",
        source: "codex-mcp",
      },
      dependencies,
    ).catch((error: unknown) => error);
    const foreign = await queuePublishForActor(
      {
        requestId: "foreign",
        actorUserId: "actor-123",
        source: "codex-mcp",
      },
      dependencies,
    ).catch((error: unknown) => error);

    expect(missing).toEqual(foreign);
    expect(missing).toEqual(new PortalApiError("NOT_FOUND", "App not found."));
    expect(dependencies.prisma.$transaction).not.toHaveBeenCalled();
    expect(dependencies.queue!.send).not.toHaveBeenCalled();
  });

  it("allows generated apps to publish before setup has been checked", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue({
      ...generatedRequest,
      publishingSetupStatus: "NOT_CHECKED",
    });

    await queuePublishForActor(
      {
        requestId: "request-123",
        actorUserId: "owner-123",
        source: "portal-ui",
      },
      dependencies,
    );

    const transactionClient = await firstTransactionClient(dependencies);
    expect(transactionClient.appRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: "request-123",
        OR: [{ maintenanceLeaseToken: null }, { maintenanceLeaseExpiresAt: { lte: expect.any(Date) } }],
        sourceOfTruth: "PORTAL_MANAGED_REPO",
        repositoryStatus: "READY",
        publishingSetupStatus: { in: ["NOT_CHECKED", "READY"] },
        publishStatus: { in: ["NOT_STARTED", "SUCCEEDED"] },
      },
      data: {
        publishStatus: "QUEUED",
        publishErrorSummary: null,
      },
    });
  });

  it("allows an explicit republish after success", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue({
      ...generatedRequest,
      publishStatus: "SUCCEEDED",
    });

    await expect(
      queuePublishForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).resolves.toEqual({ attemptId: "attempt-123", status: "QUEUED" });
  });

  it("preserves imported-app readiness in the atomic queue predicate", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue({
      ...generatedRequest,
      sourceOfTruth: "IMPORTED_REPOSITORY",
      repositoryImport: { preparationStatus: "COMMITTED" },
    });

    await queuePublishForActor(
      {
        requestId: "request-123",
        actorUserId: "collaborator-123",
        source: "portal-ui",
      },
      dependencies,
    );

    const transactionClient = await firstTransactionClient(dependencies);
    expect(transactionClient.appRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: "request-123",
        OR: [{ maintenanceLeaseToken: null }, { maintenanceLeaseExpiresAt: { lte: expect.any(Date) } }],
        sourceOfTruth: "IMPORTED_REPOSITORY",
        repositoryStatus: "READY",
        repositoryImport: {
          is: { preparationStatus: "COMMITTED" },
        },
        publishingSetupStatus: "READY",
        publishStatus: { in: ["NOT_STARTED", "SUCCEEDED"] },
      },
      data: {
        publishStatus: "QUEUED",
        publishErrorSummary: null,
      },
    });
  });

  it("rejects a stale state atomically without creating or starting an attempt", async () => {
    const transactionClient = await firstTransactionClient(dependencies);
    vi.mocked(transactionClient.appRequest.updateMany).mockResolvedValue({
      count: 0,
    });

    await expect(
      queuePublishForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Publish request is already queued or running.",
    });

    expect(transactionClient.publishAttempt.create).not.toHaveBeenCalled();
    expect(dependencies.queue!.send).not.toHaveBeenCalled();
  });

  it("returns setup-repair-required when publishing setup blocks the request", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue({
      ...generatedRequest,
      publishingSetupStatus: "NEEDS_REPAIR",
    });

    await expect(
      queuePublishForActor(
        {
          requestId: "request-123",
          actorUserId: "owner-123",
          source: "codex-mcp",
        },
        dependencies,
      ),
    ).rejects.toMatchObject({
      code: "SETUP_REPAIR_REQUIRED",
      message: "Publishing setup must be repaired before publishing.",
    });
  });

  it("records the explicit actor and caller source on the publish audit", async () => {
    await queuePublishForActor(
      {
        requestId: "request-123",
        actorUserId: "collaborator-123",
        source: "codex-mcp",
        portalOperation: "publish_app_to_azure",
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
      },
      dependencies,
    );

    expect(dependencies.recordAuditEvent).toHaveBeenCalledWith(
      "PUBLISH_REQUESTED",
      {
        requestId: "request-123",
        publishAttemptId: "attempt-123",
        actorUserId: "collaborator-123",
        source: "codex-mcp",
        operation: "publish_app_to_azure",
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
      },
    );
  });

  it("delivers to the separate worker only after the transaction commits", async () => {
    const order: string[] = [];
    const transactionClient = await firstTransactionClient(dependencies);
    vi.mocked(dependencies.prisma.$transaction).mockImplementation(
      async (callback) => {
        order.push("transaction-started");
        const result = await callback(transactionClient);
        order.push("transaction-committed");
        return result;
      },
    );
    vi.mocked(dependencies.queue!.send).mockImplementation(async () => {
      order.push("worker-started");
    });

    await queuePublishForActor(
      {
        requestId: "request-123",
        actorUserId: "owner-123",
        source: "portal-ui",
      },
      dependencies,
    );

    expect(order).toEqual([
      "transaction-started",
      "transaction-committed",
      "worker-started",
    ]);
  });

  it("rechecks actor access immediately before claiming the publish", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst)
      .mockResolvedValueOnce(generatedRequest)
      .mockResolvedValueOnce(null);

    await expect(
      queuePublishForActor(
        {
          requestId: "request-123",
          actorUserId: "collaborator-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "App not found." });

    expect(dependencies.prisma.appRequest.findFirst).toHaveBeenCalledTimes(2);
    expect(dependencies.prisma.$transaction).not.toHaveBeenCalled();
    expect(dependencies.queue!.send).not.toHaveBeenCalled();
  });

  it("rechecks actor access again before queue delivery", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst)
      .mockResolvedValueOnce(generatedRequest)
      .mockResolvedValueOnce(generatedRequest)
      .mockResolvedValueOnce(null);

    await expect(
      queuePublishForActor(
        {
          requestId: "request-123",
          actorUserId: "collaborator-123",
          source: "portal-ui",
        },
        dependencies,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "App not found." });

    await vi.waitFor(() => {
      expect(dependencies.prisma.appRequest.findFirst).toHaveBeenCalledTimes(3);
    });
    const transactionClient = await firstTransactionClient(dependencies);
    expect(transactionClient.publishAttempt.updateMany).toHaveBeenCalledWith({
      where: {
        id: "attempt-123",
        appRequestId: "request-123",
        status: "QUEUED",
        stage: "QUEUED",
      },
      data: expect.objectContaining({
        status: "FAILED",
        stage: "FAILED",
        errorSummary: expect.any(String),
      }),
    });
    expect(transactionClient.appRequest.updateMany).toHaveBeenLastCalledWith({
      where: { id: "request-123", publishStatus: "QUEUED" },
      data: {
        publishStatus: "NOT_STARTED",
        publishErrorSummary: null,
      },
    });
    expect(dependencies.queue!.send).not.toHaveBeenCalled();
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({ appRequestId: "request-123", eventKey: "PUBLISH_FAILED" });
  });

  it("settles the queued claim when the final access read fails", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst)
      .mockResolvedValueOnce(generatedRequest)
      .mockResolvedValueOnce(generatedRequest)
      .mockRejectedValueOnce(new Error("database read sentinel"));

    const result = await queuePublishForActor(
      {
        requestId: "request-123",
        actorUserId: "collaborator-123",
        source: "portal-ui",
      },
      dependencies,
    ).catch((error: unknown) => error);

    expect(result).toEqual(
      new PortalApiError(
        "PROVIDER_FAILURE",
        "App access could not be confirmed.",
      ),
    );

    const transactionClient = await firstTransactionClient(dependencies);
    expect(transactionClient.publishAttempt.updateMany).toHaveBeenCalledTimes(1);
    expect(transactionClient.appRequest.updateMany).toHaveBeenLastCalledWith({
      where: { id: "request-123", publishStatus: "QUEUED" },
      data: {
        publishStatus: "NOT_STARTED",
        publishErrorSummary: null,
      },
    });
    expect(dependencies.queue!.send).not.toHaveBeenCalled();
    expect((result as Error).message).not.toContain("database read sentinel");
  });

  it("persists the authorized actor for the separate worker", async () => {
    await queuePublishForActor(
      {
        requestId: "request-123",
        actorUserId: "collaborator-123",
        source: "codex-mcp",
      },
      dependencies,
    );

    expect(dependencies.queue!.send).toHaveBeenCalledWith(
      { attemptId: "attempt-123" },
    );
    const transactionClient = await firstTransactionClient(dependencies);
    expect(transactionClient.publishAttempt.create).toHaveBeenCalledWith({ data: {
      appRequestId: "request-123", actorUserId: "collaborator-123", status: "QUEUED", stage: "QUEUED",
    } });
  });

  it("preserves the queued outbox entry when Service Bus delivery fails", async () => {
    vi.mocked(dependencies.queue!.send).mockRejectedValue(new Error("broker timeout"));
    await expect(queuePublishForActor({ requestId: "request-123", actorUserId: "owner-123", source: "portal-ui" }, dependencies)).resolves.toEqual({ attemptId: "attempt-123", status: "QUEUED" });
    const transactionClient = await firstTransactionClient(dependencies);
    expect(transactionClient.publishAttempt.updateMany).not.toHaveBeenCalled();
  });
});

async function firstTransactionClient(dependencies: QueuePublishDependencies) {
  const transaction = vi.mocked(dependencies.prisma.$transaction);
  const implementation = transaction.getMockImplementation();
  if (!implementation) {
    throw new Error("Transaction mock implementation is missing.");
  }

  let captured:
    | Parameters<Parameters<typeof dependencies.prisma.$transaction>[0]>[0]
    | undefined;
  await implementation(async (client) => {
    captured = client;
    return "captured";
  });
  if (!captured) {
    throw new Error("Transaction client was not captured.");
  }
  return captured;
}
