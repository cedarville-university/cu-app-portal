// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { getAppDiagnostics } from "./diagnostics";
import { PortalApiError } from "@/features/portal-api/errors";

const app = { id: "app", userId: "owner", supportReference: "SUP-1", azureResourceGroup: "rg-apps", azureWebAppName: "app-one",
  azureDefaultHostName: "app-one.azurewebsites.net", template: { slug: "web-app" }, publishAttempts: [{ id: "attempt", githubWorkflowRunId: "123", status: "FAILED" }],
  repositoryOwner: "cedarville", repositoryName: "app", healthStatus: "UNHEALTHY", healthCheckedAt: null, publishingSetupStatus: "READY", publishStatus: "FAILED" };

describe("owner startup diagnostics", () => {
  it.each(["absent", "unavailable", "unowned"])("does not read Azure logs when metadata is %s but preserves GitHub evidence", async reason => {
    const deps = { authorize: vi.fn().mockResolvedValue(app), metadata: reason === "absent" ? vi.fn().mockResolvedValue({ exists: false, state: "UNKNOWN" })
      : vi.fn().mockRejectedValue(reason === "unowned" ? new PortalApiError("ACTION_REQUIRED", "Unowned") : new Error("provider")),
      logs: { readAzure: vi.fn().mockResolvedValue({ entries: [], next: null }), readGitHub: vi.fn().mockResolvedValue({ entries: [{ source: "github", status: "available", text: "build failed" }], next: null }) } };
    const result = await getAppDiagnostics("owner", "app", deps as never);
    expect(deps.logs.readAzure).not.toHaveBeenCalled(); expect(result.logs).toContainEqual(expect.objectContaining({ source: "github", text: "build failed" }));
  });
  it.each([{ repositoryOwner: "other" }, { repositoryName: "other" }, { publishAttempts: [{ id: "attempt", githubWorkflowRunId: "456" }] }])("rejects repository/run drift %j", async changes => {
    const deps = { authorize: vi.fn().mockResolvedValueOnce(app).mockResolvedValue({ ...app, ...changes }), metadata: vi.fn().mockResolvedValue({ exists: true, state: "Running" }), logs: { readAzure: vi.fn().mockResolvedValue({ entries: [] }), readGitHub: vi.fn().mockResolvedValue({ entries: [] }) } };
    await expect(getAppDiagnostics("owner", "app", deps as never)).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("rejects an observation after its target changes", async () => {
    const deps = { authorize: vi.fn().mockResolvedValueOnce(app).mockResolvedValue({ ...app, azureWebAppName: "replacement" }), metadata: vi.fn().mockResolvedValue({ state: "Running" }),
      logs: { readAzure: vi.fn().mockResolvedValue({ entries: [], next: null }), readGitHub: vi.fn().mockResolvedValue({ entries: [], next: null }) } };
    await expect(getAppDiagnostics("owner", "app", deps as never)).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("returns bounded redacted startup evidence and failure categories", async () => {
    const deps = { authorize: vi.fn().mockResolvedValue(app), metadata: vi.fn().mockResolvedValue({ exists: true, state: "Running" }),
      logs: { readAzure: vi.fn().mockResolvedValue({ entries: [{ source: "azure_runtime", status: "available", text: "Prisma migration failed DATABASE_URL=postgresql://user:secret@server/db\nModuleNotFoundError: missing" }], next: null }),
        readGitHub: vi.fn().mockResolvedValue({ entries: [{ source: "github", status: "empty" }], next: null }) } };
    const result = await getAppDiagnostics("owner", "app", deps as never);
    expect(result).toMatchObject({ appId: "app", appServiceState: "RUNNING", attemptId: "attempt",
      categories: expect.arrayContaining(["MIGRATION_FAILURE", "MISSING_DEPENDENCY"]), collectedAt: expect.any(String), resourceChangesPerformed: false });
    expect(JSON.stringify(result)).not.toContain("user:secret");
    expect(result.logs[0].text!.length).toBeLessThanOrEqual(8192);
  });
  it("rejects collaborators/foreign apps before any provider read", async () => {
    const deps = { authorize: vi.fn().mockRejectedValue(new PortalApiError("NOT_FOUND", "App not found.")), metadata: vi.fn(), logs: { readAzure: vi.fn(), readGitHub: vi.fn() } };
    await expect(getAppDiagnostics("collaborator", "app", deps as never)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(deps.metadata).not.toHaveBeenCalled(); expect(deps.logs.readAzure).not.toHaveBeenCalled();
  });
  it("reports unavailable logging instead of enabling it or echoing provider payloads", async () => {
    const deps = { authorize: vi.fn().mockResolvedValue(app), metadata: vi.fn().mockRejectedValue(new Error("secret=metadata")),
      logs: { readAzure: vi.fn().mockRejectedValue(new Error("secret=logs")), readGitHub: vi.fn().mockRejectedValue(new Error("secret=github")) } };
    const result = await getAppDiagnostics("owner", "app", deps as never);
    expect(result).toMatchObject({ appServiceState: "UNKNOWN", logs: expect.arrayContaining([expect.objectContaining({ status: "unavailable" })]) });
    expect(JSON.stringify(result)).not.toContain("secret=");
  });
});
