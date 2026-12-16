// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ run: vi.fn(), latest: vi.fn(), files: vi.fn() }));
vi.mock("@/features/repositories/config", () => ({ loadGitHubAppConfig: () => ({ allowedOrgs: ["owner"], installationIdsByOrg: { owner: "1" } }) }));
vi.mock("@/features/repositories/github-app", () => ({ createGitHubAppClient: () => ({ getWorkflowRun: mocks.run, getLatestWorkflowRun: mocks.latest, readRepositoryTextFiles: mocks.files }) }));
import { deployedDatabaseCapability } from "./probe-capability";
const app = { publishStatus: "SUCCEEDED", repositoryOwner: "owner", repositoryName: "app", repositoryDefaultBranch: "main", publishAttempts: [{ githubWorkflowRunId: "123" }] };
const run = { id: "123", path: ".github/workflows/deploy-azure-app-service.yml", headBranch: "main", headSha: "a".repeat(40), status: "completed", conclusion: "success", event: "push", headRepositoryFullName: "owner/app" };
const manifest = (syntheticPersistence = true) => ({
  ".github/workflows/deploy-azure-app-service.yml": "jobs:\n  deploy:\n    steps:\n      - uses: actions/checkout@v4\n",
  "app-portal/deployment-manifest.json": JSON.stringify({ diagnostics: { database: { protocol: "v1", path: "/api/cu-launch/diagnostics/database", syntheticPersistence } } }) });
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
it.each([{ event: "pull_request" }, { event: "workflow_dispatch" }, { event: "schedule" }, { event: undefined }, { headRepositoryFullName: "fork/app" }, { headRepositoryFullName: undefined }])("refuses an uncorrelated automatic deployment %j", async change => {
  mocks.latest.mockResolvedValue({ ...run, id: "456", ...change });
  await expect(deployedDatabaseCapability(app as never)).rejects.toThrow();
  expect(mocks.files).not.toHaveBeenCalled();
});
it("preserves a portal-recorded manual dispatch whose checkout uses the run SHA", async () => {
  mocks.latest.mockResolvedValue({ ...run, event: "workflow_dispatch" });
  expect(await deployedDatabaseCapability(app as never)).toMatchObject({ deploymentIdentity: `github-run:123@${run.headSha}` });
});
it("refuses a recorded manual dispatch whose checkout may select another commit", async () => {
  mocks.latest.mockResolvedValue({ ...run, event: "workflow_dispatch" });
  mocks.files.mockResolvedValue({ ...manifest(), ".github/workflows/deploy-azure-app-service.yml": "jobs:\n  deploy:\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ref: ${{ inputs.cu_launch_commit_sha || github.sha }}\n" });
  await expect(deployedDatabaseCapability(app as never)).rejects.toThrow();
});
it.each(["ref: another-branch", "repository: foreign/app"])("refuses a push whose checkout overrides the selected source: %s", async override => {
  mocks.latest.mockResolvedValue({ ...run, id: "456" });
  mocks.files.mockResolvedValue({ ...manifest(), ".github/workflows/deploy-azure-app-service.yml": `jobs:\n  deploy:\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ${override}\n` });
  await expect(deployedDatabaseCapability(app as never)).rejects.toThrow();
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
  mocks.files.mockResolvedValue({ ...manifest(), "app-portal/deployment-manifest.json": "{}" });
  expect(await deployedDatabaseCapability(app as never)).toBeNull();
});
it("pins discovery to the verified run SHA", async () => {
  expect(await deployedDatabaseCapability(app as never)).toMatchObject({ deploymentIdentity: `github-run:123@${run.headSha}` });
  expect(mocks.files).toHaveBeenCalledWith(expect.objectContaining({ ref: run.headSha }));
});

it.each([
  { event: "workflow_dispatch", pin: "b".repeat(40), expected: "b".repeat(40) },
  { event: "workflow_dispatch", pin: "github.sha", expected: run.headSha },
  { event: "push", pin: "b".repeat(40), expected: run.headSha },
])("checks the imported app manifest at the actual checkout for $event with $pin", async ({ event, pin, expected }) => {
  const workflow = "on:\n  workflow_dispatch:\n    inputs:\n      cu_launch_commit_sha:\n        type: string\njobs:\n  deploy:\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ref: ${{ inputs.cu_launch_commit_sha || github.sha }}\n";
  mocks.latest.mockResolvedValue({ ...run, event });
  mocks.files.mockImplementation(async ({ ref }) => ({ ...manifest(ref === expected), [run.path]: workflow }));
  const imported = { ...app, publishAttempts: [{ githubWorkflowRunId: run.id, dispatchCheckoutRef: pin }] };
  expect(await deployedDatabaseCapability(imported as never)).toMatchObject({
    syntheticPersistence: true, deploymentIdentity: `github-run:123@${expected}`,
  });
});
