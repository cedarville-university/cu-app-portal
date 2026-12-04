// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveTemplateBySlug, serializeTemplateForStorage } from "@/features/templates/catalog";
import type { CreateAppRequestInput } from "./types";
import {
  createGeneratedApp,
  type CreateGeneratedAppDependencies,
} from "./create-generated-app";

const validInput: CreateAppRequestInput = {
  templateSlug: "public-information-page",
  appName: "Campus Dashboard",
  description: "Shows campus information.",
  hostingTarget: "Azure App Service",
  databaseProvider: "none",
  entraLogin: false,
};

const template = getActiveTemplateBySlug(validInput.templateSlug)!;

function createDependencies(): CreateGeneratedAppDependencies {
  return {
    getActiveTemplateBySlug: vi.fn(() => template),
    serializeTemplateForStorage: vi.fn(() => serializeTemplateForStorage(template)),
    prisma: {
      template: { upsert: vi.fn().mockResolvedValue({ id: "template-1" }) },
      appRequest: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: "request-1" }),
        update: vi.fn().mockResolvedValue({}),
      },
    } as unknown as CreateGeneratedAppDependencies["prisma"],
    createSupportReference: vi.fn(() => "SUP-20260901-ABC123"),
    buildSourceSnapshot: vi.fn().mockResolvedValue({ "README.md": "# Campus" }),
    getE2EManagedRepositoryBootstrap: vi.fn(() => null),
    bootstrapManagedRepository: vi.fn().mockResolvedValue({
      provider: "GITHUB",
      owner: "cedarville-it",
      name: "campus-dashboard-request-1",
      url: "https://github.com/cedarville-it/campus-dashboard-request-1",
      defaultBranch: "main",
      visibility: "private",
    }),
    recordAuditEvent: vi.fn().mockResolvedValue(undefined),
    safeNotifyAppEvent: vi.fn().mockResolvedValue(undefined),
  };
}

describe("createGeneratedApp", () => {
  let dependencies: CreateGeneratedAppDependencies;
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    dependencies = createDependencies();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
  });

  it("rejects a name already used by any app before generating sources", async () => {
    vi.mocked(dependencies.prisma.appRequest.findFirst).mockResolvedValue({ id: "other-app" } as never);
    await expect(createGeneratedApp({ actorUserId: "user-1", input: { ...validInput, appName: " campus dashboard " }, source: "portal-ui" }, dependencies)).rejects.toMatchObject({ code: "CONFLICT", message: "That app name is already in use. Please try another name." });
    expect(dependencies.prisma.appRequest.findFirst).toHaveBeenCalledWith({ where: { appName: { equals: "campus dashboard", mode: "insensitive" } }, select: { id: true } });
    expect(dependencies.prisma.appRequest.create).not.toHaveBeenCalled();
    expect(dependencies.buildSourceSnapshot).not.toHaveBeenCalled();
  });

  it("saves a trimmed name and normalized key for new apps", async () => {
    await createGeneratedApp({ actorUserId: "user-1", input: { ...validInput, appName: " Campus Dashboard " }, source: "portal-ui" }, dependencies);
    expect(dependencies.prisma.appRequest.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ appName: "Campus Dashboard", appNameKey: "campus dashboard" }) }));
  });

  it("returns a safe conflict if another request claims the name first", async () => {
    vi.mocked(dependencies.prisma.appRequest.create).mockRejectedValue({ code: "P2002", meta: { target: ["appNameKey"] } });
    await expect(createGeneratedApp({ actorUserId: "user-1", input: validInput, source: "portal-ui" }, dependencies)).rejects.toMatchObject({ code: "CONFLICT", message: "That app name is already in use. Please try another name." });
    expect(dependencies.buildSourceSnapshot).not.toHaveBeenCalled();
  });

  it("does not disguise unrelated database failures as name conflicts", async () => {
    const error = { code: "P2002", meta: { target: ["id"] } };
    vi.mocked(dependencies.prisma.appRequest.create).mockRejectedValue(error);
    await expect(createGeneratedApp({ actorUserId: "user-1", input: validInput, source: "portal-ui" }, dependencies)).rejects.toBe(error);
  });

  it("creates a managed repository for the explicit actor without publishing", async () => {
    const result = await createGeneratedApp(
      {
        actorUserId: "user-1",
        input: validInput,
        source: "codex-mcp",
        portalOperation: "create_app",
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
      },
      dependencies,
    );

    expect(result).toEqual({
      requestId: "request-1",
      supportReference: "SUP-20260901-ABC123",
      generationStatus: "SUCCEEDED",
      repositoryStatus: "READY",
      repositoryUrl:
        "https://github.com/cedarville-it/campus-dashboard-request-1",
    });
    expect(dependencies.prisma.appRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user-1",
          publishStatus: "NOT_STARTED",
        }),
      }),
    );
    expect(dependencies.recordAuditEvent).toHaveBeenCalledWith(
      "REPOSITORY_BOOTSTRAP_REQUESTED",
      expect.objectContaining({
        actorUserId: "user-1",
        source: "codex-mcp",
        requestId: "request-1",
        supportReference: "SUP-20260901-ABC123",
        operation: "create_app",
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
      }),
    );
    expect(dependencies.safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-1",
      eventKey: "REPOSITORY_READY",
      actorUserId: "user-1",
      directRecipientUserIds: ["user-1"],
    });
  });

  it("records a safe repository failure after source generation succeeds", async () => {
    dependencies.bootstrapManagedRepository = vi
      .fn()
      .mockRejectedValue(new Error("GitHub provider secret=REPO_PROVIDER_SECRET"));

    const result = await createGeneratedApp(
      { actorUserId: "user-1", input: validInput, source: "portal-ui" },
      dependencies,
    );

    expect(result).toEqual({
      requestId: "request-1",
      supportReference: "SUP-20260901-ABC123",
      generationStatus: "SUCCEEDED",
      repositoryStatus: "FAILED",
      repositoryUrl: null,
    });
    expect(dependencies.prisma.appRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          repositoryStatus: "FAILED",
          publishErrorSummary: expect.not.stringContaining("provider detail"),
        }),
      }),
    );
    expect(dependencies.safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "request-1",
      eventKey: "REPOSITORY_FAILED",
      actorUserId: "user-1",
      directRecipientUserIds: ["user-1"],
    });
    expect(consoleError).toHaveBeenCalledWith(
      "Managed repository bootstrap failed",
      {
        requestId: "request-1",
        supportReference: "SUP-20260901-ABC123",
        source: "portal-ui",
        failureStage: "repository-bootstrap",
      },
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      "REPO_PROVIDER_SECRET",
    );
  });

  it("records a safe source-generation failure without bootstrapping a repository", async () => {
    dependencies.buildSourceSnapshot = vi
      .fn()
      .mockRejectedValue(
        new Error("template source: secret=SOURCE_PROVIDER_SECRET"),
      );

    const result = await createGeneratedApp(
      { actorUserId: "user-1", input: validInput, source: "portal-ui" },
      dependencies,
    );

    expect(result).toEqual({
      requestId: "request-1",
      supportReference: "SUP-20260901-ABC123",
      generationStatus: "FAILED",
      repositoryStatus: "FAILED",
      repositoryUrl: null,
    });
    expect(dependencies.bootstrapManagedRepository).not.toHaveBeenCalled();
    expect(dependencies.prisma.appRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          generationStatus: "FAILED",
          repositoryStatus: "FAILED",
          publishErrorSummary: expect.not.stringContaining("provider-detail"),
        }),
      }),
    );
    expect(consoleError).toHaveBeenCalledWith(
      "Generated app source build failed",
      {
        requestId: "request-1",
        supportReference: "SUP-20260901-ABC123",
        source: "portal-ui",
        failureStage: "source-generation",
      },
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      "SOURCE_PROVIDER_SECRET",
    );
  });

  it("rejects when the selected template disappears before creation", async () => {
    dependencies.getActiveTemplateBySlug = vi.fn(() => null);

    await expect(
      createGeneratedApp(
        { actorUserId: "user-1", input: validInput, source: "portal-ui" },
        dependencies,
      ),
    ).rejects.toThrow("Template not found.");

    expect(dependencies.prisma.appRequest.create).not.toHaveBeenCalled();
  });
});
