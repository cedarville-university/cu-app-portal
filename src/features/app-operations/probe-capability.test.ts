// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ run: vi.fn(), latest: vi.fn(), files: vi.fn() }));
vi.mock("@/features/repositories/config", () => ({ loadGitHubAppConfig: () => ({ allowedOrgs: ["owner"], installationIdsByOrg: { owner: "1" } }) }));
vi.mock("@/features/repositories/github-app", () => ({ createGitHubAppClient: () => ({ getWorkflowRun: mocks.run, getLatestWorkflowRun: mocks.latest, readRepositoryTextFiles: mocks.files }) }));
import { deployedDatabaseCapability } from "./probe-capability";
const app = { publishStatus: "SUCCEEDED", repositoryOwner: "owner", repositoryName: "app", repositoryDefaultBranch: "main", publishAttempts: [{ githubWorkflowRunId: "123" }] };
const run = { id: "123", path: ".github/workflows/deploy-azure-app-service.yml", headBranch: "main", headSha: "a".repeat(40), status: "completed", conclusion: "success" };
const manifest = (syntheticPersistence = true) => ({ "app-portal/deployment-manifest.json": JSON.stringify({ diagnostics: { database: { protocol: "v1", path: "/api/cu-launch/diagnostics/database", syntheticPersistence } } }) });
beforeEach(() => { vi.resetAllMocks(); mocks.run.mockResolvedValue(run); mocks.latest.mockResolvedValue(run); mocks.files.mockResolvedValue(manifest()); });
it("discovers diagnostics added by an automatic deployment after the portal baseline", async () => {
  mocks.latest.mockResolvedValue({ ...run, id: "456", headSha: "b".repeat(40) });
  mocks.files.mockImplementation(async ({ ref }) => ref === "b".repeat(40) ? manifest() : {});
  expect(await deployedDatabaseCapability(app as never)).toMatchObject({ syntheticPersistence: true, deploymentIdentity: `github-run:456@${"b".repeat(40)}` });
  expect(mocks.latest).toHaveBeenCalledWith({ owner: "owner", name: "app", branch: "main", workflowFileName: "deploy-azure-app-service.yml" });
  expect(mocks.run).not.toHaveBeenCalled();
});
it("uses the newest artifact's opt-out instead of the older recorded opt-in", async () => {
  mocks.latest.mockResolvedValue({ ...run, id: "456", headSha: "b".repeat(40) });
  mocks.files.mockImplementation(async ({ ref }) => manifest(ref !== "b".repeat(40)));
  expect(await deployedDatabaseCapability(app as never)).toMatchObject({ syntheticPersistence: false, deploymentIdentity: `github-run:456@${"b".repeat(40)}` });
});
it("recognizes a successful auto-deploy after a recorded publish failure", async () => {
  expect(await deployedDatabaseCapability({ ...app, publishStatus: "FAILED" } as never)).toMatchObject({ deploymentIdentity: `github-run:123@${run.headSha}` });
});
it("does not require a portal-recorded run for an already published app", async () => {
  expect(await deployedDatabaseCapability({ ...app, publishAttempts: [] } as never)).toMatchObject({ deploymentIdentity: `github-run:123@${run.headSha}` });
});
it.each([{ id: "invalid" }, { headBranch: "unreviewed" }, { path: ".github/workflows/unrelated.yml" }, { headSha: "main" }])("rejects mismatched latest workflow identity %j", async change => {
  mocks.latest.mockResolvedValue({ ...run, ...change }); await expect(deployedDatabaseCapability(app as never)).rejects.toThrow(); expect(mocks.files).not.toHaveBeenCalled();
});
it.each([{ status: "in_progress", conclusion: null }, { status: "queued", conclusion: null }, { conclusion: "failure" }, { conclusion: "cancelled" }, { conclusion: "skipped" }])("never falls back to older success when the newest run is inconclusive %j", async change => {
  mocks.latest.mockResolvedValue({ ...run, id: "456", ...change });
  await expect(deployedDatabaseCapability(app as never)).rejects.toThrow();
  expect(mocks.files).not.toHaveBeenCalled(); expect(mocks.run).not.toHaveBeenCalled();
});
it("does not fall back to recorded evidence when GitHub discovery is unavailable", async () => {
  mocks.latest.mockRejectedValue(new Error("provider unavailable"));
  await expect(deployedDatabaseCapability(app as never)).rejects.toThrow(); expect(mocks.files).not.toHaveBeenCalled();
});
it("refuses source discovery outside the configured managed organization", async () => {
  expect(await deployedDatabaseCapability({ ...app, repositoryOwner: "foreign" } as never)).toBeNull();
  expect(mocks.latest).not.toHaveBeenCalled(); expect(mocks.files).not.toHaveBeenCalled();
});
it("returns unsupported when the latest successful artifact omits the capability", async () => {
  mocks.files.mockResolvedValue({ "app-portal/deployment-manifest.json": "{}" });
  expect(await deployedDatabaseCapability(app as never)).toBeNull();
});
it("pins discovery to the verified run SHA", async () => {
  expect(await deployedDatabaseCapability(app as never)).toMatchObject({ deploymentIdentity: `github-run:123@${run.headSha}` });
  expect(mocks.files).toHaveBeenCalledWith(expect.objectContaining({ ref: run.headSha }));
});
