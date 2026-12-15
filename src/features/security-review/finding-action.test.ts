import { beforeEach, expect, it, vi } from "vitest";
import { setFindingReviewed } from "./finding-action";
import { sourceKey } from "./finding-keys";

const mock = vi.hoisted(() => ({
  user: vi.fn(), admin: vi.fn(), find: vi.fn(), upsert: vi.fn(), remove: vi.fn(), read: vi.fn(), audit: vi.fn(), refresh: vi.fn(),
}));
vi.mock("../app-requests/access", () => ({ userHasAdminRole: mock.admin }));
vi.mock("../app-requests/current-user", () => ({ getCurrentUserIdOrNull: mock.user }));
vi.mock("@/lib/db", () => ({ prisma: { appRequest: { findFirst: mock.find },
  reviewedFinding: { upsert: mock.upsert, deleteMany: mock.remove } } }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: mock.audit }));
vi.mock("./saved-data", () => ({ getAppSecurityData: mock.read, securityReviewFields: {} }));
vi.mock("next/cache", () => ({ revalidatePath: mock.refresh }));

const warning = { file: "demo.ts", line: 2, rule: "example", severity: "warning" };
const key = sourceKey(warning, false);
const change = (finding = key, reviewed = true) => setFindingReviewed("app", "owner", "Repo", finding, reviewed);
beforeEach(() => {
  vi.resetAllMocks();
  mock.user.mockResolvedValue("owner");
  mock.find.mockResolvedValue({ id: "app" });
  mock.read.mockResolvedValue({ savedReview: { results: { checks: [], dependency: null,
    source: { findings: [warning], mainRevision: "a".repeat(40) } } } });
});

it("binds review and restore to the current owner, repository and app", async () => {
  expect(await change()).toBe(true);
  expect(mock.find.mock.calls[0][0].where).toEqual({ id: "app", userId: "owner", repositoryUrl: "Repo" });
  const { create } = mock.upsert.mock.calls[0][0];
  expect(create).toMatchObject({ reviewedBy: "owner", repository: "repo", ownerId: "owner", findingKey: key });
  mock.user.mockResolvedValue("admin");
  mock.admin.mockResolvedValue(true);
  expect(await change(key, false)).toBe(true);
  expect(mock.remove).toHaveBeenCalledWith({ where: { appRequestId: "app", fingerprint: create.fingerprint } });
  expect(mock.audit).toHaveBeenCalledTimes(2);
  expect(mock.refresh).toHaveBeenCalledWith("/download/app");
});

it("rejects unauthorized, stale and mismatched findings", async () => {
  mock.user.mockResolvedValueOnce(null).mockResolvedValueOnce("collaborator");
  expect(await change()).toBe(false);
  expect(await change()).toBe(false);
  expect(mock.find).not.toHaveBeenCalled();
  mock.find.mockResolvedValueOnce(null);
  expect(await change()).toBe(false);
  expect(await change(sourceKey(warning, true))).toBe(false);
  expect(await change(sourceKey({ ...warning, line: 3 }, false))).toBe(false);
  expect(await change(sourceKey({ ...warning, severity: "critical" }, false))).toBe(false);
  expect(mock.upsert).not.toHaveBeenCalled();
});
