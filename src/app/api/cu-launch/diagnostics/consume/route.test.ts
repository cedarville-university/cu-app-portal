// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/features/app-operations/probe-auth", () => ({ consumeDatabaseProbe: vi.fn() }));
import { consumeDatabaseProbe } from "@/features/app-operations/probe-auth";
import { POST } from "./route";
describe("capability consumption HTTP boundary", () => {
  beforeEach(() => vi.resetAllMocks());
  it("forwards only a bounded JSON body and header to capability authorization", async () => {
    vi.mocked(consumeDatabaseProbe).mockResolvedValue({ appId: "app" } as never);
    const result = await POST(new Request("https://launch.cedarville.edu/api/cu-launch/diagnostics/consume", { method: "POST", headers: { "Content-Type": "application/json", "x-cu-launch-capability": "private" }, body: '{"appId":"app"}' }));
    expect(result.status).toBe(200); expect(result.headers.get("cache-control")).toBe("no-store");
    expect(consumeDatabaseProbe).toHaveBeenCalledWith({ appId: "app" }, "private");
  });
  it("rejects oversized input before any capability lookup", async () => {
    const response = await POST(new Request("https://launch.cedarville.edu/api/cu-launch/diagnostics/consume", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: "x".repeat(3000) }) }));
    expect(response.status).toBe(403); expect(consumeDatabaseProbe).not.toHaveBeenCalled();
  });
  it("never echoes auth/provider failures", async () => {
    vi.mocked(consumeDatabaseProbe).mockRejectedValue(new Error("secret raw database error"));
    const response = await POST(new Request("https://launch.cedarville.edu/api/cu-launch/diagnostics/consume", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
    expect(response.status).toBe(403); expect(await response.text()).toBe('{"error":"Denied"}');
  });
});
