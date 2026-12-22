import { prisma } from "@/lib/db";
import { InMemoryPortalOperationStore } from "@/test/portal-operation-store";
import { executeIdempotentMutationWithMetadata } from "@/features/portal-api/idempotency";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PortalAppSummary } from "@/features/app-requests/portal-summary";
import { PortalApiError } from "@/features/portal-api/errors";
import type { PortalActor } from "@/features/portal-api/principal";
import { getActiveTemplateBySlug } from "@/features/templates/catalog";
import { createAppToolInputSchema } from "./tools/create-app";
import { getAppToolInputSchema } from "./tools/get-app";
import { getPublishStatusToolInputSchema } from "./tools/get-publish-status";
import { listAppTemplatesToolInputSchema } from "./tools/list-app-templates";
import { listMyAppsToolInputSchema } from "./tools/list-my-apps";
import { publishAppToAzureToolInputSchema } from "./tools/publish-app-to-azure";
import { repairPublishingSetupToolInputSchema } from "./tools/repair-publishing-setup";
import { requestGitHubAccessToolInputSchema } from "./tools/request-github-access";
import { retryPublishToolInputSchema } from "./tools/retry-publish";
import { PORTAL_TOOL_NAMES } from "./tool-catalog";
import {
  createPortalMcpHandler,
  registerPortalTools,
  type PortalMcpDependencies,
  type PortalMcpServer,
} from "./server";

const actor: PortalActor = {
  userId: "user-1",
  entraOid: "entra-1",
  email: "employee@cedarville.edu",
  displayName: "Portal User",
  isAdmin: false,
};

const managedApp: PortalAppSummary = {
  database: { provider: "none", provisioningStatus: "NOT_SELECTED", evidenceSource: "recorded_setup", checkedAt: null,
    addDatabase: { allowed: true, operation: "PROVISION", reason: null, nextAction: "add_app_database" } },
  id: "app-1",
  appName: "Example app",
  template: { slug: "web-app", name: "Custom Web App" },
  sourceOfTruth: "PORTAL_MANAGED_REPO",
  generationStatus: "SUCCEEDED",
  repositoryStatus: "READY",
  publishingSetupStatus: "READY",
  publishStatus: "NOT_STARTED",
  repositoryAccess: { status: "NOT_REQUESTED", note: null },
  repository: {
    url: "https://github.com/cedarville/app-1",
    defaultBranch: "main",
  },
  supportReference: "SUPPORT-1",
  latestAttempt: null,
  liveUrl: null,
  allowedNextActions: [
    "request_github_access",
    "publish_app_to_azure",
    "open_portal_for_advanced_management",
  ],
};

type RegisteredTool = {
  config: {
    title?: string;
    description?: string;
    annotations?: Record<string, boolean>;
    inputSchema?: { safeParse(value: unknown): { success: boolean } };
  };
  handler: (input: Record<string, unknown>) => Promise<unknown>;
};

function fakeServer() {
  const tools = new Map<string, RegisteredTool>();
  const server = {
    registerTool(
      name: string,
      config: RegisteredTool["config"],
      handler: RegisteredTool["handler"],
    ) {
      tools.set(name, { config, handler });
      return {};
    },
  } as unknown as PortalMcpServer;

  return { server, tools };
}

function dependencies(): PortalMcpDependencies {
  return {
    verifyAppDatabase: vi.fn() as PortalMcpDependencies["verifyAppDatabase"],
    getAppDiagnostics: vi.fn() as PortalMcpDependencies["getAppDiagnostics"],
    restartApp: vi.fn() as PortalMcpDependencies["restartApp"],
    getImportLoginGuidance: vi.fn().mockResolvedValue({ required: true, framework: "nextjs", requirements: ["Use a public /login page"], updatePrompt: "Inspect and update the app", reviewInstructions: "Review code and tests before first publish" }),
    reviewImportedAppLogin: vi.fn().mockResolvedValue({ appId: "app-1", status: "REVIEWED", commitSha: "a".repeat(40) }),
    adoptExistingApp: vi.fn(async () => ({ requestId: "app-1" })),
    getAppImportStatus: vi.fn() as PortalMcpDependencies["getAppImportStatus"],
    prepareExistingAppForActor: vi.fn(),
    verifyExistingAppPreparationForActor: vi.fn(),
    getMyProfile: vi.fn(async () => ({ displayName: actor.displayName, email: actor.email, githubUsername: "portal-user" })),
    setMyGitHubUsername: vi.fn(async (_actor, githubUsername) => ({ githubUsername })),
    authorizeEnvironmentApp: vi.fn().mockResolvedValue({ id: "app-1" }) as PortalMcpDependencies["authorizeEnvironmentApp"],
    getAppEnvironment: vi.fn().mockResolvedValue({ appId: "app-1", variables: [], nextOffset: null, evidence: "Saved settings" }),
    setAppEnvironment: vi.fn().mockResolvedValue({ appId: "app-1", keys: ["APP_TITLE"], application: "next_publish" }),
    adminListApps: vi.fn(async () => ({ apps: [], nextOffset: null })),
    adminFindUsers: vi.fn(async () => ({ users: [], nextOffset: null })),
    adminDebugApp: vi.fn() as PortalMcpDependencies["adminDebugApp"],
    adminGetAppLogs: vi.fn<PortalMcpDependencies["adminGetAppLogs"]>(async () => ({ appId: "app-1", attemptId: null, collectedAt: "2026-10-25T00:00:00Z", sources: [], nextCursor: null })),
    listPortalTemplateSummaries: vi.fn<PortalMcpDependencies["listPortalTemplateSummaries"]>(() => [
      {
        slug: "web-app",
        applicationKind: "web-app",
        authenticationMode: "browser",
        name: "Custom Web App",
        description: "A full-stack starter.",
        decisionSummary: "Use this for a custom app.",
        bestFor: ["Forms"],
        category: "developer",
        hostingTarget: "Azure App Service",
        database: { mode: "optional", options: ["postgresql", "none"] },
        audience: { cedarville: true, public: true },
      },
    ]),
    listOwnedAppSummaries: vi.fn(async () => [managedApp]),
    createGeneratedApp: vi.fn(async () => ({
      requestId: "app-1",
      supportReference: "SUPPORT-1",
      generationStatus: "SUCCEEDED" as const,
      repositoryStatus: "READY" as const,
      repositoryUrl: "https://github.com/cedarville/app-1",
    })),
    getAccessibleAppSummary: vi.fn(async () => managedApp),
    getAccessiblePublishAttemptSummary: vi.fn(async () => ({
      id: "attempt-1",
      appId: "app-1",
      status: "RUNNING" as const,
      stage: "DEPLOYING" as const,
      workflowUrl: "https://github.com/cedarville/app-1/actions/runs/1",
      startedAt: new Date("2026-09-01T12:00:00.000Z"),
      finishedAt: null,
    })),
    grantRepositoryAccessForActor: vi.fn(async () => ({
      status: "GRANTED" as const,
      note: "GitHub access is ready.",
      githubUsername: "portal-user",
    })),
    queuePublishForActor: vi.fn(async () => ({
      attemptId: "attempt-1",
      status: "QUEUED" as const,
    })),
    repairPublishingSetupForActor: vi.fn(async () => ({
      status: "READY" as const,
    })),
    addAppDatabaseForActor: vi.fn(async () => ({ status: "READY" as const, additionOutcome: "PROVISIONED" as const })),
    refreshAppStatusForActor: vi.fn().mockResolvedValue({ outcome: "RECONCILED", observedAt: "2026-12-01T12:00:00Z", attemptId: "attempt-1", deploymentDispatched: false }),
    claimAppStatusRefresh: vi.fn().mockResolvedValue(undefined),
    retryPublishForActor: vi.fn(async () => ({
      attemptId: "attempt-2",
      status: "QUEUED" as const,
    })),
    getActiveTemplateBySlug: vi.fn(getActiveTemplateBySlug),
    executeIdempotentMutationWithMetadata: vi.fn(async (options) => {
      await options.claimRateLimit();
      return { value: await options.execute("op-1"), operation: { id: "op-1", execution: "EXECUTED", completedAt: "2026-12-01T12:00:00Z" } };
    }) as PortalMcpDependencies["executeIdempotentMutationWithMetadata"],
    claimPortalRateLimit: vi.fn(async () => undefined),
  };
}

function registeredPortalTools(overrides: Partial<PortalMcpDependencies> = {}) {
  const deps = { ...dependencies(), ...overrides };
  const { server, tools } = fakeServer();
  registerPortalTools(server, { actor, ...deps });
  return { deps, tools };
}

function tool(
  tools: Map<string, RegisteredTool>,
  name: string,
): RegisteredTool {
  const registered = tools.get(name);
  if (!registered) throw new Error(`Tool ${name} was not registered.`);
  return registered;
}

function modernRequest(method: string, params: Record<string, unknown>) {
  return new Request("https://portal.example.edu/api/mcp", {
    method: "POST",
    headers: {
      Authorization: "Bearer signed-token",
      Accept: "application/json",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(method === "tools/call"
        ? { "Mcp-Name": String(params.name) }
        : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

describe("portal MCP server contract", () => {
  it("registers the approved tools in workflow order", () => {
    const { tools } = registeredPortalTools();

    expect([...tools.keys()]).toEqual([...PORTAL_TOOL_NAMES]);
    expect(tools.has("delete_app")).toBe(false);
  });

  it("presents create_app as Launch App without implying Azure publishing", () => {
    const { tools } = registeredPortalTools();
    const launch = tool(tools, "create_app").config;

    expect(launch.title).toBe("Launch App");
    expect(launch.description).toMatch(/launch a template-backed app/i);
    expect(launch.description).toMatch(/never publishes to Azure/i);
  });

  it("marks provider reads open-world and accurately classifies mutation risk", () => {
    const { tools } = registeredPortalTools();
    const readNames = [
      "get_my_profile",
      "list_app_templates",
      "list_my_apps",
      "get_app",
      "get_publish_status",
      "get_launch_guide",
      "get_app_security_review",
    ];
    const additiveMutationNames = [
      "create_app",
      "request_github_access",
    ];
    const destructiveMutationNames = [
      "publish_app_to_azure",
      "repair_publishing_setup",
      "add_app_database",
      "retry_publish",
    ];

    for (const name of readNames) {
      expect(tool(tools, name).config.annotations).toEqual({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: ["get_publish_status", "get_launch_guide", "get_app_security_review"].includes(name),
      });
    }
    for (const name of additiveMutationNames) {
      expect(tool(tools, name).config.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      });
    }
    for (const name of destructiveMutationNames) {
      expect(tool(tools, name).config.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      });
    }
  });

  it("uses strict schemas and UUID idempotency keys", () => {
    const idempotencyKey = "53b6240b-2f6f-4ab8-bf70-3458b861bf3f";

    expect(listAppTemplatesToolInputSchema.safeParse({}).success).toBe(true);
    expect(listAppTemplatesToolInputSchema.safeParse({ extra: true }).success).toBe(false);
    expect(listMyAppsToolInputSchema.safeParse({}).success).toBe(true);
    expect(getAppToolInputSchema.safeParse({ appId: "app-1" }).success).toBe(true);
    expect(getPublishStatusToolInputSchema.safeParse({ attemptId: "attempt-1" }).success).toBe(true);
    expect(
      createAppToolInputSchema.safeParse({
        idempotencyKey,
        templateSlug: "web-app",
        appName: "Example app",
        description: "Example description",
        databaseProvider: "postgresql",
        entraLogin: true,
      }).success,
    ).toBe(true);
    expect(
      requestGitHubAccessToolInputSchema.safeParse({
        idempotencyKey,
        appId: "app-1",
        githubUsername: "portal-user",
      }).success,
    ).toBe(true);
    for (const schema of [
      publishAppToAzureToolInputSchema,
      repairPublishingSetupToolInputSchema,
      retryPublishToolInputSchema,
    ]) {
      expect(schema.safeParse({ idempotencyKey, appId: "app-1" }).success).toBe(true);
      expect(schema.safeParse({ idempotencyKey: "not-a-uuid", appId: "app-1" }).success).toBe(false);
      expect(schema.safeParse({ idempotencyKey, appId: "app-1", extra: true }).success).toBe(false);
      expect(
        schema.safeParse({ idempotencyKey, appId: "a".repeat(129) }).success,
      ).toBe(false);
    }

    expect(createAppToolInputSchema.safeParse({
      idempotencyKey,
      templateSlug: "t".repeat(101),
      appName: "Example app",
      description: "Example description",
      databaseProvider: "none",
      entraLogin: true,
    }).success).toBe(false);
    expect(createAppToolInputSchema.safeParse({
      idempotencyKey,
      templateSlug: "web-app",
      appName: "a".repeat(101),
      description: "Example description",
      databaseProvider: "none",
      entraLogin: true,
    }).success).toBe(false);
    expect(createAppToolInputSchema.safeParse({
      idempotencyKey,
      templateSlug: "web-app",
      appName: "Example app",
      description: "d".repeat(2001),
      databaseProvider: "none",
      entraLogin: true,
    }).success).toBe(false);
    expect(
      getAppToolInputSchema.safeParse({ appId: "a".repeat(129) }).success,
    ).toBe(false);
    expect(
      getPublishStatusToolInputSchema.safeParse({
        attemptId: "a".repeat(129),
      }).success,
    ).toBe(false);
    expect(
      requestGitHubAccessToolInputSchema.safeParse({
        idempotencyKey,
        appId: "app-1",
        githubUsername: "g".repeat(40),
      }).success,
    ).toBe(false);
    expect(
      requestGitHubAccessToolInputSchema.safeParse({
        idempotencyKey,
        appId: "a".repeat(129),
        githubUsername: "portal-user",
      }).success,
    ).toBe(false);
  });

  it.each([
    {
      name: "create_app",
      arguments: {
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
        templateSlug: "t".repeat(101),
        appName: "Example app",
        description: "Example description",
        databaseProvider: "none",
        entraLogin: true,
      },
    },
    {
      name: "create_app",
      arguments: {
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
        templateSlug: "web-app",
        appName: "a".repeat(101),
        description: "Example description",
        databaseProvider: "none",
        entraLogin: true,
      },
    },
    {
      name: "create_app",
      arguments: {
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
        templateSlug: "web-app",
        appName: "Example app",
        description: "d".repeat(2001),
        databaseProvider: "none",
        entraLogin: true,
      },
    },
    { name: "get_app", arguments: { appId: "a".repeat(129) } },
    {
      name: "get_publish_status",
      arguments: { attemptId: "a".repeat(129) },
    },
    {
      name: "request_github_access",
      arguments: {
        idempotencyKey: "53b6240b-2f6f-4ab8-bf70-3458b861bf3f",
        appId: "app-1",
        githubUsername: "g".repeat(40),
      },
    },
  ])(
    "rejects oversized $name input in the installed runtime before adapter side effects",
    async ({ name, arguments: toolArguments }) => {
      const deps = dependencies();
      const handler = createPortalMcpHandler(actor, deps);

      const response = await handler(
        modernRequest("tools/call", { name, arguments: toolArguments }),
      );
      const frame = (await response.json()) as {
        result?: {
          isError?: boolean;
          content?: Array<{ type?: string; text?: string }>;
        };
      };

      expect(response.status).toBe(200);
      expect(frame.result?.isError).toBe(true);
      expect(frame.result?.content?.[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining("Input validation error"),
      });
      expect(deps.getActiveTemplateBySlug).not.toHaveBeenCalled();
      expect(deps.getAccessibleAppSummary).not.toHaveBeenCalled();
      expect(deps.getAccessiblePublishAttemptSummary).not.toHaveBeenCalled();
      expect(deps.executeIdempotentMutationWithMetadata).not.toHaveBeenCalled();
      expect(deps.claimPortalRateLimit).not.toHaveBeenCalled();
    },
  );
});

describe("portal MCP read adapters", () => {
  it("rate limits and returns active templates, accessible apps, and app details", async () => {
    const { deps, tools } = registeredPortalTools();

    await tool(tools, "list_app_templates").handler({});
    await tool(tools, "list_my_apps").handler({});
    const appResult = await tool(tools, "get_app").handler({ appId: "app-1" });

    expect(deps.claimPortalRateLimit).toHaveBeenCalledTimes(3);
    expect(deps.claimPortalRateLimit).toHaveBeenNthCalledWith(1, "user-1", "read");
    expect(deps.claimPortalRateLimit).toHaveBeenNthCalledWith(2, "user-1", "read");
    expect(deps.claimPortalRateLimit).toHaveBeenNthCalledWith(3, "user-1", "read");
    expect(deps.listPortalTemplateSummaries).toHaveBeenCalledOnce();
    expect(deps.listOwnedAppSummaries).toHaveBeenCalledWith(actor, 0);
    expect(deps.getAccessibleAppSummary).toHaveBeenCalledWith(actor, "app-1");
    expect(appResult).toMatchObject({ structuredContent: { app: managedApp } });
  });

  it("paginates owned apps without returning the lookahead row", async () => {
    const listOwnedAppSummaries = vi.fn(async () => Array.from({ length: 26 }, (_, i) => ({ ...managedApp, id: String(i) })));
    const { tools } = registeredPortalTools({ listOwnedAppSummaries });
    const result = await tool(tools, "list_my_apps").handler({ offset: 25 });
    expect(listOwnedAppSummaries).toHaveBeenCalledWith(actor, 25);
    expect(result).toMatchObject({ structuredContent: { nextOffset: 50, apps: expect.any(Array) } });
    expect(JSON.stringify(result)).not.toContain('"id":"25"');
  });

  it("returns authorized publish status with safe app context", async () => {
    const { deps, tools } = registeredPortalTools();

    const result = await tool(tools, "get_publish_status").handler({
      attemptId: "attempt-1",
    });

    expect(deps.claimPortalRateLimit).toHaveBeenCalledWith("user-1", "read");
    expect(deps.getAccessiblePublishAttemptSummary).toHaveBeenCalledWith(
      actor,
      "attempt-1",
    );
    expect(deps.getAccessibleAppSummary).toHaveBeenCalledWith(actor, "app-1");
    expect(result).toMatchObject({
      structuredContent: {
        id: "attempt-1",
        appId: "app-1",
        status: "RUNNING",
        stage: "DEPLOYING",
        supportReference: "SUPPORT-1",
        liveUrl: null,
        allowedNextActions: managedApp.allowedNextActions,
      },
    });
  });

  it("returns the same quiet failure shape for an inaccessible app", async () => {
    const getAccessibleAppSummary = vi.fn(async () => {
      throw new PortalApiError("NOT_FOUND", "App not found.");
    });
    const { tools } = registeredPortalTools({ getAccessibleAppSummary });

    await expect(tool(tools, "get_app").handler({ appId: "foreign-app" })).resolves.toEqual({
      isError: true,
      content: [{ type: "text", text: "App not found." }],
      structuredContent: {
        code: "NOT_FOUND",
        message: "App not found.",
        retryAfterSeconds: null,
      },
    });
  });
});

describe("portal MCP mutation adapters", () => {
  const idempotencyKey = "53b6240b-2f6f-4ab8-bf70-3458b861bf3f";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("creates from the selected template target and never publishes", async () => {
    const { deps, tools } = registeredPortalTools();

    const result = await tool(tools, "create_app").handler({
      idempotencyKey,
      templateSlug: "web-app",
      appName: "Example app",
      description: "An example app",
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    expect(deps.executeIdempotentMutationWithMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: "user-1",
        operation: "create_app",
        idempotencyKey,
        expiresInSeconds: 604800,
        input: {
          templateSlug: "web-app",
          appName: "Example app",
          description: "An example app",
          databaseProvider: "postgresql",
          entraLogin: true,
        },
      }),
    );
    expect(deps.claimPortalRateLimit).toHaveBeenCalledWith("user-1", "create_app");
    expect(deps.createGeneratedApp).toHaveBeenCalledWith({
      actorUserId: "user-1",
      source: "codex-mcp",
      portalOperation: "create_app",
        portalOperationId: "op-1",
      idempotencyKey,
      input: {
        templateSlug: "web-app",
        appName: "Example app",
        description: "An example app",
        hostingTarget: "Azure App Service",
        databaseProvider: "postgresql",
        entraLogin: true,
      },
    });
    expect(deps.queuePublishForActor).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      structuredContent: {
        requestId: "app-1",
        allowedNextActions: managedApp.allowedNextActions,
      },
    });
  });

  it("re-reads the created app after a lost response and denies replay after access is revoked", async () => {
    const store = new InMemoryPortalOperationStore();
    const { deps, tools } = registeredPortalTools({
      executeIdempotentMutationWithMetadata: options => executeIdempotentMutationWithMetadata({ ...options, store }),
    });
    const invoke = () => tool(tools, "create_app").handler({ idempotencyKey, templateSlug: "web-app",
      appName: "Example app", description: "An example app", databaseProvider: "none", entraLogin: true });
    await invoke();
    vi.mocked(deps.getAccessibleAppSummary).mockResolvedValueOnce({ ...managedApp, publishStatus: "SUCCEEDED" });
    const replay = await invoke();
    expect(replay).toMatchObject({ structuredContent: { requestId: "app-1", publishStatus: "SUCCEEDED", operation: { execution: "REPLAYED" } } });
    expect(JSON.stringify(replay)).not.toMatch(/has not been published/i);
    vi.mocked(deps.getAccessibleAppSummary).mockRejectedValueOnce(new PortalApiError("NOT_FOUND", "App not found."));
    expect(await invoke()).toMatchObject({ isError: true, structuredContent: { code: "NOT_FOUND" } });
    expect(deps.createGeneratedApp).toHaveBeenCalledOnce();
  });

  it("recovers a missing retry receipt by the saved attempt operation ID", async () => {
    const store = new InMemoryPortalOperationStore();
    vi.spyOn(store, "update").mockRejectedValueOnce(new Error("interrupted receipt"));
    const { deps, tools } = registeredPortalTools({
      executeIdempotentMutationWithMetadata: options => executeIdempotentMutationWithMetadata({ ...options, store }),
    });
    const invoke = () => tool(tools, "retry_publish").handler({ idempotencyKey, appId: "app-1" });
    const lookup = vi.spyOn(prisma.publishAttempt, "findUnique").mockResolvedValue({ id: "attempt-2" } as never);
    try {
      expect(await invoke()).toMatchObject({ isError: true });
      expect(await invoke()).toMatchObject({ structuredContent: { attemptId: "attempt-2", operation: { execution: "REPLAYED" } } });
      expect(lookup).toHaveBeenCalledWith({ where: { portalOperationId: store.records[0].id, actorUserId: actor.userId, appRequestId: "app-1" }, select: { id: true } });
      expect(deps.retryPublishForActor).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ portalOperationId: store.records[0].id }));
    } finally { lookup.mockRestore(); }
  });

  it.each(["publish_app_to_azure", "retry_publish"])("returns current attempt state on %s replay", async name => {
    const store = new InMemoryPortalOperationStore();
    const { deps, tools } = registeredPortalTools({
      executeIdempotentMutationWithMetadata: options => executeIdempotentMutationWithMetadata({ ...options, store }),
    });
    const invoke = () => tool(tools, name).handler({ idempotencyKey, appId: "app-1" });
    await invoke();
    const attemptId = name === "retry_publish" ? "attempt-2" : "attempt-1";
    vi.mocked(deps.getAccessiblePublishAttemptSummary).mockResolvedValueOnce({
      id: attemptId, appId: "app-1", status: "SUCCEEDED", stage: "COMPLETED", workflowUrl: null, startedAt: null, finishedAt: new Date(),
    });
    vi.mocked(deps.getAccessibleAppSummary).mockResolvedValue({ ...managedApp, publishStatus: "SUCCEEDED" });
    const replay = await invoke();
    expect(replay).toMatchObject({ structuredContent: { attemptId, status: "SUCCEEDED", operation: { execution: "REPLAYED" } } });
    expect(JSON.stringify(replay)).not.toMatch(/queued/i);
    expect(name === "retry_publish" ? deps.retryPublishForActor : deps.queuePublishForActor).toHaveBeenCalledOnce();
  });

  it("rejects create choices that the selected template does not support", async () => {
    const { deps, tools } = registeredPortalTools();

    const result = await tool(tools, "create_app").handler({
      idempotencyKey,
      templateSlug: "public-information-page",
      appName: "Public page",
      description: "Public information",
      databaseProvider: "postgresql",
      entraLogin: false,
      publicAcknowledgement: true,
    });

    expect(result).toMatchObject({
      isError: true,
      structuredContent: { code: "INVALID_INPUT" },
    });
    expect(deps.executeIdempotentMutationWithMetadata).not.toHaveBeenCalled();
    expect(deps.createGeneratedApp).not.toHaveBeenCalled();
  });

  it.each([
    {
      toolName: "request_github_access",
      action: "request_github_access",
      input: { appId: "app-1", githubUsername: "portal-user" },
      service: "grantRepositoryAccessForActor" as const,
      serviceInput: {
        requestId: "app-1",
        actorUserId: "user-1",
        githubUsername: "portal-user",
        source: "codex-mcp",
        portalOperation: "request_github_access",
        idempotencyKey,
      },
    },
    {
      toolName: "publish_app_to_azure",
      action: "publish_app_to_azure",
      input: { appId: "app-1" },
      service: "queuePublishForActor" as const,
      serviceInput: {
        requestId: "app-1",
        actorUserId: "user-1",
        source: "codex-mcp",
        portalOperation: "publish_app_to_azure",
        portalOperationId: "op-1",
        idempotencyKey,
      },
    },
    {
      toolName: "repair_publishing_setup",
      action: "repair_publishing_setup",
      input: { appId: "app-1" },
      service: "repairPublishingSetupForActor" as const,
      serviceInput: {
        requestId: "app-1",
        actorUserId: "user-1",
        source: "codex-mcp",
        portalOperation: "repair_publishing_setup",
        idempotencyKey,
      },
    },
    {
      toolName: "retry_publish",
      action: "retry_publish",
      input: { appId: "app-1" },
      service: "retryPublishForActor" as const,
      serviceInput: {
        requestId: "app-1",
        actorUserId: "user-1",
        source: "codex-mcp",
        portalOperation: "retry_publish",
        portalOperationId: "op-1",
        idempotencyKey,
      },
    },
  ])(
    "scopes, rate limits, and idempotently executes $toolName",
    async ({ toolName, action, input, service, serviceInput }) => {
      const { deps, tools } = registeredPortalTools();

      const result = await tool(tools, toolName).handler({
        idempotencyKey,
        ...input,
      });

      expect(deps.getAccessibleAppSummary).toHaveBeenCalledWith(actor, "app-1");
      expect(deps.executeIdempotentMutationWithMetadata).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: "user-1",
          operation: action,
          idempotencyKey,
          expiresInSeconds: 604800,
          input,
        }),
      );
      expect(deps.claimPortalRateLimit).toHaveBeenCalledWith("user-1", action);
      expect(deps[service]).toHaveBeenCalledWith(serviceInput);
      expect(result).toMatchObject({ structuredContent: expect.any(Object) });
    },
  );

  it.each([
    "request_github_access",
    "publish_app_to_azure",
    "repair_publishing_setup",
    "retry_publish",
  ])("supports imported app workflows through %s", async (toolName) => {
    const importedApp = {
      ...managedApp,
      sourceOfTruth: "IMPORTED_REPOSITORY" as const,
    };
    const getAccessibleAppSummary = vi.fn(async () => importedApp);
    const { deps, tools } = registeredPortalTools({ getAccessibleAppSummary });
    const input = {
      idempotencyKey,
      appId: "app-1",
      ...(toolName === "request_github_access"
        ? { githubUsername: "portal-user" }
        : {}),
    };

    const result = await tool(tools, toolName).handler(input);

    expect(result).toMatchObject({ structuredContent: expect.any(Object) });

    expect(deps.executeIdempotentMutationWithMetadata).toHaveBeenCalled();
  });
});


describe("admin MCP access boundary", () => {
  const names = ["admin_launch_experience", "admin_list_apps", "admin_debug_app", "admin_find_users", "admin_get_app_logs"];
  it.each(names)("denies non-admin calls to %s through the real MCP handler", async name => {
    const handler = createPortalMcpHandler(actor);
    const response = await handler(modernRequest("tools/call", { name, arguments: name.includes("debug") || name.includes("logs") ? { appId: "app-1" } : {} }));
    const frame = await response.json();
    expect(frame.result).toMatchObject({ isError: true, structuredContent: { code: "FORBIDDEN" } });
  });
  it.each(names)("marks %s as read-only and requires administrator access", name => {
    const { tools } = registeredPortalTools();
    expect(tool(tools, name).config.description).toMatch(/admin/i);
    expect(tool(tools, name).config.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
  });
});


describe("admin MCP successful and invalid calls", () => {
  const cases = [
    { name: "admin_list_apps", input: {}, key: "apps" },
    { name: "admin_find_users", input: {}, key: "users" },
    { name: "admin_get_app_logs", input: { appId: "app-1" }, key: "logs" },
  ];
  it.each(cases)("serves authorized $name through the real handler", async ({ name, input, key }) => {
    const deps = dependencies();
    const handler = createPortalMcpHandler({ ...actor, isAdmin: true }, deps);
    const response = await handler(modernRequest("tools/call", { name, arguments: input }));
    const frame = await response.json();
    expect(frame.result.isError).not.toBe(true); expect(frame.result.structuredContent).toHaveProperty(key);
    expect(deps.claimPortalRateLimit).toHaveBeenCalledWith(actor.userId, "read");
  });
  it.each(cases)("rejects role injection in $name", async ({ name, input }) => {
    const deps = dependencies();
    const response = await createPortalMcpHandler({ ...actor, isAdmin: true }, deps)(modernRequest("tools/call", { name, arguments: { ...input, isAdmin: true } }));
    expect((await response.json()).result.isError).toBe(true);
    expect(deps.claimPortalRateLimit).not.toHaveBeenCalled();
  });
  it("enforces rate limits before admin queries", async () => {
    const deps = dependencies(); vi.mocked(deps.claimPortalRateLimit).mockRejectedValue(new PortalApiError("RATE_LIMITED", "Wait", 60));
    const response = await createPortalMcpHandler({ ...actor, isAdmin: true }, deps)(modernRequest("tools/call", { name: "admin_find_users", arguments: {} }));
    expect((await response.json()).result.structuredContent).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 60 });
    expect(deps.adminFindUsers).not.toHaveBeenCalled();
  });
});


describe("existing app MCP lifecycle", () => {
  beforeEach(() => {
    vi.stubEnv("PORTAL_APP_URL", "https://launch.example.edu");
    return () => vi.unstubAllEnvs();
  });
  it("distinguishes a resumed app and returns its status link", async () => {
    const { tools } = registeredPortalTools({ adoptExistingApp: vi.fn().mockResolvedValue({ requestId: "app-1", existingApp: true }) });
    const result = await tool(tools, "adopt_existing_app").handler({ idempotencyKey: key, appName: "Existing", description: "", databaseProvider: "none", entraLogin: true, repositoryUrl: "https://github.com/cu/app" });
    expect(result).toMatchObject({
      structuredContent: { statusUrl: "https://launch.example.edu/onboarding/app-1", existingApp: true },
      content: [expect.objectContaining({ text: expect.stringContaining("No new import choices were applied") })],
    });
  });
  const key = "53b6240b-2f6f-4ab8-bf70-3458b861bf3f";
  it("records local adoption without template creation or deployment", async () => {
    const { deps, tools } = registeredPortalTools();
    const result = await tool(tools, "adopt_existing_app").handler({ idempotencyKey: key, appName: "Local app", description: "Existing code", databaseProvider: "none", entraLogin: true });
    expect(result).toMatchObject({ structuredContent: { requestId: "app-1", loginGuidance: { required: true, updatePrompt: expect.any(String) } } });
    expect(deps.adoptExistingApp).toHaveBeenCalledWith(expect.objectContaining({ userId: actor.userId, source: "codex-mcp" }), expect.objectContaining({ idempotencyKey: key }));
    expect(deps.createGeneratedApp).not.toHaveBeenCalled();
    expect(deps.queuePublishForActor).not.toHaveBeenCalled();
  });
  it("records login review without publishing or relying on the app-local skill", async () => {
    const { deps, tools } = registeredPortalTools();
    const result = await tool(tools, "review_imported_app_login").handler({ appId: "app-1", idempotencyKey: key, commitSha: "a".repeat(40), sourcePaths: ["src/auth.ts"], checksConfirmed: true });
    expect(result).toMatchObject({ structuredContent: { recordedReview: { status: "REVIEWED", commitSha: "a".repeat(40) } } });
    expect(deps.queuePublishForActor).not.toHaveBeenCalled();
  });
  it.each(["prepare_imported_app", "verify_imported_app", "review_imported_app_login"])("reauthorizes %s before a cached replay", async name => {
    const deps = dependencies();
    vi.mocked(deps.getAccessibleAppSummary).mockRejectedValue(new PortalApiError("NOT_FOUND", "App not found."));
    const { tools } = registeredPortalTools(deps);
    const result = await tool(tools, name).handler({ appId: "denied", idempotencyKey: key, ...(name === "prepare_imported_app" ? { mode: "DIRECT_COMMIT" } : {}) });
    expect(result).toMatchObject({ isError: true, structuredContent: { code: "NOT_FOUND" } });
    expect(deps.executeIdempotentMutationWithMetadata).not.toHaveBeenCalled();
    expect(deps.prepareExistingAppForActor).not.toHaveBeenCalled();
    expect(deps.verifyExistingAppPreparationForActor).not.toHaveBeenCalled();
  });
  it.each(["prepare_imported_app", "verify_imported_app"])("supports %s without deployment", async name => {
    const { deps, tools } = registeredPortalTools({ getAppImportStatus: vi.fn().mockResolvedValue({ preparationStatus: "PULL_REQUEST_OPENED" }) });
    const result = await tool(tools, name).handler({ appId: "app-1", idempotencyKey: key, ...(name === "prepare_imported_app" ? { mode: "PULL_REQUEST" } : {}) });
    expect(result).toMatchObject({ structuredContent: { status: { preparationStatus: "PULL_REQUEST_OPENED" } } });
    expect(name === "prepare_imported_app" ? deps.prepareExistingAppForActor : deps.verifyExistingAppPreparationForActor).toHaveBeenCalled();
    expect(deps.executeIdempotentMutationWithMetadata).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: key, operation: name }));
    expect(deps.queuePublishForActor).not.toHaveBeenCalled();
  });
  it.each([
    { name: "adopt_existing_app", arguments: { idempotencyKey: key, appName: "App", description: "x", databaseProvider: "none", entraLogin: true, actorUserId: "other" } },
    { name: "get_app_import_status", arguments: { appId: "x".repeat(129) } },
    { name: "prepare_imported_app", arguments: { appId: "app", idempotencyKey: key, mode: "OVERWRITE" } },
    { name: "verify_imported_app", arguments: { appId: "app", idempotencyKey: "invalid" } },
    { name: "review_imported_app_login", arguments: { appId: "app", idempotencyKey: key, commitSha: "a".repeat(40), sourcePaths: [".env"], checksConfirmed: true } },
    { name: "review_imported_app_login", arguments: { appId: "app", idempotencyKey: key, commitSha: "a".repeat(40), sourcePaths: ["src/auth.ts"], checksConfirmed: false } },
  ])("validates $name before any side effects", async input => {
    const deps = dependencies();
    const response = await createPortalMcpHandler(actor, deps)(modernRequest("tools/call", input));
    expect((await response.json()).result.isError).toBe(true);
    expect(deps.adoptExistingApp).not.toHaveBeenCalled(); expect(deps.claimPortalRateLimit).not.toHaveBeenCalled();
  });
});
