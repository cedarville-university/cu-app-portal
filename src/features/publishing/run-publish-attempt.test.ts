import type { AppRequest, Prisma, PublishAttempt } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { prisma } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { loadAzurePublishConfig } from "./azure/config";
import { DispatchRejected } from "./dispatch";
import { runPublishAttempt } from "./run-publish-attempt";
import { persistPublishProgress } from "./worker-lease";

type PublishAttemptFixture = Pick<PublishAttempt, "id" | "appRequestId"> &
  Partial<PublishAttempt> & { appRequest: Pick<AppRequest, "id"> & Partial<AppRequest> };
const findPublishAttempt = vi.hoisted(() =>
  vi.fn<(args: Prisma.PublishAttemptFindUniqueArgs) => Promise<PublishAttemptFixture | null>>(),
);

vi.mock("./worker-lease", () => ({
  persistPublishProgress: vi.fn().mockResolvedValue(undefined),
  PublishClaimLostError: class extends Error {},
}));

vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(),
}));

vi.mock("@/features/notifications/safe-notify", () => ({
  safeNotifyAppEvent: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    publishAttempt: {
      findUnique: findPublishAttempt,
      findFirst: findPublishAttempt,
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn(),
    },
    $transaction: vi.fn(async callback => callback(prisma)),
    appRequest: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn(),
    },
  },
}));

vi.mock("./azure/config", () => ({
  loadAzurePublishConfig: vi.fn(),
}));

describe("runPublishAttempt", () => {
  const consoleInfo = vi
    .spyOn(console, "info")
    .mockImplementation(() => undefined);
  const consoleError = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);

  beforeEach(() => {
    consoleInfo.mockClear();
    consoleError.mockClear();
    findPublishAttempt.mockReset();
    vi.mocked(prisma.publishAttempt.update).mockReset();
    vi.mocked(prisma.appRequest.update).mockReset();
    vi.mocked(prisma.publishAttempt.updateMany).mockClear();
    vi.mocked(prisma.appRequest.updateMany).mockClear();
    vi.mocked(recordAuditEvent).mockReset();
    vi.mocked(safeNotifyAppEvent).mockReset();
    vi.mocked(loadAzurePublishConfig).mockReset();
    vi.mocked(persistPublishProgress).mockClear();
  });

  it("leaves an uncertain dispatch active for recovery instead of making it retryable", async () => {
    findPublishAttempt.mockResolvedValue({ id: "attempt-123", appRequestId: "request-123", appRequest: { id: "request-123" } });
    const claim = { attemptId: "attempt-123", token: "worker" };
    await expect(runPublishAttempt("attempt-123", {
      provisionInfrastructure: vi.fn().mockResolvedValue({}),
      deployRepository: vi.fn(async (_id, options) => {
        await options?.onWorkflowDispatching?.();
        throw new Error("dispatch response lost");
      }),
      verifyDeployment: vi.fn(),
    }, undefined, claim)).rejects.toThrow("dispatch response lost");
    expect(persistPublishProgress).toHaveBeenCalledWith(claim, "request-123", { dispatchStartedAt: expect.any(Date) }, undefined);
    expect(vi.mocked(persistPublishProgress).mock.calls.some(([, , data]) => data.status === "FAILED")).toBe(false);
  });

  it("closes and notifies a definitive rejection even after dispatch began", async () => {
    findPublishAttempt.mockResolvedValue({ id: "attempt", appRequestId: "app", appRequest: { id: "app" } });
    await expect(runPublishAttempt("attempt", {
      provisionInfrastructure: vi.fn().mockResolvedValue({}),
      deployRepository: async (_id, options) => {
        await options?.onWorkflowDispatching?.("github.sha");
        throw new DispatchRejected("Provider error");
      },
      verifyDeployment: vi.fn(),
    }, undefined, { attemptId: "attempt", token: "worker" })).rejects.toThrow("GitHub rejected");
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ workerToken: "worker" }),
      data: expect.objectContaining({ status: "FAILED", notificationOutcome: "FAILED" }),
    }));
    expect(safeNotifyAppEvent).toHaveBeenCalledExactlyOnceWith({ appRequestId: "app", eventKey: "PUBLISH_FAILED" });
  });

  it("saves an identified workflow before the runtime can be interrupted", async () => {
    findPublishAttempt.mockResolvedValue({ id: "attempt-123", appRequestId: "request-123", appRequest: { id: "request-123" } });
    const claim = { attemptId: "attempt-123", token: "worker" };
    await expect(runPublishAttempt("attempt-123", {
      provisionInfrastructure: vi.fn().mockResolvedValue({}),
      deployRepository: async (_id, options) => {
        await options?.onWorkflowDispatching?.();
        await options?.onWorkflowRunIdentified?.({ publishUrl: "https://app.example", githubWorkflowRunId: "44813226748", githubWorkflowRunUrl: "https://github.com/org/app/actions/runs/44813226748" });
        throw new Error("runtime interrupted");
      },
      verifyDeployment: vi.fn(),
    }, undefined, claim)).rejects.toThrow("runtime interrupted");
    expect(persistPublishProgress).toHaveBeenCalledWith(claim, "request-123", { githubWorkflowRunId: "44813226748", githubWorkflowRunUrl: "https://github.com/org/app/actions/runs/44813226748", deploymentStartedAt: expect.any(Date) }, undefined);
  });

  it("moves a queued publish attempt through provisioning, deploy, and success", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-123",
      appRequestId: "request-123",
      appRequest: {
        id: "request-123",
      },
    });

    await runPublishAttempt("attempt-123", {
      provisionInfrastructure: vi.fn().mockResolvedValue({
        azureResourceGroup: "rg-cu-apps-published",
        azureAppServicePlan: "asp-cu-apps-published",
        azureWebAppName: "app-campus-dashboard",
        azurePostgresServer: "psql-cu-apps-published",
        azureDatabaseName: "db_campus_dashboard",
        azureKeyVaultName: null,
        azureKeyVaultUri: null,
        azureDefaultHostName: "campus-dashboard.azurewebsites.net",
        primaryPublishUrl: "https://campus-dashboard.azurewebsites.net",
      }),
      deployRepository: vi.fn().mockResolvedValue({
        publishUrl: "https://campus-dashboard.azurewebsites.net",
        githubWorkflowRunId: "123456789",
        githubWorkflowRunUrl:
          "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
      }),
      verifyDeployment: vi.fn().mockResolvedValue({
        verifiedAt: new Date("2026-04-30T12:00:00.000Z"),
      }),
    });

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "request-123" },
      data: expect.objectContaining({
        publishStatus: "PROVISIONING",
      }),
    });
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "request-123" },
      data: expect.objectContaining({
        publishStatus: "DEPLOYING",
      }),
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-123" }),
      data: expect.objectContaining({
        publishStatus: "SUCCEEDED",
        publishWarningSummary: null,
        publishUrl: "https://campus-dashboard.azurewebsites.net",
        publishingSetupStatus: "READY",
        publishingSetupErrorSummary: null,
      }),
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-123",
      eventKey: "PUBLISH_SUCCEEDED",
    });
  });

  it("persists a verification warning while marking the app published", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-123", appRequestId: "request-123", appRequest: { id: "request-123" },
    });
    const warningSummary = "Published with a warning: /api/health is missing. The root path returned HTTP 200.";
    await runPublishAttempt("attempt-123", {
      provisionInfrastructure: vi.fn().mockResolvedValue({}),
      deployRepository: vi.fn().mockResolvedValue({ publishUrl: "https://app.example.test" }),
      verifyDeployment: vi.fn().mockResolvedValue({ verifiedAt: new Date(), warningSummary }),
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-123" }),
      data: expect.objectContaining({ publishStatus: "SUCCEEDED", publishWarningSummary: warningSummary, publishErrorSummary: null }),
    });
  });

  it("stores durable azure target and workflow metadata when publishing succeeds", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-123",
      appRequestId: "request-123",
      appRequest: {
        id: "request-123",
        azureWebAppName: "app-campus-dashboard-clx9abc1",
      },
    });

    await runPublishAttempt("attempt-123", {
      provisionInfrastructure: vi.fn().mockResolvedValue({
        azureResourceGroup: "rg-cu-apps-published",
        azureAppServicePlan: "asp-cu-apps-published",
        azureWebAppName: "app-campus-dashboard-clx9abc1",
        azurePostgresServer: "psql-cu-apps-published",
        azureDatabaseName: "db_campus_dashboard_clx9abc1",
        azureKeyVaultName: null,
        azureKeyVaultUri: null,
        azureDefaultHostName: "app-campus-dashboard-clx9abc1.azurewebsites.net",
        primaryPublishUrl:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      }),
      deployRepository: vi.fn().mockResolvedValue({
        publishUrl: "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
        githubWorkflowRunId: "123456789",
        githubWorkflowRunUrl:
          "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
      }),
      verifyDeployment: vi.fn().mockResolvedValue({
        verifiedAt: new Date("2026-04-30T12:00:00.000Z"),
      }),
    });

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "request-123" },
      data: expect.objectContaining({
        azureResourceGroup: "rg-cu-apps-published",
        azureAppServicePlan: "asp-cu-apps-published",
        azureWebAppName: "app-campus-dashboard-clx9abc1",
        azurePostgresServer: "psql-cu-apps-published",
        azureDatabaseName: "db_campus_dashboard_clx9abc1",
        azureDefaultHostName: "app-campus-dashboard-clx9abc1.azurewebsites.net",
        primaryPublishUrl:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      }),
    });
    expect(vi.mocked(prisma.appRequest.update).mock.calls[1][0].data).not.toHaveProperty("azureKeyVaultName");
    expect(vi.mocked(prisma.appRequest.update).mock.calls[1][0].data).not.toHaveProperty("azureKeyVaultUri");
    expect(prisma.publishAttempt.update).toHaveBeenCalledWith({
      where: { id: "attempt-123" },
      data: expect.objectContaining({
        githubWorkflowRunId: "123456789",
        githubWorkflowRunUrl:
          "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
        deploymentStartedAt: expect.any(Date),
      }),
    });
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "attempt-123" }),
      data: expect.objectContaining({
        status: "SUCCEEDED",
        stage: "COMPLETED",
        verifiedAt: new Date("2026-04-30T12:00:00.000Z"),
      }),
    });
  });

  it("logs publish worker task lifecycle details", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-123",
      appRequestId: "request-123",
      appRequest: {
        id: "request-123",
      },
    });

    await runPublishAttempt("attempt-123", {
      provisionInfrastructure: vi.fn().mockResolvedValue({
        azureResourceGroup: "rg-cu-apps-published",
        azureAppServicePlan: "asp-cu-apps-published",
        azureWebAppName: "app-campus-dashboard-clx9abc1",
        azurePostgresServer: "psql-cu-apps-published",
        azureDatabaseName: "db_campus_dashboard_clx9abc1",
        azureKeyVaultName: null,
        azureKeyVaultUri: null,
        azureDefaultHostName: "app-campus-dashboard-clx9abc1.azurewebsites.net",
        primaryPublishUrl:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      }),
      deployRepository: vi.fn().mockResolvedValue({
        publishUrl: "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
        githubWorkflowRunId: "123456789",
        githubWorkflowRunUrl:
          "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
      }),
      verifyDeployment: vi.fn().mockResolvedValue({
        verifiedAt: new Date("2026-04-30T12:00:00.000Z"),
      }),
    });

    expect(consoleInfo).toHaveBeenCalledWith("[publish-worker]", "started", {
      publishAttemptId: "attempt-123",
      requestId: "request-123",
    });
    expect(consoleInfo).toHaveBeenCalledWith(
      "[publish-worker]",
      "provisioning started",
      {
        publishAttemptId: "attempt-123",
        requestId: "request-123",
      },
    );
    expect(consoleInfo).toHaveBeenCalledWith(
      "[publish-worker]",
      "provisioning completed",
      expect.objectContaining({
        publishAttemptId: "attempt-123",
        requestId: "request-123",
        azureWebAppName: "app-campus-dashboard-clx9abc1",
      }),
    );
    expect(consoleInfo).toHaveBeenCalledWith(
      "[publish-worker]",
      "deployment started",
      {
        publishAttemptId: "attempt-123",
        requestId: "request-123",
      },
    );
    expect(consoleInfo).toHaveBeenCalledWith(
      "[publish-worker]",
      "deployment completed",
      expect.objectContaining({
        publishAttemptId: "attempt-123",
        requestId: "request-123",
        githubWorkflowRunId: "123456789",
      }),
    );
    expect(consoleInfo).toHaveBeenCalledWith(
      "[publish-worker]",
      "verification started",
      {
        publishAttemptId: "attempt-123",
        requestId: "request-123",
        publishUrl: "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
      },
    );
    expect(consoleInfo).toHaveBeenCalledWith(
      "[publish-worker]",
      "verification completed",
      {
        publishAttemptId: "attempt-123",
        requestId: "request-123",
        verifiedAt: new Date("2026-04-30T12:00:00.000Z"),
      },
    );
    expect(consoleInfo).toHaveBeenCalledWith("[publish-worker]", "succeeded", {
      publishAttemptId: "attempt-123",
      requestId: "request-123",
      publishUrl: "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
    });
  });

  it("classifies setup failures before deployment dispatch", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-456",
      appRequestId: "request-456",
      appRequest: {
        id: "request-456",
      },
    });
    const deployRepository = vi.fn();

    await expect(
      runPublishAttempt("attempt-456", {
        provisionInfrastructure: vi.fn().mockRejectedValue(
          new Error("azure permission denied"),
        ),
        deployRepository,
        verifyDeployment: vi.fn(),
      }),
    ).rejects.toThrow(
      "Publishing setup failed: Publishing setup needs to be repaired.",
    );

    expect(deployRepository).not.toHaveBeenCalled();
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "attempt-456" }),
      data: expect.objectContaining({
        status: "FAILED",
        stage: "FAILED",
        errorSummary:
          "Publishing setup failed: Publishing setup needs to be repaired.",
      }),
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-456" }),
      data: {
        publishStatus: "FAILED",
        publishErrorSummary:
          "Publishing setup failed: Publishing setup needs to be repaired.",
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary: "Publishing setup needs to be repaired.",
      },
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-456",
      eventKey: "PUBLISH_FAILED",
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-456",
      eventKey: "PUBLISHING_SETUP_NEEDS_REPAIR",
    });
    expect(consoleError).toHaveBeenCalledWith("[publish-worker]", "failed", {
      publishAttemptId: "attempt-456",
      requestId: "request-456",
      errorSummary:
        "Publishing setup failed: Publishing setup needs to be repaired.",
    });
  });

  it("notifies when publishing setup becomes blocked", async () => {
    const graph403 = new Error(
      'Microsoft Graph request failed: 403 {"error":{"code":"Authorization_RequestDenied","message":"Insufficient privileges to complete the operation.","innerError":{"request-id":"graph-request-123"}}}',
    );
    findPublishAttempt.mockResolvedValue({
      id: "attempt-blocked",
      appRequestId: "request-blocked",
      appRequest: {
        id: "request-blocked",
      },
    });

    await expect(
      runPublishAttempt("attempt-blocked", {
        provisionInfrastructure: vi.fn().mockRejectedValue(graph403),
        deployRepository: vi.fn(),
        verifyDeployment: vi.fn(),
      }),
    ).rejects.toThrow(
      "Publishing setup failed: Microsoft Graph permission is missing for Entra publishing setup.",
    );

    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-blocked" }),
      data: {
        publishStatus: "FAILED",
        publishErrorSummary:
          "Publishing setup failed: Microsoft Graph permission is missing for Entra publishing setup.",
        publishingSetupStatus: "BLOCKED",
        publishingSetupErrorSummary:
          "Microsoft Graph permission is missing for Entra publishing setup.",
      },
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-blocked",
      eventKey: "PUBLISH_FAILED",
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-blocked",
      eventKey: "PUBLISHING_SETUP_BLOCKED",
    });
  });

  it("classifies deployRepository failures before the dispatch hook runs", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-654",
      appRequestId: "request-654",
      appRequest: {
        id: "request-654",
      },
    });

    await expect(
      runPublishAttempt("attempt-654", {
        provisionInfrastructure: vi.fn().mockResolvedValue({
          azureResourceGroup: "rg-cu-apps-published",
          azureAppServicePlan: "asp-cu-apps-published",
          azureWebAppName: "app-campus-dashboard-clx9abc1",
          azurePostgresServer: "psql-cu-apps-published",
          azureDatabaseName: "db_campus_dashboard_clx9abc1",
          azureKeyVaultName: null,
          azureKeyVaultUri: null,
          azureDefaultHostName:
            "app-campus-dashboard-clx9abc1.azurewebsites.net",
          primaryPublishUrl:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
        }),
        deployRepository: vi.fn().mockRejectedValue(
          new Error("github secret write denied"),
        ),
        verifyDeployment: vi.fn(),
      }),
    ).rejects.toThrow(
      "Publishing setup failed: Publishing setup needs to be repaired.",
    );

    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-654" }),
      data: {
        publishStatus: "FAILED",
        publishErrorSummary:
          "Publishing setup failed: Publishing setup needs to be repaired.",
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary: "Publishing setup needs to be repaired.",
      },
    });
  });

  it("uses deploy setup step context when classifying pre-dispatch Graph failures", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-655",
      appRequestId: "request-655",
      appRequest: {
        id: "request-655",
      },
    });
    const graph403 = new Error(
      'Microsoft Graph request failed: 403 {"error":{"code":"Authorization_RequestDenied","message":"Insufficient privileges to complete the operation.","innerError":{"request-id":"graph-request-456"}}}',
    );

    await expect(
      runPublishAttempt("attempt-655", {
        provisionInfrastructure: vi.fn().mockResolvedValue({
          azureResourceGroup: "rg-cu-apps-published",
          azureAppServicePlan: "asp-cu-apps-published",
          azureWebAppName: "app-campus-dashboard-clx9abc1",
          azurePostgresServer: "psql-cu-apps-published",
          azureDatabaseName: "db_campus_dashboard_clx9abc1",
          azureKeyVaultName: null,
          azureKeyVaultUri: null,
          azureDefaultHostName:
            "app-campus-dashboard-clx9abc1.azurewebsites.net",
          primaryPublishUrl:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
        }),
        deployRepository: vi
          .fn()
          .mockImplementation(async (_appRequestId, options) => {
            options?.onSetupStep?.("github_federated_credential");
            throw graph403;
          }),
        verifyDeployment: vi.fn(),
      }),
    ).rejects.toThrow(
      "Publishing setup failed: Publishing credentials are out of date and need to be refreshed.",
    );

    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-655" }),
      data: {
        publishStatus: "FAILED",
        publishErrorSummary:
          "Publishing setup failed: Publishing credentials are out of date and need to be refreshed.",
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary:
          "Publishing credentials are out of date and need to be refreshed.",
      },
    });
  });

  it("does not classify failures after deployment dispatch", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-789",
      appRequestId: "request-789",
      appRequest: {
        id: "request-789",
      },
    });

    await expect(
      runPublishAttempt("attempt-789", {
        provisionInfrastructure: vi.fn().mockResolvedValue({
          azureResourceGroup: "rg-cu-apps-published",
          azureAppServicePlan: "asp-cu-apps-published",
          azureWebAppName: "app-campus-dashboard-clx9abc1",
          azurePostgresServer: "psql-cu-apps-published",
          azureDatabaseName: "db_campus_dashboard_clx9abc1",
          azureKeyVaultName: null,
          azureKeyVaultUri: null,
          azureDefaultHostName:
            "app-campus-dashboard-clx9abc1.azurewebsites.net",
          primaryPublishUrl:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
        }),
        deployRepository: vi
          .fn()
          .mockImplementation(async (_appRequestId, options) => {
            options?.onWorkflowDispatched?.();

            return {
              publishUrl:
                "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
              githubWorkflowRunId: "123456789",
              githubWorkflowRunUrl:
                "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
            };
          }),
        verifyDeployment: vi.fn().mockRejectedValue(
          new Error("deployment unhealthy"),
        ),
      }),
    ).rejects.toThrow(
      "Publishing failed after deployment started. Try again or share the support reference with the portal support team.",
    );

    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-789" }),
      data: {
        publishStatus: "FAILED",
        publishErrorSummary:
          "Publishing failed after deployment started. Try again or share the support reference with the portal support team.",
      },
    });
  });

  it("does not classify deployRepository failures after the dispatch hook runs", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-987",
      appRequestId: "request-987",
      appRequest: {
        id: "request-987",
      },
    });

    await expect(
      runPublishAttempt("attempt-987", {
        provisionInfrastructure: vi.fn().mockResolvedValue({
          azureResourceGroup: "rg-cu-apps-published",
          azureAppServicePlan: "asp-cu-apps-published",
          azureWebAppName: "app-campus-dashboard-clx9abc1",
          azurePostgresServer: "psql-cu-apps-published",
          azureDatabaseName: "db_campus_dashboard_clx9abc1",
          azureKeyVaultName: null,
          azureKeyVaultUri: null,
          azureDefaultHostName:
            "app-campus-dashboard-clx9abc1.azurewebsites.net",
          primaryPublishUrl:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net",
        }),
        deployRepository: vi
          .fn()
          .mockImplementation(async (_appRequestId, options) => {
            options?.onWorkflowDispatched?.();
            throw new Error("workflow run was not detected");
          }),
        verifyDeployment: vi.fn(),
      }),
    ).rejects.toThrow(
      "Publishing failed after deployment started. Try again or share the support reference with the portal support team.",
    );

    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-987" }),
      data: {
        publishStatus: "FAILED",
        publishErrorSummary:
          "Publishing failed after deployment started. Try again or share the support reference with the portal support team.",
      },
    });
  });

  it("marks the attempt and request failed when default runtime construction throws", async () => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-123",
      appRequestId: "request-123",
      appRequest: {
        id: "request-123",
      },
    });
    vi.mocked(loadAzurePublishConfig).mockImplementation(() => {
      throw new Error("missing azure config");
    });

    await expect(runPublishAttempt("attempt-123")).rejects.toThrow(
      "Publishing setup failed: Publishing setup needs to be repaired.",
    );

    expect(prisma.publishAttempt.update).toHaveBeenCalledWith({
      where: { id: "attempt-123" },
      data: expect.objectContaining({
        status: "RUNNING",
        stage: "PROVISIONING",
      }),
    });
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "request-123" },
      data: {
        publishStatus: "PROVISIONING",
        publishErrorSummary: null,
      },
    });
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "attempt-123" }),
      data: expect.objectContaining({
        status: "FAILED",
        stage: "FAILED",
        errorSummary:
          "Publishing setup failed: Publishing setup needs to be repaired.",
      }),
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-123" }),
      data: {
        publishStatus: "FAILED",
        publishErrorSummary:
          "Publishing setup failed: Publishing setup needs to be repaired.",
        publishingSetupStatus: "NEEDS_REPAIR",
        publishingSetupErrorSummary: "Publishing setup needs to be repaired.",
      },
    });
    expect(recordAuditEvent).toHaveBeenCalledWith("PUBLISH_FAILED", {
      requestId: "request-123",
      publishAttemptId: "attempt-123",
      error: "Publishing setup failed: Publishing setup needs to be repaired.",
    });
  });

  it.each([
    ["access denial", new Error("App request not found.")],
    ["access read error", new Error("database access sentinel")],
  ])("settles a queued attempt when final %s prevents provider work", async (_label, accessError) => {
    findPublishAttempt.mockResolvedValue({
      id: "attempt-auth",
      appRequestId: "request-auth",
      appRequest: { id: "request-auth" },
    });
    const provisionInfrastructure = vi.fn();

    const result = await runPublishAttempt(
      "attempt-auth",
      {
        provisionInfrastructure,
        deployRepository: vi.fn(),
        verifyDeployment: vi.fn(),
      },
      vi.fn().mockRejectedValue(accessError),
    ).catch((error: unknown) => error);

    expect(provisionInfrastructure).not.toHaveBeenCalled();
    expect(prisma.publishAttempt.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "attempt-auth" }),
      data: expect.objectContaining({
        status: "FAILED",
        stage: "FAILED",
        errorSummary:
          "Publishing stopped because app access could not be confirmed.",
      }),
    });
    expect(prisma.appRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: "request-auth" }),
      data: {
        publishStatus: "FAILED",
        publishErrorSummary:
          "Publishing stopped because app access could not be confirmed.",
      },
    });
    expect(result).toEqual(
      new Error("Publishing stopped because app access could not be confirmed."),
    );
    expect(JSON.stringify(result)).not.toContain("sentinel");
  });

  it("never exposes raw provider details in logs, persistence, audit, or returned errors", async () => {
    const sentinel = "SENTINEL_PROVIDER_SECRET";
    findPublishAttempt.mockResolvedValue({
      id: "attempt-safe",
      appRequestId: "request-safe",
      appRequest: { id: "request-safe" },
    });

    const result = await runPublishAttempt("attempt-safe", {
      provisionInfrastructure: vi
        .fn()
        .mockRejectedValue(new Error(`provider token=${sentinel}`)),
      deployRepository: vi.fn(),
      verifyDeployment: vi.fn(),
    }).catch((error: unknown) => error);

    const observableData = JSON.stringify({
      logs: consoleError.mock.calls,
      attemptWrites: vi.mocked(prisma.publishAttempt.update).mock.calls,
      appWrites: vi.mocked(prisma.appRequest.update).mock.calls,
      audits: vi.mocked(recordAuditEvent).mock.calls,
      result,
    });
    expect(observableData).not.toContain(sentinel);
    expect(result).toEqual(
      new Error(
        "Publishing setup failed: Publishing setup needs to be repaired.",
      ),
    );
  });
});
