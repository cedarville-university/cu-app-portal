// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ run: vi.fn(), files: vi.fn() }));
vi.mock("@/features/repositories/config", () => ({ loadGitHubAppConfig: () => ({ allowedOrgs: ["owner"], installationIdsByOrg: { owner: "1" } }) }));
vi.mock("@/features/repositories/github-app", () => ({ createGitHubAppClient: () => ({ getWorkflowRun: mocks.run, readRepositoryTextFiles: mocks.files }) }));
import { deployedDatabaseCapability } from "./probe-capability";
const app = { publishStatus: "SUCCEEDED", repositoryOwner: "owner", repositoryName: "app", repositoryDefaultBranch: "main", publishAttempts: [{ githubWorkflowRunId: "123" }] };
const run = { id: "123", path: ".github/workflows/deploy-azure-app-service.yml", headBranch: "main", headSha: "a".repeat(40), status: "completed", conclusion: "success" };
beforeEach(() => { vi.clearAllMocks(); mocks.run.mockResolvedValue(run); mocks.files.mockResolvedValue({ "app-portal/deployment-manifest.json": JSON.stringify({ diagnostics: { database: { protocol: "v1", path: "/api/cu-launch/diagnostics/database", syntheticPersistence: true } } }) }); });
it.each([{ id: "456" }, { headBranch: "unreviewed" }, { path: ".github/workflows/unrelated.yml" }])("rejects mismatched recorded workflow identity %j", async change => {
  mocks.run.mockResolvedValue({ ...run, ...change }); expect(await deployedDatabaseCapability(app as never)).toBeNull(); expect(mocks.files).not.toHaveBeenCalled();
});
it("pins discovery to the verified run SHA", async () => {
  expect(await deployedDatabaseCapability(app as never)).toMatchObject({ deploymentIdentity: `github-run:123@${run.headSha}` });
  expect(mocks.files).toHaveBeenCalledWith(expect.objectContaining({ ref: run.headSha }));
});
