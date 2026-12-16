import type { AppRequest, RepositoryImport } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { resolveCurrentUserId } from "@/features/app-requests/current-user";
import { safeNotifyAppEvent } from "@/features/notifications/safe-notify";
import { loadGitHubAppConfig } from "@/features/repositories/config";
import { createGitHubAppClient } from "@/features/repositories/github-app";
import { repairPublishingSetupForActor } from "@/features/publishing/setup/repair-publishing-setup";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import {
  addExistingAppAction,
  addExistingAppFormAction,
  createManagedRepositoryForLocalAppAction,
  prepareExistingAppAction,
  retryRepositoryImport,
  verifyExistingAppPreparationAction,
} from "./action-handlers";
import { adoptExistingApp } from "./adoption";
import { createImportAttempt } from "./attempts";
import {
  IMPORTED_NEXT_RUNTIME,
  PUBLISHING_BUNDLE_PATHS,
  type ImportedAppRuntime,
} from "./compatibility";
import { importRepositoryWithHistory } from "./import-repository";
import { prepareImportedRepository } from "./prepare-repository";
import {
  finalizeRepositoryImportEnqueueFailure,
  queueExternalRepositoryImport,
} from "./queue-import";

// These queries select different projections of the app and import rows.
type ImportAppFixture = Partial<AppRequest> & { repositoryImport?: Partial<RepositoryImport> | null };

const readyPackageJson = JSON.stringify({
  scripts: {
    build: "next build",
    start: "next start",
  },
  dependencies: {
    next: "15.5.15",
  },
  engines: {
    node: ">=24",
  },
});

const fastApiRuntime = {
  family: "python",
  framework: "fastapi",
  displayName: "Python 3.14 / FastAPI",
  azureRuntimeStack: "PYTHON|3.14",
  startupCommand:
    "python -m gunicorn main:app -k uvicorn.workers.UvicornWorker",
  workflowFileName: "deploy-azure-app-service.yml",
} satisfies ImportedAppRuntime;

const fastApiReadyFiles = {
  "requirements.txt":
    "fastapi==0.115.0\nuvicorn[standard]==0.30.0\ngunicorn==23.0.0\n",
  "main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
  ...Object.fromEntries(
    PUBLISHING_BUNDLE_PATHS.map((path) => [path, "content"]),
  ),
};

const httpServerRuntime = {
  family: "python",
  framework: "http-server",
  displayName: "Python 3.14 / http.server",
  azureRuntimeStack: "PYTHON|3.14",
  startupCommand: "python app-portal/http_server_start.py",
  workflowFileName: "deploy-azure-app-service.yml",
} satisfies ImportedAppRuntime;

const httpServerStartPath = "app-portal/http_server_start.py";

const httpServerReadyFiles = {
  "index.html": "<h1>Static site</h1>",
  [httpServerStartPath]: "wrapper",
  ...Object.fromEntries(
    PUBLISHING_BUNDLE_PATHS.map((path) => [
      path,
      path === "app-portal/deployment-manifest.json"
        ? JSON.stringify({
            templateSlug: "imported-web-app",
            runtime: httpServerRuntime,
          })
        : "content",
    ]),
  ),
};

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

const mockRedirect = vi.hoisted(() =>
  vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
);

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
}));

vi.mock("@/features/app-requests/current-user", () => ({
  resolveCurrentUserId: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({
  recordAuditEvent: vi.fn(),
}));

vi.mock("@/features/notifications/safe-notify", () => ({
  safeNotifyAppEvent: vi.fn(),
}));

vi.mock("@/lib/support-reference", () => ({
  createSupportReference: vi.fn(() => "SUP-123"),
}));

vi.mock("@/features/repositories/config", () => ({
  loadGitHubAppConfig: vi.fn(() => ({
    appId: "123",
    privateKey: "key",
    allowedOrgs: ["cedarville-it"],
    defaultOrg: "cedarville-it",
    defaultRepoVisibility: "private",
    installationIdsByOrg: { "cedarville-it": "111" },
  })),
}));

vi.mock("@/features/repositories/github-app", () => ({
  createGitHubAppClient: vi.fn(() => ({
    createInstallationTokenForGit: vi.fn(),
    createRepository: vi.fn(),
    updateRepositoryDefaultBranch: vi.fn(),
    getRepository: vi.fn(),
    getBranchHead: vi.fn(),
    readRepositoryTextFiles: vi.fn(),
    commitFiles: vi.fn(),
    createPullRequestWithFiles: vi.fn(),
  })),
}));

vi.mock("@/features/publishing/setup/repair-publishing-setup", () => ({
  repairPublishingSetupForActor: vi.fn(),
}));

function createJsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
    },
    ...init,
  });
}

vi.mock("@/lib/db", () => ({
  prisma: (() => {
    const prismaMock = {
      $executeRaw: vi.fn(),
      template: { upsert: vi.fn() },
      appRequest: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        create: vi.fn(),
        findFirst: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      repositoryImport: { upsert: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      user: { findUnique: vi.fn() },
      userRole: { findFirst: vi.fn() },
      repositoryAccessGrant: { findUnique: vi.fn(async () => null) },
      auditLog: { findFirst: vi.fn(), create: vi.fn() },
      $transaction: vi.fn((callback) => callback(prismaMock)),
    };

    return prismaMock;
  })(),
}));

vi.mock("./prepare-repository", () => ({
  prepareImportedRepository: vi.fn(),
}));

vi.mock("./import-repository", () => ({
  importRepositoryWithHistory: vi.fn(),
}));

vi.mock("./queue-import", () => ({
  finalizeRepositoryImportEnqueueFailure: vi.fn(),
  queueExternalRepositoryImport: vi.fn(),
}));

vi.mock("./attempts", () => ({
  createImportAttempt: vi.fn(),
}));

function importForm() {
  const form = new FormData();
  form.set("databaseProvider", "none");
  form.set("entraLogin", "true");
  return form;
}

describe("repository import actions", () => {
  beforeEach(() => {
    vi.mocked(revalidatePath).mockReset();
    vi.mocked(resolveCurrentUserId).mockReset();
    vi.mocked(loadGitHubAppConfig).mockReset();
    vi.mocked(loadGitHubAppConfig).mockReturnValue({
      appId: "123",
      privateKey: "key",
      allowedOrgs: ["cedarville-it"],
      defaultOrg: "cedarville-it",
      defaultRepoVisibility: "private",
      installationIdsByOrg: { "cedarville-it": "111" },
    });
    vi.mocked(createGitHubAppClient, { partial: true }).mockReset();
    vi.mocked(createGitHubAppClient, { partial: true }).mockReturnValue({
      checkDependabotSettings: vi.fn(),
      createInstallationTokenForGit: vi.fn(),
      createRepository: vi.fn(),
      updateRepositoryDefaultBranch: vi.fn(),
      getRepository: vi.fn(),
      getBranchHead: vi.fn(),
      readRepositoryTextFiles: vi.fn(),
      commitFiles: vi.fn(),
      createPullRequestWithFiles: vi.fn(),
    });
    vi.mocked(recordAuditEvent).mockReset();
    vi.mocked(safeNotifyAppEvent).mockReset();
    vi.mocked(prisma.template.upsert).mockReset();
    vi.mocked(prisma.appRequest.create).mockReset();
    vi.mocked(prisma.appRequest.findMany).mockReset().mockResolvedValue([]);
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockReset();
    vi.mocked(prisma.appRequest.update).mockReset();
    vi.mocked(prisma.appRequest.updateMany).mockReset();
    vi.mocked(prisma.appRequest.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.repositoryImport.create).mockReset();
    vi.mocked(prisma.repositoryImport.update).mockReset();
    vi.mocked(prisma.repositoryImport.updateMany).mockReset();
    vi.mocked(prisma.repositoryImport.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(prisma.user.findUnique).mockReset();
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: "portalstaff",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(prisma.userRole.findFirst).mockReset();
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.auditLog.findFirst).mockReset();
    vi.mocked(prisma.auditLog.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.auditLog.create).mockReset();
    vi.mocked(prisma.$transaction).mockReset();
    vi.mocked(prisma.$transaction).mockImplementation((callback) =>
      callback(prisma),
    );
    vi.mocked(prepareImportedRepository).mockReset();
    vi.mocked(importRepositoryWithHistory).mockReset();
    vi.mocked(queueExternalRepositoryImport).mockReset();
    vi.mocked(queueExternalRepositoryImport).mockResolvedValue({
      requestId: "req_queued",
      attemptId: "attempt-123",
      queued: true,
    });
    vi.mocked(finalizeRepositoryImportEnqueueFailure).mockReset();
    vi.mocked(finalizeRepositoryImportEnqueueFailure).mockResolvedValue(true);
    vi.mocked(createImportAttempt).mockReset();
    vi.mocked(createImportAttempt).mockResolvedValue({
      attemptId: "attempt-retry",
    });
    vi.mocked(repairPublishingSetupForActor).mockReset();
    vi.mocked(repairPublishingSetupForActor).mockResolvedValue({ status: "READY" });
  });

  describe.each(["portal", "plugin"])("%s managed repository authority", surface => {
    const url = "https://github.com/Cedarville-IT/Dashboard";
    async function submit(admin = false) {
      const actor = { userId: "user", isAdmin: admin };
      if (surface === "plugin") {
        return adoptExistingApp(actor, { idempotencyKey: "4fa4af42-55fd-45c3-85e4-5be65aa069ae",
          appName: "Dashboard", description: "", databaseProvider: "none", entraLogin: true, repositoryUrl: url });
      }
      vi.mocked(resolveCurrentUserId).mockResolvedValue(actor.userId);
      if (admin) vi.mocked(prisma.userRole.findFirst).mockResolvedValue({ id: "admin" } as never);
      const form = importForm();
      form.set("appName", "Dashboard");
      form.set("repositoryUrl", url);
      return addExistingAppAction(form);
    }
    it.each(["owner", "collaborator", "admin"])("resumes the exact app for a %s without provider changes", async role => {
      vi.mocked(prisma.appRequest.findMany).mockResolvedValue([{
        id: "existing", userId: role === "owner" ? "user" : "another",
        collaborators: role === "collaborator" ? [{ userId: "user" }] : [],
      }] as never);
      expect(await submit(role === "admin")).toEqual({ requestId: "existing", existingApp: true });
      expect(createGitHubAppClient).not.toHaveBeenCalled();
      expect(prisma.appRequest.create).not.toHaveBeenCalled();
      expect(prisma.appRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { repositoryOwner: { equals: "Cedarville-IT", mode: "insensitive" }, repositoryName: { equals: "Dashboard", mode: "insensitive" } },
      }));
    });
    it("denies unknown and inaccessible repositories quietly, and rejects duplicate bindings", async () => {
      const foreign = { id: "private-record", userId: "someone-else", collaborators: [] };
      const unknown = await submit().catch(error => error.message);
      vi.mocked(prisma.appRequest.findMany).mockResolvedValue([foreign] as never);
      expect(await submit().catch(error => error.message)).toEqual(unknown);
      vi.mocked(prisma.appRequest.findMany).mockResolvedValue([foreign, { ...foreign, id: "duplicate" }] as never);
      await expect(submit(true)).rejects.toThrow();
      expect(createGitHubAppClient).not.toHaveBeenCalled();
      expect(prisma.appRequest.create).not.toHaveBeenCalled();
    });
    it("admits the first admin adoption and rechecks the binding under the database lock", async () => {
      const github = { getRepository: vi.fn().mockResolvedValue({ owner: "cedarville-it", name: "dashboard", url, defaultBranch: "main" }),
        checkDependabotSettings: vi.fn().mockResolvedValue({ alerts: { status: "denied" }, updates: { status: "enabled" } }) };
      vi.mocked(createGitHubAppClient, { partial: true }).mockReturnValue(github);
      vi.mocked(prisma.template.upsert).mockResolvedValue({ id: "template" } as never);
      vi.mocked(prisma.appRequest.create).mockResolvedValue({ id: "new" } as never);
      expect(await submit(true)).toEqual({ requestId: "new" });
      expect(prisma.$executeRaw).toHaveBeenCalled();
      expect(prisma.appRequest.findMany).toHaveBeenCalledTimes(2);
      expect(github.checkDependabotSettings).toHaveBeenCalledOnce();
      expect(prisma.appRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        data: { dependabotChecks: expect.objectContaining({ alerts: { status: "denied" } }) },
      }));
    });
  });

  it.each(["github", "local"])("returns field errors and enforces public confirmation on %s", async source => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user");
    const form = importForm();
    form.set("source", source);
    form.set("appName", "X");
    form.set("description", "x".repeat(501));
    form.set("entraLogin", "false");
    expect(await addExistingAppFormAction({ error: null }, form)).toMatchObject({
      fields: { appName: [expect.any(String)], description: [expect.any(String)] },
    });
    form.set("appName", "New app");
    form.set("description", "Updated");
    expect(await addExistingAppFormAction({ error: null }, form)).toMatchObject({ error: expect.stringContaining("Acknowledge") });
    expect(prisma.appRequest.create).not.toHaveBeenCalled();
  });

  it("creates an imported app request for a shared-org repo", async () => {
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({ id: "admin" } as never);
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_123",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/cedarville-it/campus-dashboard");
    formData.set("appName", "Campus Dashboard");
    formData.set("description", "Existing dashboard.");

    formData.set("databaseProvider", "none");
    formData.set("entraLogin", "false");
    formData.set("publicAcknowledgement", "true");

    await addExistingAppAction(formData, {
      defaultOrg: "cedarville-it",
      repository: {
        owner: "cedarville-it",
        name: "campus-dashboard",
        url: "https://github.com/cedarville-it/campus-dashboard",
        defaultBranch: "main",
      },
    });

    expect(prisma.appRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-123",
        appName: "Campus Dashboard",
        sourceOfTruth: "IMPORTED_REPOSITORY",
        repositoryStatus: "READY",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        submittedConfig: expect.objectContaining({
          repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
          description: "Existing dashboard.",
          hostingTarget: "Azure App Service",
          templateSlug: "imported-web-app",
          databaseProvider: "none",
          entraLogin: false,
          importRuntime: expect.objectContaining({
            family: "node",
            framework: "nextjs",
            azureRuntimeStack: "NODE|24-lts",
          }),
        }),
      }),
    });
    expect(prisma.repositoryImport.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        appRequestId: "req_123",
        importStatus: "NOT_REQUIRED",
        compatibilityStatus: "NOT_SCANNED",
      }),
    });
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(recordAuditEvent).toHaveBeenCalledWith(
      "EXISTING_APP_ADD_REQUESTED",
      expect.objectContaining({
        requestId: "req_123",
        supportReference: "SUP-123",
      }),
    );
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "req_123",
      eventKey: "EXISTING_APP_IMPORTED",
      actorUserId: "user-123",
      directRecipientUserIds: ["user-123"],
    });
    expect(importRepositoryWithHistory).not.toHaveBeenCalled();
    expect(queueExternalRepositoryImport).not.toHaveBeenCalled();
  });

  it("queues an external repository after resolving source access", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    const queue = { send: vi.fn() };
    const formData = importForm();
    formData.set(
      "repositoryUrl",
      "https://github.com/external-org/Campus-Dashboard",
    );
    formData.set("appName", "Campus Dashboard");
    formData.set("description", "Existing dashboard.");

    await expect(
      addExistingAppAction(formData, {
        defaultOrg: "cedarville-it",
        repository: {
          owner: "external-org",
          name: "Campus-Dashboard",
          url: "https://github.com/external-org/Campus-Dashboard",
          defaultBranch: "trunk",
        },
        queue,
      }),
    ).resolves.toEqual({ requestId: "req_queued" });

    expect(queueExternalRepositoryImport).toHaveBeenCalledWith(
      {
        userId: "user-123",
        appName: "Campus Dashboard",
        features: { databaseProvider: "none", entraLogin: true },
        description: "Existing dashboard.",
        source: {
          owner: "external-org",
          name: "Campus-Dashboard",
          url: "https://github.com/external-org/Campus-Dashboard",
          defaultBranch: "trunk",
        },
        targetOwner: "cedarville-it",
        targetName: "campus-dashboard",
        targetVisibility: "private",
        supportReference: "SUP-123",
      },
      { queue },
    );
    expect(importRepositoryWithHistory).not.toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
  });

  it.each([
    ["owner-123", false],
    ["admin-123", true],
  ])("allows %s to retry a terminal import", async (actorUserId, isAdmin) => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue(actorUserId);
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue(
      isAdmin ? ({ id: "role-123" } as never) : null,
    );
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_failed",
      userId: "owner-123",
      sourceOfTruth: "IMPORTED_REPOSITORY",
      repositoryStatus: "FAILED",
      repositoryImport: {
        id: "import-123",
        activeAttemptId: null,
        importStatus: "FAILED",
        sourceRepositoryOwner: "external-org",
        sourceRepositoryName: "Campus-Dashboard",
        targetRepositoryOwner: "cedarville-it",
        targetRepositoryName: "campus-dashboard",
      },
    } as ImportAppFixture);
    const queue = { send: vi.fn().mockResolvedValue(undefined) };

    await expect(
      retryRepositoryImport("req_failed", { queue }),
    ).resolves.toEqual({ requestId: "req_failed", queued: true });

    expect(createImportAttempt).toHaveBeenCalledWith(
      prisma,
      expect.objectContaining({ repositoryImportId: "import-123" }),
    );
    expect(queue.send).toHaveBeenCalledWith({ attemptId: "attempt-retry" });
  });

  it("rejects retry while an import attempt is active", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("owner-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_failed",
      userId: "owner-123",
      sourceOfTruth: "IMPORTED_REPOSITORY",
      repositoryStatus: "FAILED",
      repositoryImport: {
        id: "import-123",
        activeAttemptId: "attempt-active",
        importStatus: "FAILED",
      },
    } as ImportAppFixture);

    await expect(
      retryRepositoryImport("req_failed", {
        queue: { send: vi.fn() },
      }),
    ).rejects.toThrow(/already active/i);
    expect(createImportAttempt).not.toHaveBeenCalled();
  });

  it("rejects retry for a collaborator", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue(null);

    await expect(
      retryRepositoryImport("req_failed", {
        queue: { send: vi.fn() },
      }),
    ).rejects.toThrow(/not found/i);
    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "req_failed", userId: "collaborator-123" },
      }),
    );
  });

  it.each(["true", "false"])("creates a managed repository with the app-local portal skill for a local Codex app (login %s)", async login => {
    const createRepository = vi.fn().mockResolvedValue({
      owner: "cedarville-it",
      name: "campus-dashboard",
      url: "https://github.com/cedarville-it/campus-dashboard",
      defaultBranch: "main",
    });
    vi.mocked(createGitHubAppClient, { partial: true }).mockReturnValue({
      createInstallationTokenForGit: vi.fn(),
      createRepository,
      updateRepositoryDefaultBranch: vi.fn(),
      getRepository: vi.fn(),
      getBranchHead: vi.fn(),
      readRepositoryTextFiles: vi.fn(),
      commitFiles: vi.fn(),
      createPullRequestWithFiles: vi.fn(),
    });
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_local",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);

    const formData = importForm();
    formData.set("appName", "Campus Dashboard");
    formData.set("description", "Built locally with Codex.");

    formData.set("databaseProvider", "none");
    formData.set("entraLogin", login);
    if (login === "false") formData.set("publicAcknowledgement", "true");
    formData.set("idempotencyKey", "4fa4af42-55fd-45c3-85e4-5be65aa069ae");
    const { requestId } = await createManagedRepositoryForLocalAppAction(formData);
    expect(requestId).toMatch(/^adopt-/);
    expect(createRepository).toHaveBeenCalledWith(expect.objectContaining({
      owner: "cedarville-it",
      name: expect.stringMatching(/^campus-dashboard-adopt-/),
      reuseIfAlreadyExists: true,
      ownershipMarker: expect.objectContaining({ description: expect.stringContaining(requestId) }),
      files: { ".codex/skills/cu-app-portal/SKILL.md": expect.stringContaining("name: cu-app-portal") },
    }));
    expect(prisma.appRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-123", appName: "Campus Dashboard", repositoryStatus: "PENDING",
        submittedConfig: expect.objectContaining({ localOnlySource: true, databaseProvider: "none", entraLogin: login === "true" }),
      }),
    });
    expect(prisma.repositoryImport.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ appRequestId: requestId, importStatus: "NOT_REQUIRED" }),
    }));
    for (const eventKey of ["EXISTING_APP_IMPORTED", "REPOSITORY_READY"]) {
      expect(safeNotifyAppEvent).toHaveBeenCalledWith({
        appRequestId: requestId, eventKey, actorUserId: "user-123", directRecipientUserIds: ["user-123"],
      });
    }
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
  });

  it("imports external repositories into the shared org before creating ready records", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_external",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);
    vi.mocked(importRepositoryWithHistory).mockResolvedValue({
      owner: "cedarville-it",
      name: "campus-dashboard",
      url: "https://github.com/cedarville-it/campus-dashboard",
      defaultBranch: "main",
    });

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/external-org/Campus-Dashboard");
    formData.set("appName", "Campus Dashboard");

    await addExistingAppAction(formData, {
      defaultOrg: "cedarville-it",
      importRepository: importRepositoryWithHistory,
      repository: {
        owner: "external-org",
        name: "Campus-Dashboard",
        url: "https://github.com/external-org/Campus-Dashboard",
        defaultBranch: "trunk",
      },
    });

    expect(importRepositoryWithHistory).toHaveBeenCalledWith({
      appRequestId: "SUP-123",
      source: {
        owner: "external-org",
        name: "Campus-Dashboard",
        url: "https://github.com/external-org/Campus-Dashboard",
        defaultBranch: "trunk",
      },
      target: {
        owner: "cedarville-it",
        name: "campus-dashboard",
        visibility: "private",
      },
      github: expect.objectContaining({
        createRepository: expect.any(Function),
        createInstallationTokenForGit: expect.any(Function),
      }),
    });
    expect(prisma.appRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
        repositoryDefaultBranch: "main",
        repositoryVisibility: "private",
        repositoryStatus: "READY",
        publishErrorSummary: null,
      }),
    });
    expect(prisma.repositoryImport.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceRepositoryOwner: "external-org",
        sourceRepositoryName: "Campus-Dashboard",
        sourceRepositoryDefaultBranch: "trunk",
        targetRepositoryOwner: "cedarville-it",
        targetRepositoryName: "campus-dashboard",
        targetRepositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
        targetRepositoryDefaultBranch: "main",
        importStatus: "SUCCEEDED",
        importErrorSummary: null,
        preparationStatus: "PENDING_USER_CHOICE",
      }),
    });
  });

  it("falls back to public GitHub metadata for external repos without a source installation", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_public_external",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);
    vi.mocked(importRepositoryWithHistory).mockResolvedValue({
      owner: "cedarville-it",
      name: "campus-dashboard",
      url: "https://github.com/cedarville-it/campus-dashboard",
      defaultBranch: "trunk",
    });
    const publicRepositoryFetch = vi.fn<typeof fetch>()
      .mockResolvedValue(
        createJsonResponse({
          html_url: "https://github.com/external-org/Campus-Dashboard",
          default_branch: "trunk",
          name: "Campus-Dashboard",
          owner: { login: "external-org" },
        }),
      );

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/external-org/Campus-Dashboard");
    formData.set("appName", "Campus Dashboard");

    await addExistingAppAction(formData, {
      publicRepositoryFetch,
      importRepository: importRepositoryWithHistory,
    });

    expect(publicRepositoryFetch).toHaveBeenCalledWith(
      "https://api.github.com/repos/external-org/Campus-Dashboard",
      expect.objectContaining({ method: "GET" }),
    );
    expect(importRepositoryWithHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        source: {
          owner: "external-org",
          name: "Campus-Dashboard",
          url: "https://github.com/external-org/Campus-Dashboard",
          defaultBranch: "trunk",
        },
        sourceGithub: undefined,
      }),
    );
  });

  it("passes a source GitHub client for app-readable private external repos", async () => {
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({ id: "admin" } as never);
    vi.mocked(loadGitHubAppConfig).mockReturnValue({
      appId: "123",
      privateKey: "key",
      allowedOrgs: ["cedarville-it"],
      defaultOrg: "cedarville-it",
      defaultRepoVisibility: "private",
      installationIdsByOrg: {
        "cedarville-it": "111",
        "external-org": "222",
      },
    });
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_private_external",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);
    vi.mocked(importRepositoryWithHistory).mockResolvedValue({
      owner: "cedarville-it",
      name: "private-dashboard",
      url: "https://github.com/cedarville-it/private-dashboard",
      defaultBranch: "main",
    });
    const sourceGithub = {
      createInstallationTokenForGit: vi.fn(),
      createRepository: vi.fn(),
      updateRepositoryDefaultBranch: vi.fn(),
      getRepository: vi.fn().mockResolvedValue({
        owner: "external-org",
        name: "Private-Dashboard",
        url: "https://github.com/external-org/Private-Dashboard",
        defaultBranch: "main",
      }),
      getBranchHead: vi.fn(),
      readRepositoryTextFiles: vi.fn(),
      commitFiles: vi.fn(),
      createPullRequestWithFiles: vi.fn(),
    };
    const targetGithub = {
      createInstallationTokenForGit: vi.fn(),
      createRepository: vi.fn(),
      updateRepositoryDefaultBranch: vi.fn(),
      getRepository: vi.fn(),
      getBranchHead: vi.fn(),
      readRepositoryTextFiles: vi.fn(),
      commitFiles: vi.fn(),
      createPullRequestWithFiles: vi.fn(),
    };
    vi.mocked(createGitHubAppClient, { partial: true })
      .mockReturnValueOnce(sourceGithub)
      .mockReturnValueOnce(targetGithub);

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/external-org/Private-Dashboard");
    formData.set("appName", "Private Dashboard");

    await addExistingAppAction(formData, {
      importRepository: importRepositoryWithHistory,
    });

    expect(importRepositoryWithHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceGithub,
        github: targetGithub,
      }),
    );
  });

  it("retries deterministic target names when the first external import target collides", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_collision",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);
    vi.mocked(importRepositoryWithHistory)
      .mockRejectedValueOnce(
        Object.assign(new Error("Target repository already exists."), {
          name: "RepositoryImportError",
          stage: "create-target",
          code: "TARGET_REPOSITORY_ALREADY_EXISTS",
        }),
      )
      .mockResolvedValueOnce({
        owner: "cedarville-it",
        name: "campus-dashboard-2",
        url: "https://github.com/cedarville-it/campus-dashboard-2",
        defaultBranch: "main",
      });

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/external-org/Campus-Dashboard");
    formData.set("appName", "Campus Dashboard");

    await addExistingAppAction(formData, {
      defaultOrg: "cedarville-it",
      importRepository: importRepositoryWithHistory,
      repository: {
        owner: "external-org",
        name: "Campus-Dashboard",
        url: "https://github.com/external-org/Campus-Dashboard",
        defaultBranch: "main",
      },
    });

    expect(importRepositoryWithHistory).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        target: expect.objectContaining({ name: "campus-dashboard" }),
      }),
    );
    expect(importRepositoryWithHistory).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        target: expect.objectContaining({ name: "campus-dashboard-2" }),
      }),
    );
    expect(prisma.repositoryImport.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        targetRepositoryName: "campus-dashboard-2",
        targetRepositoryUrl: "https://github.com/cedarville-it/campus-dashboard-2",
        importStatus: "SUCCEEDED",
      }),
    });
  });

  it("creates blocked support history when all target import names collide", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_collision_exhausted",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);
    vi.mocked(importRepositoryWithHistory).mockRejectedValue(
      Object.assign(new Error("Target repository already exists."), {
        name: "RepositoryImportError",
        stage: "create-target",
        code: "TARGET_REPOSITORY_ALREADY_EXISTS",
      }),
    );

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/external-org/Campus-Dashboard");
    formData.set("appName", "Campus Dashboard");

    await expect(
      addExistingAppAction(formData, {
        defaultOrg: "cedarville-it",
        importRepository: importRepositoryWithHistory,
        repository: {
          owner: "external-org",
          name: "Campus-Dashboard",
          url: "https://github.com/external-org/Campus-Dashboard",
          defaultBranch: "main",
        },
      }),
    ).resolves.toEqual({ requestId: "req_collision_exhausted" });

    expect(importRepositoryWithHistory).toHaveBeenCalledTimes(99);
    expect(importRepositoryWithHistory).toHaveBeenNthCalledWith(
      99,
      expect.objectContaining({
        target: expect.objectContaining({ name: "campus-dashboard-99" }),
      }),
    );
    expect(prisma.appRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        repositoryOwner: null,
        repositoryName: null,
        repositoryUrl: null,
        repositoryDefaultBranch: null,
        repositoryStatus: "FAILED",
        publishErrorSummary:
          'Could not choose an available target repository name for "Campus-Dashboard".',
      }),
    });
    expect(prisma.repositoryImport.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        targetRepositoryOwner: "cedarville-it",
        targetRepositoryName: "campus-dashboard-99",
        targetRepositoryUrl: null,
        targetRepositoryDefaultBranch: null,
        importStatus: "FAILED",
        importErrorSummary:
          'Could not choose an available target repository name for "Campus-Dashboard".',
        preparationStatus: "BLOCKED",
      }),
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "req_collision_exhausted",
      eventKey: "REPOSITORY_FAILED",
      actorUserId: "user-123",
      directRecipientUserIds: ["user-123"],
    });
  });

  it("keeps support history when external repository import fails", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_failed_import",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);
    vi.mocked(importRepositoryWithHistory).mockRejectedValue(
      new Error("Repository import failed while mirroring git history."),
    );

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/external-org/Campus-Dashboard");
    formData.set("appName", "Campus Dashboard");

    await expect(
      addExistingAppAction(formData, {
        defaultOrg: "cedarville-it",
        importRepository: importRepositoryWithHistory,
        repository: {
          owner: "external-org",
          name: "Campus-Dashboard",
          url: "https://github.com/external-org/Campus-Dashboard",
          defaultBranch: "trunk",
        },
      }),
    ).resolves.toEqual({ requestId: "req_failed_import" });

    expect(prisma.appRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        repositoryOwner: null,
        repositoryName: null,
        repositoryUrl: null,
        repositoryDefaultBranch: null,
        repositoryVisibility: "private",
        repositoryStatus: "FAILED",
        publishErrorSummary: "Repository import failed while mirroring git history.",
      }),
    });
    expect(prisma.repositoryImport.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceRepositoryOwner: "external-org",
        sourceRepositoryName: "Campus-Dashboard",
        sourceRepositoryDefaultBranch: "trunk",
        targetRepositoryOwner: "cedarville-it",
        targetRepositoryName: "campus-dashboard",
        targetRepositoryUrl: null,
        targetRepositoryDefaultBranch: null,
        importStatus: "FAILED",
        importErrorSummary: "Repository import failed while mirroring git history.",
        preparationStatus: "BLOCKED",
      }),
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "req_failed_import",
      eventKey: "REPOSITORY_FAILED",
      actorUserId: "user-123",
      directRecipientUserIds: ["user-123"],
    });
  });

  it("persists target repository evidence when import fails after creating the target repo", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_partial_failure",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);
    vi.mocked(importRepositoryWithHistory).mockRejectedValue(
      Object.assign(
        new Error("Repository import failed while mirroring git history."),
        {
          name: "RepositoryImportError",
          stage: "push",
          targetRepository: {
            owner: "cedarville-it",
            name: "campus-dashboard",
            url: "https://github.com/cedarville-it/campus-dashboard",
            defaultBranch: "trunk",
          },
        },
      ),
    );

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/external-org/Campus-Dashboard");
    formData.set("appName", "Campus Dashboard");

    await addExistingAppAction(formData, {
      defaultOrg: "cedarville-it",
      importRepository: importRepositoryWithHistory,
      repository: {
        owner: "external-org",
        name: "Campus-Dashboard",
        url: "https://github.com/external-org/Campus-Dashboard",
        defaultBranch: "trunk",
      },
    });

    expect(prisma.appRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
        repositoryDefaultBranch: "trunk",
        repositoryStatus: "FAILED",
        publishErrorSummary: "Repository import failed while mirroring git history.",
      }),
    });
    expect(prisma.repositoryImport.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        targetRepositoryOwner: "cedarville-it",
        targetRepositoryName: "campus-dashboard",
        targetRepositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
        targetRepositoryDefaultBranch: "trunk",
        importStatus: "FAILED",
        importErrorSummary: "Repository import failed while mirroring git history.",
        preparationStatus: "BLOCKED",
      }),
    });
  });

  it("resolves repository metadata before creating ready records", async () => {
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({ id: "admin" } as never);
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.template.upsert).mockResolvedValue({
      id: "template-imported",
    } as Awaited<ReturnType<typeof prisma.template.upsert>>);
    vi.mocked(prisma.appRequest.create).mockResolvedValue({
      id: "req_124",
      supportReference: "SUP-123",
    } as Awaited<ReturnType<typeof prisma.appRequest.create>>);
    const github = {
      checkDependabotSettings: vi.fn(),
      getRepository: vi.fn().mockResolvedValue({
        owner: "cedarville-it",
        name: "campus-dashboard",
        url: "https://github.com/cedarville-it/campus-dashboard",
        defaultBranch: "trunk",
      }),
      createInstallationTokenForGit: vi.fn(),
      createRepository: vi.fn(),
      updateRepositoryDefaultBranch: vi.fn(),
      getBranchHead: vi.fn(),
      readRepositoryTextFiles: vi.fn(),
      commitFiles: vi.fn(),
      createPullRequestWithFiles: vi.fn(),
    };
    vi.mocked(createGitHubAppClient, { partial: true }).mockReturnValue(github);

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/Cedarville-IT/Campus-Dashboard");
    formData.set("appName", "Campus Dashboard");

    await addExistingAppAction(formData);

    expect(createGitHubAppClient).toHaveBeenCalledWith({
      appId: "123",
      privateKey: "key",
      installationId: "111",
    });
    expect(github.getRepository).toHaveBeenCalledWith({
      owner: "Cedarville-IT",
      name: "Campus-Dashboard",
    });
    expect(github.checkDependabotSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      owner: "cedarville-it",
      name: "campus-dashboard",
    }));
    expect(prisma.appRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        repositoryUrl: "https://github.com/cedarville-it/campus-dashboard",
        repositoryDefaultBranch: "trunk",
        repositoryStatus: "READY",
      }),
    });
    expect(prisma.repositoryImport.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceRepositoryOwner: "Cedarville-IT",
        sourceRepositoryName: "Campus-Dashboard",
        sourceRepositoryDefaultBranch: "trunk",
        targetRepositoryOwner: "cedarville-it",
        targetRepositoryName: "campus-dashboard",
        targetRepositoryDefaultBranch: "trunk",
        importStatus: "NOT_REQUIRED",
      }),
    });
  });

  it("does not look up repositories when authentication fails", async () => {
    vi.mocked(resolveCurrentUserId).mockRejectedValue(new Error("unauthorized"));
    const github = {
      getRepository: vi.fn().mockResolvedValue({
        owner: "cedarville-it",
        name: "campus-dashboard",
        url: "https://github.com/cedarville-it/campus-dashboard",
        defaultBranch: "main",
      }),
      createInstallationTokenForGit: vi.fn(),
      createRepository: vi.fn(),
      updateRepositoryDefaultBranch: vi.fn(),
      getBranchHead: vi.fn(),
      readRepositoryTextFiles: vi.fn(),
      commitFiles: vi.fn(),
      createPullRequestWithFiles: vi.fn(),
    };
    vi.mocked(createGitHubAppClient, { partial: true }).mockReturnValue(github);

    const formData = importForm();
    formData.set("repositoryUrl", "https://github.com/cedarville-it/campus-dashboard");
    formData.set("appName", "Campus Dashboard");

    await expect(addExistingAppAction(formData)).rejects.toThrow("unauthorized");

    expect(github.getRepository).not.toHaveBeenCalled();
    expect(prisma.appRequest.create).not.toHaveBeenCalled();
  });

  describe("addExistingAppFormAction", () => {
    beforeEach(() => {
      mockRedirect.mockClear();
    });

    it("returns a helpful inline error when the repository is missing or not public", async () => {
      vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
      const publicRepositoryFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          createJsonResponse(
            { message: "Not Found" },
            { status: 404, statusText: "Not Found" },
          ),
        );

      const formData = importForm();
      formData.set(
        "repositoryUrl",
        "https://github.com/external-org/missing-repo",
      );
      formData.set("appName", "Campus Dashboard");

      await expect(
        addExistingAppFormAction({ error: null }, formData, {
          publicRepositoryFetch,
        }),
      ).resolves.toEqual({
        error:
          "The portal could not find that repository on GitHub. Double-check the repository URL and make sure the repository is public so the portal can read it.",
      });
      expect(prisma.appRequest.create).not.toHaveBeenCalled();
      expect(mockRedirect).not.toHaveBeenCalled();
    });

    it("returns URL guidance when the value is not a GitHub repository URL", async () => {
      vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");

      const formData = importForm();
      formData.set("repositoryUrl", "https://example.com/owner/repo");
      formData.set("appName", "Campus Dashboard");

      await expect(
        addExistingAppFormAction({ error: null }, formData),
      ).resolves.toEqual({
        error: "Enter a GitHub repository URL.",
      });
      expect(prisma.appRequest.create).not.toHaveBeenCalled();
      expect(mockRedirect).not.toHaveBeenCalled();
    });

    it("redirects to onboarding when the submission succeeds", async () => {
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue({ id: "admin" } as never);
      vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
      vi.mocked(prisma.template.upsert).mockResolvedValue({
        id: "template-imported",
      } as Awaited<ReturnType<typeof prisma.template.upsert>>);
      vi.mocked(prisma.appRequest.create).mockResolvedValue({
        id: "req_form_success",
        supportReference: "SUP-123",
      } as Awaited<ReturnType<typeof prisma.appRequest.create>>);

      const formData = importForm();
      formData.set(
        "repositoryUrl",
        "https://github.com/cedarville-it/campus-dashboard",
      );
      formData.set("appName", "Campus Dashboard");

      await expect(
        addExistingAppFormAction({ error: null }, formData, {
          repository: {
            owner: "cedarville-it",
            name: "campus-dashboard",
            url: "https://github.com/cedarville-it/campus-dashboard",
            defaultBranch: "main",
          },
        }),
      ).rejects.toThrow("redirect:/onboarding/req_form_success");
      expect(mockRedirect).toHaveBeenCalledWith("/onboarding/req_form_success");
    });

    it("returns a generic inline error when the submission fails unexpectedly", async () => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      vi.mocked(resolveCurrentUserId).mockRejectedValue(
        new Error("unauthorized"),
      );

      const formData = importForm();
      formData.set(
        "repositoryUrl",
        "https://github.com/cedarville-it/campus-dashboard",
      );
      formData.set("appName", "Campus Dashboard");

      await expect(
        addExistingAppFormAction({ error: null }, formData),
      ).resolves.toEqual({
        error:
          "The portal could not check that repository right now. Try again or contact support.",
      });
      expect(consoleError).toHaveBeenCalled();
      expect(mockRedirect).not.toHaveBeenCalled();

      consoleError.mockRestore();
    });
  });

  it("can refresh publishing support through review for an already prepared never-published sign-in app", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_login_refresh", userId: "user-123", appName: "Campus Dashboard", sourceOfTruth: "IMPORTED_REPOSITORY",
      repositoryOwner: "cedarville-it", repositoryName: "campus-dashboard", repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED", repositoryAccessNote: "GitHub access is ready for @owner-name.",
      submittedConfig: { entraLogin: true },
      repositoryImport: { id: "import_login_refresh", preparationStatus: "COMMITTED" },
    } as ImportAppFixture);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ githubUsername: "owner-name" } as never);
    vi.mocked(prepareImportedRepository).mockResolvedValue({ status: "PULL_REQUEST_OPENED", commitSha: "commit-sha", pullRequestUrl: "https://github.com/cu/app/pull/1", runtime: IMPORTED_NEXT_RUNTIME, databaseProvider: "none", entraLogin: true });
    const form = new FormData(); form.set("preparationMode", "PULL_REQUEST");
    await prepareExistingAppAction("req_login_refresh", form, { github: {} as never });
    expect(prepareImportedRepository).toHaveBeenCalledWith(expect.objectContaining({ mode: "PULL_REQUEST" }));
  });
  it("does not refresh preparation for a legacy previously published app", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_published", sourceOfTruth: "IMPORTED_REPOSITORY", appName: "Published", publishStatus: "FAILED",
      repositoryOwner: "cu", repositoryName: "app", repositoryDefaultBranch: "main", submittedConfig: { entraLogin: true },
      publishAttempts: [{ status: "SUCCEEDED" }], repositoryImport: { id: "import", preparationStatus: "COMMITTED" },
    } as never);
    const form = new FormData(); form.set("preparationMode", "PULL_REQUEST");
    await expect(prepareExistingAppAction("req_published", form)).rejects.toThrow("not awaiting this action");
    expect(prepareImportedRepository).not.toHaveBeenCalled();
  });
  it("rejects pull-request mode while preparation is awaiting its initial choice", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_initial_mode",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_initial_mode",
        preparationMode: null,
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "PULL_REQUEST_OPENED",
      commitSha: "commit-sha",
      pullRequestUrl:
        "https://github.com/cedarville-it/campus-dashboard/pull/20",
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "PULL_REQUEST");

    await expect(
      prepareExistingAppAction("req_initial_mode", formData),
    ).rejects.toThrow("Imported app preparation is not awaiting this action.");
    expect(prisma.repositoryImport.updateMany).not.toHaveBeenCalled();
    expect(prepareImportedRepository).not.toHaveBeenCalled();
  });

  it("rejects a failed-preparation retry that changes the stored mode", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_retry_wrong_mode",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_retry_wrong_mode",
        preparationMode: "PULL_REQUEST",
        preparationStatus: "FAILED",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_retry_wrong_mode", formData),
    ).rejects.toThrow("Imported app preparation is not awaiting this action.");
    expect(prisma.repositoryImport.updateMany).not.toHaveBeenCalled();
    expect(prepareImportedRepository).not.toHaveBeenCalled();
  });

  it("rejects conflict review when GitHub access belongs to a different actor", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: "collaborator-name",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_conflict_wrong_actor",
      userId: "owner-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @owner-name.",
      repositoryImport: {
        id: "import_conflict_wrong_actor",
        compatibilityStatus: "CONFLICTED",
        preparationStatus: "BLOCKED",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "PULL_REQUEST_OPENED",
      commitSha: "commit-sha",
      pullRequestUrl:
        "https://github.com/cedarville-it/campus-dashboard/pull/21",
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "PULL_REQUEST");

    await expect(
      prepareExistingAppAction("req_conflict_wrong_actor", formData),
    ).rejects.toThrow(
      "GitHub access for the signed-in user is required before opening a review.",
    );
    expect(prisma.repositoryImport.updateMany).not.toHaveBeenCalled();
    expect(prepareImportedRepository).not.toHaveBeenCalled();
  });

  it("allows conflict review from the signed-in actor's durable grant after another actor writes shared status", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: "collaborator-name",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(prisma.auditLog.findFirst).mockResolvedValue({
      id: "audit-123", createdAt: new Date("2026-12-04T14:00:00Z"),
      event: "REPOSITORY_ACCESS_SUCCEEDED",
      details: {
        requestId: "req_conflict_concurrent_actor",
        actorUserId: "collaborator-123",
        githubUsername: "collaborator-name",
        accessStatus: "GRANTED",
      },
    } as Awaited<ReturnType<typeof prisma.auditLog.findFirst>>);
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_conflict_concurrent_actor",
      userId: "owner-123",
      appName: "Campus Dashboard",
      submittedConfig: {},
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "FAILED",
      repositoryAccessNote:
        "GitHub access failed for @owner-name: secret=owner-provider-detail",
      repositoryImport: {
        id: "import_conflict_concurrent_actor",
        compatibilityStatus: "CONFLICTED",
        preparationStatus: "BLOCKED",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "PULL_REQUEST_OPENED",
      commitSha: "commit-sha",
      pullRequestUrl:
        "https://github.com/cedarville-it/campus-dashboard/pull/23",
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "PULL_REQUEST");

    await expect(
      prepareExistingAppAction("req_conflict_concurrent_actor", formData),
    ).resolves.toBeUndefined();

    expect(prepareImportedRepository).toHaveBeenCalled();
    expect(prisma.auditLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          event: {
            in: [
              "REPOSITORY_ACCESS_SUCCEEDED",
              "REPOSITORY_ACCESS_FAILED",
              "REPOSITORY_ACCESS_CONFIRMATION_SUCCEEDED",
              "REPOSITORY_ACCESS_CONFIRMATION_FAILED",
            ],
          },
        }),
      }),
    );
  });

  it("rejects local upload confirmation when GitHub access belongs to a different actor", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: "collaborator-name",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_local_wrong_actor",
      userId: "owner-123",
      appName: "Campus Dashboard",
      submittedConfig: { localOnlySource: true },
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @owner-name.",
      repositoryImport: {
        id: "import_local_wrong_actor",
        preparationMode: null,
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_local_wrong_actor", formData),
    ).rejects.toThrow(
      "GitHub access for the signed-in user is required before confirming a local upload.",
    );
    expect(prisma.repositoryImport.updateMany).not.toHaveBeenCalled();
    expect(prepareImportedRepository).not.toHaveBeenCalled();
  });

  it("rejects a pull-request retry when GitHub access belongs to a different actor", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: "collaborator-name",
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_pr_retry_wrong_actor",
      userId: "owner-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @owner-name.",
      repositoryImport: {
        id: "import_pr_retry_wrong_actor",
        preparationMode: "PULL_REQUEST",
        preparationStatus: "FAILED",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "PULL_REQUEST_OPENED",
      commitSha: "commit-sha",
      pullRequestUrl:
        "https://github.com/cedarville-it/campus-dashboard/pull/22",
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "PULL_REQUEST");

    await expect(
      prepareExistingAppAction("req_pr_retry_wrong_actor", formData),
    ).rejects.toThrow(
      "GitHub access for the signed-in user is required before retrying a review.",
    );
    expect(prisma.repositoryImport.updateMany).not.toHaveBeenCalled();
    expect(prepareImportedRepository).not.toHaveBeenCalled();
  });

  it("rejects a local preparation retry when the actor has no GitHub access", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      githubUsername: null,
    } as Awaited<ReturnType<typeof prisma.user.findUnique>>);
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_local_retry_no_access",
      userId: "owner-123",
      appName: "Campus Dashboard",
      submittedConfig: { localOnlySource: true },
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "NOT_REQUESTED",
      repositoryAccessNote: null,
      repositoryImport: {
        id: "import_local_retry_no_access",
        preparationMode: "DIRECT_COMMIT",
        preparationStatus: "FAILED",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_local_retry_no_access", formData),
    ).rejects.toThrow(
      "GitHub access for the signed-in user is required before retrying a local upload.",
    );
    expect(prisma.repositoryImport.updateMany).not.toHaveBeenCalled();
    expect(prepareImportedRepository).not.toHaveBeenCalled();
  });

  it("prepares an imported app by direct commit", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_123",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_123",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await prepareExistingAppAction("req_123", formData, {
      github: {
        getBranchHead: vi.fn(),
        readRepositoryTextFiles: vi.fn(),
        commitFiles: vi.fn(),
        createPullRequestWithFiles: vi.fn(),
      },
    });

    expect(prepareImportedRepository).toHaveBeenCalledWith({
      appName: "Campus Dashboard",
      owner: "cedarville-it",
      name: "campus-dashboard",
      defaultBranch: "main",
      mode: "DIRECT_COMMIT",
      github: expect.any(Object),
    });
    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_123",
        preparationStatus: "PENDING_USER_CHOICE",
      },
      data: {
        preparationMode: "DIRECT_COMMIT",
        preparationStatus: "RUNNING",
        preparationErrorSummary: null,
      },
    });
    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_123" },
      data: expect.objectContaining({
        preparationMode: "DIRECT_COMMIT",
        preparationStatus: "COMMITTED",
        preparationPullRequestUrl: null,
        preparationErrorSummary: null,
      }),
    });
    expect(repairPublishingSetupForActor).toHaveBeenCalledWith({
      requestId: "req_123",
      actorUserId: "user-123",
      source: "portal-ui",
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "req_123",
      eventKey: "REPOSITORY_READY",
      actorUserId: "user-123",
      directRecipientUserIds: ["user-123"],
    });
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith("/download/req_123");
    expect(revalidatePath).toHaveBeenCalledWith("/onboarding/req_123");
  });

  it("allows a collaborator with app access to prepare an imported app", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_123",
      userId: "owner-123",
      appName: "Campus Dashboard",
      submittedConfig: {},
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_123",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await prepareExistingAppAction("req_123", formData, {
      github: {
        getBranchHead: vi.fn(),
        readRepositoryTextFiles: vi.fn(),
        commitFiles: vi.fn(),
        createPullRequestWithFiles: vi.fn(),
      },
    });

    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith({
      where: {
        id: "req_123",
        OR: [
          { userId: "collaborator-123" },
          {
            collaborators: {
              some: { userId: "collaborator-123" },
            },
          },
        ],
      },
      include: { repositoryImport: true, publishAttempts: { where: { status: "SUCCEEDED" }, take: 1, select: { status: true } } },
    });
    expect(prepareImportedRepository).toHaveBeenCalled();
  });

  it("persists detected FastAPI config before automatic publishing setup", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_fastapi_prepare",
      userId: "user-123",
      appName: "Reports API",
      submittedConfig: {
        repositoryUrl: "https://github.com/cedarville-it/reports-api",
        description: "Existing API.",
        customField: "preserved",
      },
      repositoryOwner: "cedarville-it",
      repositoryName: "reports-api",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_fastapi_prepare",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: fastApiRuntime,
      databaseProvider: "none",
      entraLogin: false,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await prepareExistingAppAction("req_fastapi_prepare", formData, {
      github: {
        getBranchHead: vi.fn(),
        readRepositoryTextFiles: vi.fn(),
        commitFiles: vi.fn(),
        createPullRequestWithFiles: vi.fn(),
      },
    });

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_fastapi_prepare" },
      data: {
        submittedConfig: {
          repositoryUrl: "https://github.com/cedarville-it/reports-api",
          description: "Existing API.",
          customField: "preserved",
          templateSlug: "imported-web-app",
          importRuntime: fastApiRuntime,
          databaseProvider: "none",
          entraLogin: false,
        },
      },
    });
    expect(
      vi.mocked(prisma.appRequest.update).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(repairPublishingSetupForActor).mock.invocationCallOrder[0],
    );
    expect(repairPublishingSetupForActor).toHaveBeenCalledWith({
      requestId: "req_fastapi_prepare",
      actorUserId: "user-123",
      source: "portal-ui",
    });
  });

  it("persists detected http.server config before automatic publishing setup", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_http_prepare",
      userId: "user-123",
      appName: "Static Site",
      submittedConfig: {
        repositoryUrl: "https://github.com/cedarville-it/static-site",
        description: "Existing static site.",
        customField: "preserved",
      },
      repositoryOwner: "cedarville-it",
      repositoryName: "static-site",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_http_prepare",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: httpServerRuntime,
      databaseProvider: "none",
      entraLogin: false,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await prepareExistingAppAction("req_http_prepare", formData, {
      github: {
        getBranchHead: vi.fn(),
        readRepositoryTextFiles: vi.fn(),
        commitFiles: vi.fn(),
        createPullRequestWithFiles: vi.fn(),
      },
    });

    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_http_prepare" },
      data: {
        submittedConfig: {
          repositoryUrl: "https://github.com/cedarville-it/static-site",
          description: "Existing static site.",
          customField: "preserved",
          templateSlug: "imported-web-app",
          importRuntime: httpServerRuntime,
          databaseProvider: "none",
          entraLogin: false,
        },
      },
    });
    expect(
      vi.mocked(prisma.appRequest.update).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(repairPublishingSetupForActor).mock.invocationCallOrder[0],
    );
    expect(repairPublishingSetupForActor).toHaveBeenCalledWith({
      requestId: "req_http_prepare",
      actorUserId: "user-123",
      source: "portal-ui",
    });
  });

  it("retries a failed imported app preparation", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_retry_preparation",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @portalstaff.",
      repositoryImport: {
        id: "import_retry_preparation",
        preparationMode: "PULL_REQUEST",
        preparationStatus: "FAILED",
        preparationErrorSummary: "GitHub API rate limit exceeded.",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "PULL_REQUEST_OPENED",
      commitSha: "commit-sha",
      pullRequestUrl: "https://github.com/cedarville-it/campus-dashboard/pull/7",
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "PULL_REQUEST");

    await prepareExistingAppAction("req_retry_preparation", formData, {
      github: {
        getBranchHead: vi.fn(),
        readRepositoryTextFiles: vi.fn(),
        commitFiles: vi.fn(),
        createPullRequestWithFiles: vi.fn(),
      },
    });

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_retry_preparation",
        preparationStatus: "FAILED",
        preparationMode: "PULL_REQUEST",
      },
      data: {
        preparationMode: "PULL_REQUEST",
        preparationStatus: "RUNNING",
        preparationErrorSummary: null,
      },
    });
    expect(prepareImportedRepository).toHaveBeenCalledWith({
      appName: "Campus Dashboard",
      owner: "cedarville-it",
      name: "campus-dashboard",
      defaultBranch: "main",
      mode: "PULL_REQUEST",
      github: expect.any(Object),
    });
    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_retry_preparation" },
      data: expect.objectContaining({
        preparationMode: "PULL_REQUEST",
        preparationStatus: "PULL_REQUEST_OPENED",
        preparationPullRequestUrl:
          "https://github.com/cedarville-it/campus-dashboard/pull/7",
        preparationErrorSummary: null,
      }),
    });
    expect(repairPublishingSetupForActor).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user-123" },
      select: { githubUsername: true },
    });
  });

  it("lets the same actor retry local preparation after a transient failure", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_local_retry",
      userId: "user-123",
      appName: "Campus Dashboard",
      submittedConfig: { localOnlySource: true },
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @portalstaff.",
      repositoryImport: {
        id: "import_local_retry",
        preparationMode: "DIRECT_COMMIT",
        preparationStatus: "FAILED",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_local_retry", formData),
    ).resolves.toBeUndefined();
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "user-123" },
      select: { githubUsername: true },
    });
    expect(prepareImportedRepository).toHaveBeenCalled();
  });

  it("returns an incompatible local app to repair and upload guidance", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_local_incompatible",
      userId: "user-123",
      appName: "Campus Dashboard",
      submittedConfig: { localOnlySource: true },
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @portalstaff.",
      repositoryImport: {
        id: "import_local_incompatible",
        compatibilityStatus: "NOT_SCANNED",
        preparationMode: null,
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockRejectedValue(
      Object.assign(
        new Error(
          "Repository is not compatible with v1 Azure publishing. Repository must be a root Next.js, Express, FastAPI, or Python static app for portal-managed Azure publishing.",
        ),
        { name: "RepositoryCompatibilityError" },
      ),
    );

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_local_incompatible", formData),
    ).resolves.toBeUndefined();
    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_local_incompatible" },
      data: {
        preparationMode: "DIRECT_COMMIT",
        compatibilityStatus: "UNSUPPORTED",
        preparationStatus: "PENDING_USER_CHOICE",
        preparationErrorSummary:
          "Repository is not compatible with v1 Azure publishing. Repository must be a root Next.js, Express, FastAPI, or Python static app for portal-managed Azure publishing.",
      },
    });
    expect(revalidatePath).toHaveBeenCalledWith(
      "/onboarding/req_local_incompatible",
    );
  });

  it("returns an incompatible GitHub import to the onboarding page without throwing", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_github_incompatible",
      userId: "user-123",
      appName: "Campus Dashboard",
      submittedConfig: {},
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @portalstaff.",
      repositoryImport: {
        id: "import_github_incompatible",
        compatibilityStatus: "NOT_SCANNED",
        preparationMode: null,
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockRejectedValue(
      Object.assign(
        new Error(
          "Repository is not compatible with v1 Azure publishing. Fastify repositories are not currently supported.",
        ),
        { name: "RepositoryCompatibilityError" },
      ),
    );

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_github_incompatible", formData),
    ).resolves.toBeUndefined();
    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_github_incompatible" },
      data: {
        preparationMode: "DIRECT_COMMIT",
        compatibilityStatus: "UNSUPPORTED",
        preparationStatus: "FAILED",
        preparationErrorSummary:
          "Repository is not compatible with v1 Azure publishing. Fastify repositories are not currently supported.",
      },
    });
    expect(revalidatePath).toHaveBeenCalledWith(
      "/onboarding/req_github_incompatible",
    );
  });

  it("re-confirms repaired local code and clears the incompatible state", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_local_repaired",
      userId: "user-123",
      appName: "Campus Dashboard",
      submittedConfig: { localOnlySource: true },
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @portalstaff.",
      repositoryImport: {
        id: "import_local_repaired",
        compatibilityStatus: "UNSUPPORTED",
        preparationMode: "DIRECT_COMMIT",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_local_repaired", formData),
    ).resolves.toBeUndefined();
    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_local_repaired" },
      data: expect.objectContaining({
        compatibilityStatus: "COMPATIBLE",
        preparationStatus: "COMMITTED",
        preparationErrorSummary: null,
      }),
    });
  });

  it("keeps committed preparation intact when automatic setup cannot be started", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_preflight_failed",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_preflight_failed",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });
    vi.mocked(repairPublishingSetupForActor).mockRejectedValue(
      new Error("Azure app settings are missing."),
    );

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_preflight_failed", formData, {
        github: {
          getBranchHead: vi.fn(),
          readRepositoryTextFiles: vi.fn(),
          commitFiles: vi.fn(),
          createPullRequestWithFiles: vi.fn(),
        },
      }),
    ).resolves.toBeUndefined();

    expect(repairPublishingSetupForActor).toHaveBeenCalledWith({
      requestId: "req_preflight_failed",
      actorUserId: "user-123",
      source: "portal-ui",
    });
    expect(prisma.appRequest.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ publishingSetupStatus: "NEEDS_REPAIR" }),
    }));
    expect(prisma.repositoryImport.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ preparationStatus: "FAILED" }),
    }));
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith("/download/req_preflight_failed");
    expect(
      vi.mocked(prisma.appRequest.update).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(revalidatePath).mock.invocationCallOrder[0]);
  });

  it("records publishing-file conflicts as blocked feedback without throwing", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_456",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_456",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockRejectedValue(
      new Error(
        "Repository has publishing file conflicts. app-portal/deployment-manifest.json already exists.",
      ),
    );

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_456", formData, {
        github: {
          getBranchHead: vi.fn(),
          readRepositoryTextFiles: vi.fn(),
          commitFiles: vi.fn(),
          createPullRequestWithFiles: vi.fn(),
        },
      }),
    ).resolves.toBeUndefined();

    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_456" },
      data: expect.objectContaining({
        preparationMode: "DIRECT_COMMIT",
        compatibilityStatus: "CONFLICTED",
        preparationStatus: "BLOCKED",
        preparationErrorSummary:
          "Repository has publishing file conflicts. app-portal/deployment-manifest.json already exists. The portal will not overwrite existing publishing files directly. Open a safe GitHub review to compare and approve the proposed publishing changes.",
      }),
    });
    expect(recordAuditEvent).toHaveBeenCalledWith(
      "REPOSITORY_PREPARATION_FAILED",
      {
        actorUserId: "user-123",
        requestId: "req_456",
        mode: "DIRECT_COMMIT",
        targetRepository: "cedarville-it/campus-dashboard",
        error:
          "Repository has publishing file conflicts. app-portal/deployment-manifest.json already exists. The portal will not overwrite existing publishing files directly. Open a safe GitHub review to compare and approve the proposed publishing changes.",
      },
    );
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "req_456",
      eventKey: "REPOSITORY_FAILED",
      actorUserId: "user-123",
      directRecipientUserIds: ["user-123"],
    });
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith("/download/req_456");
  });

  it("opens a preparation PR from a conflict-blocked imported app", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_conflict_pr",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryAccessStatus: "GRANTED",
      repositoryAccessNote: "GitHub access is ready for @portalstaff.",
      repositoryImport: {
        id: "import_conflict_pr",
        compatibilityStatus: "CONFLICTED",
        preparationStatus: "BLOCKED",
        preparationErrorSummary:
          "Repository has publishing file conflicts. app-portal/deployment-manifest.json already exists.",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "PULL_REQUEST_OPENED",
      commitSha: "commit-sha",
      pullRequestUrl: "https://github.com/cedarville-it/campus-dashboard/pull/8",
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "PULL_REQUEST");

    await prepareExistingAppAction("req_conflict_pr", formData, {
      github: {
        getBranchHead: vi.fn(),
        readRepositoryTextFiles: vi.fn(),
        commitFiles: vi.fn(),
        createPullRequestWithFiles: vi.fn(),
      },
    });

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_conflict_pr",
        compatibilityStatus: "CONFLICTED",
        preparationStatus: "BLOCKED",
      },
      data: {
        preparationMode: "PULL_REQUEST",
        preparationStatus: "RUNNING",
        preparationErrorSummary: null,
      },
    });
    expect(prepareImportedRepository).toHaveBeenCalledWith({
      appName: "Campus Dashboard",
      owner: "cedarville-it",
      name: "campus-dashboard",
      defaultBranch: "main",
      mode: "PULL_REQUEST",
      github: expect.any(Object),
    });
    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_conflict_pr" },
      data: expect.objectContaining({
        preparationMode: "PULL_REQUEST",
        preparationStatus: "PULL_REQUEST_OPENED",
        preparationPullRequestUrl:
          "https://github.com/cedarville-it/campus-dashboard/pull/8",
        preparationErrorSummary: null,
      }),
    });
  });

  it("still raises unexpected preparation failures after recording them", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_unexpected",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_unexpected",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockRejectedValue(
      new Error("GitHub API rate limit exceeded."),
    );

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_unexpected", formData, {
        github: {
          getBranchHead: vi.fn(),
          readRepositoryTextFiles: vi.fn(),
          commitFiles: vi.fn(),
          createPullRequestWithFiles: vi.fn(),
        },
      }),
    ).rejects.toThrow("GitHub API rate limit exceeded.");

    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_unexpected" },
      data: expect.objectContaining({
        preparationMode: "DIRECT_COMMIT",
        preparationStatus: "FAILED",
        preparationErrorSummary: "GitHub API rate limit exceeded.",
      }),
    });
  });

  it("keeps GitHub authentication preparation failures on the page after recording them", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_github_auth",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_github_auth",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockRejectedValue(
      Object.assign(
        new Error(
          "GitHub API request failed: 401 Unauthorized - Requires authentication",
        ),
        { status: 401 },
      ),
    );

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_github_auth", formData, {
        github: {
          getBranchHead: vi.fn(),
          readRepositoryTextFiles: vi.fn(),
          commitFiles: vi.fn(),
          createPullRequestWithFiles: vi.fn(),
        },
      }),
    ).resolves.toBeUndefined();

    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_github_auth" },
      data: expect.objectContaining({
        preparationMode: "DIRECT_COMMIT",
        preparationStatus: "FAILED",
        preparationErrorSummary:
          "GitHub App authentication failed while preparing the repository (GitHub returned 401 Requires authentication). Ask an administrator to verify the GitHub App ID, private key, installation mapping, and repository permissions, then retry publishing setup.",
      }),
    });
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith("/download/req_github_auth");
  });

  it("keeps GitHub integration permission preparation failures on the page after recording them", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_github_forbidden",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_github_forbidden",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockRejectedValue(
      Object.assign(
        new Error(
          "GitHub API request failed: 403 Forbidden - Resource not accessible by integration",
        ),
        { status: 403 },
      ),
    );

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_github_forbidden", formData, {
        github: {
          getBranchHead: vi.fn(),
          readRepositoryTextFiles: vi.fn(),
          commitFiles: vi.fn(),
          createPullRequestWithFiles: vi.fn(),
        },
      }),
    ).resolves.toBeUndefined();

    expect(prisma.repositoryImport.update).toHaveBeenCalledWith({
      where: { id: "import_github_forbidden" },
      data: expect.objectContaining({
        preparationMode: "DIRECT_COMMIT",
        preparationStatus: "FAILED",
        preparationErrorSummary:
          "GitHub App permissions are missing for this repository (GitHub returned 403 Resource not accessible by integration). Ask an administrator to update the GitHub App installation with repository contents and pull request access, then retry publishing setup.",
      }),
    });
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith(
      "/download/req_github_forbidden",
    );
  });

  it("rejects preparation unless the import is awaiting a user choice", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_stale",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_stale",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    vi.mocked(prisma.repositoryImport.updateMany).mockResolvedValueOnce({
      count: 0,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await expect(
      prepareExistingAppAction("req_stale", formData, {
        github: {
          getBranchHead: vi.fn(),
          readRepositoryTextFiles: vi.fn(),
          commitFiles: vi.fn(),
          createPullRequestWithFiles: vi.fn(),
        },
      }),
    ).rejects.toThrow("Imported app preparation is not awaiting this action.");

    expect(prisma.repositoryImport.updateMany).not.toHaveBeenCalled();
    expect(prepareImportedRepository).not.toHaveBeenCalled();
  });

  it("prepares with a case-insensitive installation lookup", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_789",
      userId: "user-123",
      appName: "Campus Dashboard",
      repositoryOwner: "Cedarville-IT",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_789",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    vi.mocked(prepareImportedRepository).mockResolvedValue({
      status: "COMMITTED",
      commitSha: "commit-sha",
      pullRequestUrl: null,
      runtime: IMPORTED_NEXT_RUNTIME,
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    const formData = new FormData();
    formData.set("preparationMode", "DIRECT_COMMIT");

    await prepareExistingAppAction("req_789", formData);

    expect(createGitHubAppClient).toHaveBeenCalledWith({
      appId: "123",
      privateKey: "key",
      installationId: "111",
    });
    expect(prepareImportedRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: "Cedarville-IT",
        github: expect.any(Object),
      }),
    );
  });

  it("marks opened preparation PRs committed when publishing files reach the default branch", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_verify",
      userId: "user-123",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_verify",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        "package.json": readyPackageJson,
        ...Object.fromEntries(
          PUBLISHING_BUNDLE_PATHS.map((path) => [path, "content"]),
        ),
      }),
    };

    await verifyExistingAppPreparationAction("req_verify", { github });

    expect(github.readRepositoryTextFiles).toHaveBeenCalledWith({
      owner: "cedarville-it",
      name: "campus-dashboard",
      ref: "main",
      paths: [
        "package.json",
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "bun.lock",
        "bun.lockb",
        "pnpm-workspace.yaml",
        "turbo.json",
        "lerna.json",
        "nx.json",
        "requirements.txt",
        "pyproject.toml",
        "main.py",
        "app.py",
        "index.html",
        httpServerStartPath,
        ...PUBLISHING_BUNDLE_PATHS,
      ],
    });
    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_verify",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
      data: {
        preparationStatus: "COMMITTED",
        preparationErrorSummary: null,
      },
    });
    expect(recordAuditEvent).toHaveBeenCalledWith(
      "REPOSITORY_PREPARATION_VERIFIED",
      {
        actorUserId: "user-123",
        requestId: "req_verify",
        targetRepository: "cedarville-it/campus-dashboard",
      },
    );
    expect(repairPublishingSetupForActor).toHaveBeenCalledWith({
      requestId: "req_verify",
      actorUserId: "user-123",
      source: "portal-ui",
    });
    expect(safeNotifyAppEvent).toHaveBeenCalledWith({
      appRequestId: "req_verify",
      eventKey: "REPOSITORY_READY",
      actorUserId: "user-123",
      directRecipientUserIds: ["user-123"],
    });
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith("/download/req_verify");
    expect(revalidatePath).toHaveBeenCalledWith("/onboarding/req_verify");
  });

  it("allows a collaborator with app access to verify imported app preparation", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("collaborator-123");
    vi.mocked(prisma.userRole.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_verify",
      userId: "owner-123",
      submittedConfig: {},
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_verify",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        "package.json": readyPackageJson,
        ...Object.fromEntries(
          PUBLISHING_BUNDLE_PATHS.map((path) => [path, "content"]),
        ),
      }),
    };

    await verifyExistingAppPreparationAction("req_verify", { github });

    expect(prisma.appRequest.findFirst).toHaveBeenCalledWith({
      where: {
        id: "req_verify",
        OR: [
          { userId: "collaborator-123" },
          {
            collaborators: {
              some: { userId: "collaborator-123" },
            },
          },
        ],
      },
      include: { repositoryImport: true },
    });
    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_verify",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
      data: {
        preparationStatus: "COMMITTED",
        preparationErrorSummary: null,
      },
    });
  });

  it("persists verified FastAPI config before automatic publishing setup after review", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_verify_fastapi",
      userId: "user-123",
      submittedConfig: {
        repositoryUrl: "https://github.com/cedarville-it/reports-api",
        description: "Existing API.",
        customField: "preserved",
      },
      repositoryOwner: "cedarville-it",
      repositoryName: "reports-api",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_verify_fastapi",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue(fastApiReadyFiles),
    };

    await verifyExistingAppPreparationAction("req_verify_fastapi", { github });

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_verify_fastapi",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
      data: {
        preparationStatus: "COMMITTED",
        preparationErrorSummary: null,
      },
    });
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_verify_fastapi" },
      data: {
        submittedConfig: {
          repositoryUrl: "https://github.com/cedarville-it/reports-api",
          description: "Existing API.",
          customField: "preserved",
          templateSlug: "imported-web-app",
          importRuntime: fastApiRuntime,
          databaseProvider: "none",
          entraLogin: false,
        },
      },
    });
    expect(
      vi.mocked(prisma.appRequest.update).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(repairPublishingSetupForActor).mock.invocationCallOrder[0],
    );
    expect(repairPublishingSetupForActor).toHaveBeenCalledWith({
      requestId: "req_verify_fastapi",
      actorUserId: "user-123",
      source: "portal-ui",
    });
  });

  it("persists verified http.server config before automatic publishing setup after review", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_verify_http",
      userId: "user-123",
      submittedConfig: {
        repositoryUrl: "https://github.com/cedarville-it/static-site",
        description: "Existing static site.",
        customField: "preserved",
      },
      repositoryOwner: "cedarville-it",
      repositoryName: "static-site",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_verify_http",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue(httpServerReadyFiles),
    };

    await verifyExistingAppPreparationAction("req_verify_http", { github });

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_verify_http",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
      data: {
        preparationStatus: "COMMITTED",
        preparationErrorSummary: null,
      },
    });
    expect(prisma.appRequest.update).toHaveBeenCalledWith({
      where: { id: "req_verify_http" },
      data: {
        submittedConfig: {
          repositoryUrl: "https://github.com/cedarville-it/static-site",
          description: "Existing static site.",
          customField: "preserved",
          templateSlug: "imported-web-app",
          importRuntime: httpServerRuntime,
          databaseProvider: "none",
          entraLogin: false,
        },
      },
    });
    expect(
      vi.mocked(prisma.appRequest.update).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(repairPublishingSetupForActor).mock.invocationCallOrder[0],
    );
    expect(repairPublishingSetupForActor).toHaveBeenCalledWith({
      requestId: "req_verify_http",
      actorUserId: "user-123",
      source: "portal-ui",
    });
  });

  it("keeps verified preparation intact when automatic setup cannot be started", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_verify_preflight_failed",
      userId: "user-123",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_verify_preflight_failed",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    vi.mocked(repairPublishingSetupForActor).mockRejectedValue(
      new Error("Workflow dispatch is not configured."),
    );
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        "package.json": readyPackageJson,
        ...Object.fromEntries(
          PUBLISHING_BUNDLE_PATHS.map((path) => [path, "content"]),
        ),
      }),
    };

    await expect(
      verifyExistingAppPreparationAction("req_verify_preflight_failed", {
        github,
      }),
    ).resolves.toBeUndefined();

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_verify_preflight_failed",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
      data: {
        preparationStatus: "COMMITTED",
        preparationErrorSummary: null,
      },
    });
    expect(repairPublishingSetupForActor).toHaveBeenCalledWith({
      requestId: "req_verify_preflight_failed",
      actorUserId: "user-123",
      source: "portal-ui",
    });
    expect(prisma.appRequest.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ publishingSetupStatus: "NEEDS_REPAIR" }),
    }));
    expect(prisma.repositoryImport.update).not.toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ preparationStatus: "FAILED" }),
    }));
    expect(revalidatePath).toHaveBeenCalledWith("/apps");
    expect(revalidatePath).toHaveBeenCalledWith(
      "/download/req_verify_preflight_failed",
    );
    expect(
      vi.mocked(prisma.appRequest.update).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(revalidatePath).mock.invocationCallOrder[0]);
  });

  it("rejects verification until a conflict review has been opened", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_verify_blocked",
      userId: "user-123",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_verify_blocked",
        compatibilityStatus: "CONFLICTED",
        preparationStatus: "BLOCKED",
      },
    } as ImportAppFixture);

    await expect(
      verifyExistingAppPreparationAction("req_verify_blocked", {
        github: {
          readRepositoryTextFiles: vi.fn().mockResolvedValue({
            "package.json": readyPackageJson,
            ...Object.fromEntries(
              PUBLISHING_BUNDLE_PATHS.map((path) => [path, "content"]),
            ),
          }),
        },
      }),
    ).rejects.toThrow(
      "Imported app preparation is not awaiting PR merge verification.",
    );
  });

  it("marks an opened conflict review committed when required publishing files reach the default branch", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_verify_conflict",
      userId: "user-123",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_verify_conflict",
        compatibilityStatus: "CONFLICTED",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        "package.json": readyPackageJson,
        ...Object.fromEntries(
          PUBLISHING_BUNDLE_PATHS.map((path) => [path, "content"]),
        ),
      }),
    };

    await verifyExistingAppPreparationAction("req_verify_conflict", { github });

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_verify_conflict",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
      data: {
        preparationStatus: "COMMITTED",
        preparationErrorSummary: null,
      },
    });
  });

  it("rejects preparation verification unless the import is awaiting PR merge verification", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_pending",
      userId: "user-123",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_pending",
        preparationStatus: "PENDING_USER_CHOICE",
      },
    } as ImportAppFixture);
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        "package.json": readyPackageJson,
        ...Object.fromEntries(
          PUBLISHING_BUNDLE_PATHS.map((path) => [path, "content"]),
        ),
      }),
    };

    await expect(
      verifyExistingAppPreparationAction("req_pending", { github }),
    ).rejects.toThrow(
      "Imported app preparation is not awaiting PR merge verification.",
    );

    expect(github.readRepositoryTextFiles).not.toHaveBeenCalled();
    expect(prisma.repositoryImport.update).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalledWith(
      "REPOSITORY_PREPARATION_VERIFIED",
      expect.anything(),
    );
  });

  it("keeps preparation in PR-opened state when publishing files are still missing", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_missing",
      userId: "user-123",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_missing",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    const [missingPath, ...presentPaths] = PUBLISHING_BUNDLE_PATHS;
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        "package.json": readyPackageJson,
        ...Object.fromEntries(presentPaths.map((path) => [path, "content"])),
      }),
    };

    await verifyExistingAppPreparationAction("req_missing", { github });

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_missing",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
      data: {
        preparationErrorSummary: `Missing publishing files on default branch: ${missingPath}`,
      },
    });
    expect(recordAuditEvent).not.toHaveBeenCalledWith(
      "REPOSITORY_PREPARATION_VERIFIED",
      expect.anything(),
    );
  });

  it("does not overwrite a concurrent committed transition with stale not-ready feedback", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_verify_concurrent",
      userId: "user-123",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_verify_concurrent",
        preparationStatus: "PULL_REQUEST_OPENED",
        preparationPullRequestUrl:
          "https://github.com/cedarville-it/campus-dashboard/pull/15",
      },
    } as ImportAppFixture);
    vi.mocked(prisma.repositoryImport.updateMany).mockResolvedValueOnce({
      count: 0,
    });
    const [missingPath, ...presentPaths] = PUBLISHING_BUNDLE_PATHS;
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        "package.json": readyPackageJson,
        ...Object.fromEntries(presentPaths.map((path) => [path, "content"])),
      }),
    };

    await expect(
      verifyExistingAppPreparationAction("req_verify_concurrent", { github }),
    ).resolves.toBeUndefined();

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_verify_concurrent",
        preparationStatus: "PULL_REQUEST_OPENED",
        preparationPullRequestUrl:
          "https://github.com/cedarville-it/campus-dashboard/pull/15",
      },
      data: {
        preparationErrorSummary: `Missing publishing files on default branch: ${missingPath}`,
      },
    });
    expect(prisma.repositoryImport.update).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalledWith(
      "REPOSITORY_PREPARATION_VERIFIED",
      expect.anything(),
    );
  });

  it("keeps preparation in PR-opened state when package.json readiness is incomplete", async () => {
    vi.mocked(resolveCurrentUserId).mockResolvedValue("user-123");
    vi.mocked(prisma.appRequest.findFirst, { partial: true }).mockResolvedValue({
      id: "req_incomplete_package",
      userId: "user-123",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      repositoryDefaultBranch: "main",
      repositoryImport: {
        id: "import_incomplete_package",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
    } as ImportAppFixture);
    const github = {
      readRepositoryTextFiles: vi.fn().mockResolvedValue({
        "package.json": JSON.stringify({
          scripts: { build: "next build" },
          dependencies: { next: "15.5.15" },
        }),
        ...Object.fromEntries(
          PUBLISHING_BUNDLE_PATHS.map((path) => [path, "content"]),
        ),
      }),
    };

    await verifyExistingAppPreparationAction("req_incomplete_package", { github });

    expect(prisma.repositoryImport.updateMany).toHaveBeenCalledWith({
      where: {
        id: "import_incomplete_package",
        preparationStatus: "PULL_REQUEST_OPENED",
      },
      data: {
        preparationErrorSummary:
          'Repository is not ready for publishing: package.json is missing a start script; the portal can add "next start".; package.json is missing engines.node; the portal can add ">=24".',
      },
    });
    expect(prisma.repositoryImport.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ preparationStatus: "COMMITTED" }),
      }),
    );
  });
});

describe("MCP import source identity", () => {
  it("rejects a transferred source before it can become in-place adoption", async () => {
    vi.clearAllMocks();
    const { addExistingAppForActor } = await import("./service");
    const form = importForm();
    form.set("repositoryUrl", "https://github.com/outside/old-name");
    form.set("appName", "Existing app");
    await expect(addExistingAppForActor({ userId: "user-1", isAdmin: false, source: "codex-mcp" }, form, {
      requestIdentity: { requestId: "stable-app", digest: "digest" },
      repository: { owner: "cedarville", name: "managed-app", url: "https://github.com/cedarville/managed-app", defaultBranch: "main" },
    })).rejects.toMatchObject({ name: "RepositoryImportInputError" });
    expect(queueExternalRepositoryImport).not.toHaveBeenCalled();
    expect(prisma.appRequest.create).not.toHaveBeenCalled();
  });
});
