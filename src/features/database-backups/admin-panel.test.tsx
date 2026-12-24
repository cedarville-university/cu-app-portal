// @vitest-environment node
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AdminBackupPanel } from "./admin-panel";
import { listBackupReceipts } from "./service";

vi.mock("./service", () => ({
  listBackupReceipts: vi.fn(),
  requestDatabaseBackup: vi.fn(),
}));
vi.mock("@/features/admin/roles", () => ({ requireAdminUserId: vi.fn() }));

const props = { appId: "app", adminId: "admin", ownerId: "owner" };

it("shows administrators a confirmation and their own maintenance receipt without download controls", async () => {
  vi.mocked(listBackupReceipts).mockResolvedValueOnce({
    scope: "ADMIN_REQUESTS",
    nextCursor: null,
    backups: [
      {
        id: "receipt-id",
        status: "READY",
        trigger: "ADMIN",
        createdAt: new Date(),
        failure: null,
        archive: {
          snapshotAt: new Date(),
          expiresAt: new Date(),
          bytes: 123,
          digest: "digest-value",
        },
      },
    ],
  });
  const html = renderToStaticMarkup(await AdminBackupPanel(props));
  expect(listBackupReceipts).toHaveBeenCalledWith("admin", {
    appId: "app",
    cursor: undefined,
  });
  expect(html).toMatch(/type="checkbox"[^>]*required/);
  for (const text of [
    "Back up now",
    "receipt-id",
    "digest-value",
    "READY",
    "Refresh status",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("/download/");
});

it("hides the maintenance form when access fails and sends owners to their usual controls", async () => {
  vi.mocked(listBackupReceipts).mockRejectedValueOnce(
    new Error("private details"),
  );
  const html = renderToStaticMarkup(await AdminBackupPanel(props));
  expect(html).toContain("unavailable");
  expect(html).not.toMatch(/private details|<form/);
  const own = renderToStaticMarkup(
    await AdminBackupPanel({ ...props, ownerId: "admin" }),
  );
  expect(own).toContain("/download/app?section=backups");
  expect(own).not.toContain("<form");
});
