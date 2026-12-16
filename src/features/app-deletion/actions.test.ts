// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { deleteAppFormAction } from "./actions";
import { deletionSnapshot } from "./targets";

const mocks = vi.hoisted(() => ({
  load: vi.fn(), update: vi.fn(), remove: vi.fn(), removeMcp: vi.fn(), claim: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { appRequest: { findFirst: mocks.load } } }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn() }));
vi.mock("@/features/app-requests/access", () => ({ canDeleteApp: async () => true, userHasAdminRole: async () => false }));
vi.mock("@/features/app-requests/current-user", () => ({ resolveCurrentUserId: async () => "owner" }));
vi.mock("@/features/notifications/safe-notify", () => ({ safeNotifyDeletedAppEvent: vi.fn() }));
vi.mock("@/features/mcp-servers/default-identity", () => ({ deleteDefaultMcpIdentity: mocks.removeMcp }));
vi.mock("@/features/app-operations/lease", () => ({
  claimAppMaintenance: mocks.claim, assertMaintenanceClaim: vi.fn(), markMaintenanceDispatch: vi.fn(),
  finishAppMaintenance: vi.fn(), maintenanceTargetFingerprint: vi.fn(),
}));
vi.mock("./fence", () => ({
  withDeletionFence: async (_claim: unknown, _app: string, _actor: string, run: Function) => run({ appRequest: { update: mocks.update } }),
}));
vi.mock("./external", () => ({ deleteAzureDeployment: mocks.remove, deleteManagedGitHubRepository: vi.fn() }));

const app = {
  id: "app", appName: "Example", userId: "owner", template: { slug: "web-app" }, repositoryName: null,
  repositoryOwner: null, azurePostgresServer: null, azureResourceGroup: "rg", azureKeyVaultName: "vault",
};
function submit(target: string, shown: Parameters<typeof deletionSnapshot>[0] = app) {
  const data = new FormData();
  data.set("deletionSnapshot", deletionSnapshot(shown));
  data.set("confirmDelete", "on");
  data.set(target, "on");
  return deleteAppFormAction(app.id, { error: null }, data);
}
beforeEach(() => { vi.clearAllMocks(); mocks.load.mockResolvedValue(app); });
it("does not discard the only remaining vault binding", async () => {
  expect((await submit("deletePortal")).error).toMatch(/tracked Azure/);
  expect(mocks.claim).not.toHaveBeenCalled();
});
it("requires reconfirmation if a database was added after the form opened", async () => {
  mocks.load.mockResolvedValue({ ...app, azureDatabaseName: "new_database" });
  expect((await submit("deleteAzure")).error).toMatch(/resources changed/);
  expect(mocks.remove).not.toHaveBeenCalled();
});
it.each([{ azureKeyVaultName: "vault" }, { azureManagedIdentityName: "identity" },
  { mcpConfiguration: { applicationObjectId: "object" } }])("removes an isolated resource and unlists without releasing the alias", async resource => {
  const partial = { ...app, azureKeyVaultName: null, ...resource };
  mocks.load.mockResolvedValue(partial);
  expect(await submit("deleteAzure", partial)).toEqual({ error: null });
  expect(mocks.remove).toHaveBeenCalledWith(expect.objectContaining({ appRequestId: app.id }));
  expect(mocks.removeMcp).toHaveBeenCalledTimes("mcpConfiguration" in resource ? 1 : 0);
  const { data } = mocks.update.mock.calls[0][0];
  expect(data).toMatchObject({ publishStatus: "DELETED", isPubliclyListed: false });
  expect(data).not.toHaveProperty("launchAlias");
});
