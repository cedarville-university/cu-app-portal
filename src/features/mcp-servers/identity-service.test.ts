// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { ensureMcpIdentity, buildMcpRuntimeSettings } from "./identity-service";
import { McpGraphError } from "./graph-error";

const endpointUrl = "https://tools.azurewebsites.net/api/mcp";
function fixture(created = false) {
  const record: Record<string, unknown> = { appRequestId: "request-a", endpointUrl, tenantId: "tenant", applicationObjectId: null, applicationClientId: null, servicePrincipalId: null, scopeId: null, setupStatus: "NOT_STARTED", checkedAt: null };
  const save = vi.fn(async (patch) => Object.assign(record, patch));
  const release = vi.fn();
  const assertCurrent = vi.fn();
  const deps = {
    tenantId: "tenant", enabled: true, now: () => new Date("2026-11-16T12:00:00Z"),
    store: { claim: vi.fn(async () => ({ record, save, release, assertCurrent })) },
    graph: {
      ensureApplication: vi.fn(async () => ({ applicationObjectId: "owned-app", applicationClientId: "resource-client", scopeId: "scope-a", created })),
      ensureServicePrincipal: vi.fn(async () => "principal-a"),
      isReady: vi.fn(async () => false),
    },
  };
  return { deps, record, save, release, assertCurrent };
}
describe("MCP resource reconciliation", () => {
  it.each(["visible", "timeout", "expired"])("rechecks self-service readiness without replaying writes: %s", async outcome => {
    vi.useFakeTimers();
    try {
      const f = fixture(true);
      const enrollOwner = vi.fn();
      const start = Date.now();
      f.deps.graph.isReady.mockImplementation(async () => outcome === "visible" && Date.now() - start >= 20_000);
      if (outcome === "expired") f.assertCurrent.mockRejectedValueOnce(Error("lost lease"));
      const pending = ensureMcpIdentity({ appId: "request-a", endpointUrl }, { ...f.deps, enrollOwner } as never);
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(result.setupStatus).toBe(outcome === "visible" ? "READY" : "ACTION_REQUIRED");
      expect(f.deps.graph.ensureApplication).toHaveBeenCalledOnce();
      expect(f.deps.graph.ensureServicePrincipal).toHaveBeenCalledOnce();
      expect(f.deps.graph.isReady).toHaveBeenCalledTimes(outcome === "expired" ? 1 : outcome === "visible" ? 7 : 9);
      expect(enrollOwner).toHaveBeenCalledTimes(outcome === "visible" ? 1 : 0);
      expect(f.release).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it.each(["recovered", "denied", "expired"])("bounds retries after new registration, outcome %s", async outcome => {
    vi.useFakeTimers();
    try {
      const f = fixture(true);
      const denied = new McpGraphError("POST servicePrincipals", 403, null);
      const create = f.deps.graph.ensureServicePrincipal;
      if (outcome === "denied") create.mockRejectedValue(denied);
      else create.mockRejectedValueOnce(denied);
      if (outcome === "expired") f.assertCurrent.mockRejectedValueOnce(new Error("lost lease"));
      const pending = ensureMcpIdentity({ appId: "request-a", endpointUrl }, f.deps as never);
      await vi.runAllTimersAsync();
      const result = await pending;
      expect(f.deps.graph.ensureApplication).toHaveBeenCalledOnce();
      expect(create).toHaveBeenCalledTimes(outcome === "expired" ? 1 : outcome === "denied" ? 4 : 2);
      expect(result.servicePrincipalId).toBe(outcome === "recovered" ? "principal-a" : null);
      expect(result.failureCode).toBe({
        recovered: "MCP_CLIENT_ENROLLMENT_REQUIRED",
        denied: "MCP_SERVICE_PRINCIPAL_HTTP_403",
        expired: "MCP_SERVICE_PRINCIPAL_ACTION_REQUIRED",
      }[outcome]);
      expect(f.release).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });
  it("persists resource identifiers before dependent steps and blocks missing consent", async () => {
    const f = fixture();
    const result = await ensureMcpIdentity({ appId: "request-a", endpointUrl }, f.deps as never);
    expect(result.setupStatus).toBe("ACTION_REQUIRED");
    expect(f.save.mock.calls[0][0]).toMatchObject({ applicationObjectId: "owned-app", scopeId: "scope-a" });
    expect(f.release).toHaveBeenCalledOnce();
    expect(() => buildMcpRuntimeSettings(result)).toThrow();
  });
  it("makes no provider writes when automation is disabled", async () => {
    const f=fixture(); f.deps.enabled = false;
    await expect(ensureMcpIdentity({ appId: "request-a", endpointUrl }, f.deps as never)).rejects.toThrow(/pilot/i);
    expect(f.deps.graph.ensureApplication).not.toHaveBeenCalled();
  });
  it("retains the owned IDs on interruption and releases the lease", async () => {
    const f=fixture(); f.deps.graph.ensureServicePrincipal.mockRejectedValueOnce(new Error("secret provider text"));
    const result=await ensureMcpIdentity({ appId: "request-a", endpointUrl }, f.deps as never);
    expect(result).toMatchObject({ applicationObjectId: "owned-app", setupStatus: "ACTION_REQUIRED", failureCode: "MCP_SERVICE_PRINCIPAL_ACTION_REQUIRED" });
    expect(JSON.stringify(result)).not.toContain("secret provider text");
    expect(f.release).toHaveBeenCalledOnce();
  });
  it("records the failing Graph step with a safe correlation ID", async () => {
    const f = fixture();
    const requestId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      f.deps.graph.ensureServicePrincipal.mockRejectedValueOnce(new McpGraphError("POST servicePrincipals", 403, requestId));
      const result = await ensureMcpIdentity({ appId: "request-a", endpointUrl }, f.deps as never);
      expect(result.failureCode).toBe("MCP_SERVICE_PRINCIPAL_HTTP_403");
      expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ requestId, operation: "POST servicePrincipals" }));
      expect(new McpGraphError("GET applications", 403, "sensitive text").requestId).toBeNull();
    } finally { warn.mockRestore(); }
  });
  it("does not change the canonical identity on repair", async () => {
    const f=fixture(); f.record.endpointUrl = "https://other.azurewebsites.net/api/mcp";
    await expect(ensureMcpIdentity({ appId: "request-a", endpointUrl }, f.deps as never)).rejects.toThrow(/identity/i);
    expect(f.deps.graph.ensureApplication).not.toHaveBeenCalled();
  });
});

it("does not report READY when the owner assignment cannot be verified",async()=>{
 const f=fixture();
 f.deps.graph.isReady.mockResolvedValue(true);
 const enrollOwner=vi.fn().mockRejectedValue(new Error("raw provider data"));
 const result=await ensureMcpIdentity({appId:"request-a",endpointUrl},{...f.deps,enrollOwner} as never);
 expect(result).toMatchObject({setupStatus:"ACTION_REQUIRED",failureCode:"MCP_OWNER_ENROLLMENT_ACTION_REQUIRED"});
 expect(f.release).toHaveBeenCalledOnce();
 expect(JSON.stringify(result)).not.toContain("raw provider data");
});
