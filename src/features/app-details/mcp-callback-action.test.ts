import { beforeEach, expect, it, vi } from "vitest";
import { registerMcpCallbackAction } from "./mcp-callback-action";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  load: vi.fn(),
  register: vi.fn(),
  limit: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/features/app-requests/current-user", () => ({ getCurrentUserIdOrNull: mocks.user }));
vi.mock("@/features/mcp-servers/enrollment", () => ({
  ownedMcpServer: mocks.load, registerCallback: mocks.register,
}));
vi.mock("@/features/portal-api/rate-limit", () => ({ claimPortalRateLimit: mocks.limit }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.refresh }));

const saved = "https://chatgpt.com/connector/oauth/existing_conn";
const form = new FormData();
form.set("intent", "repair");
form.set("callbackUrl", "https://chatgpt.com/connector/oauth/other_conn");
beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue("owner");
});
it("repairs only the owner's saved callback even if another URL is submitted", async () => {
  mocks.load.mockResolvedValue({ callbackManaged: true, callbackRegisteredAt: new Date(), chatGptCallback: saved });
  expect(await registerMcpCallbackAction("app", "", form)).toMatch(/Entra access verified/);
  expect(mocks.limit).toHaveBeenCalledWith("owner", "register_mcp_callback");
  expect(mocks.load).toHaveBeenCalledWith("app", "owner");
  expect(mocks.register).toHaveBeenCalledWith("app", "owner", saved);
  expect(mocks.refresh).toHaveBeenCalledWith("/download/app");
});
it("denies unsigned repairs and skips unmanaged callbacks", async () => {
  mocks.user.mockResolvedValueOnce(null);
  await registerMcpCallbackAction("app", "", form);
  expect(mocks.load).not.toHaveBeenCalled();
  mocks.load.mockResolvedValue({ callbackManaged: false, callbackRegisteredAt: new Date(), chatGptCallback: saved });
  await registerMcpCallbackAction("app", "", form);
  expect(mocks.register).not.toHaveBeenCalled();
});
