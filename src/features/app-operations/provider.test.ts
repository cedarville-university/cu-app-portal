// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { appOperationMetadata } from "./provider";
describe("saved operation target validation", () => {
  const app = { id: "app", azureResourceGroup: "rg", azureWebAppName: "app-one", azureDefaultHostName: "app-one.azurewebsites.net" };
  it("rejects a hostname belonging to a different Azure target", async () => {
    const arm = { getWebAppMetadata: vi.fn().mockResolvedValue({ exists: true, tags: { managedBy: "cu-app-portal", appRequestId: "app" }, defaultHostName: "another.azurewebsites.net" }) };
    await expect(appOperationMetadata(app, arm as never)).rejects.toMatchObject({ code: "ACTION_REQUIRED" });
  });
  it("requires ownership tags as well as matching hostname", async () => {
    const arm = { getWebAppMetadata: vi.fn().mockResolvedValue({ exists: true, tags: { appRequestId: "foreign" }, defaultHostName: app.azureDefaultHostName }) };
    await expect(appOperationMetadata(app, arm as never)).rejects.toMatchObject({ code: "ACTION_REQUIRED" });
  });
});
