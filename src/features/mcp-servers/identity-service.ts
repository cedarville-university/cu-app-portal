import type { McpIdentityGraph, McpIdentityLease, McpIdentityRecord } from "./types";
import { McpGraphError } from "./graph-error";
import { waitForGraphReadback } from "./graph-readback";

export function requireManagedMcpEndpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.azurewebsites\.net$/.test(url.hostname) || url.username || url.password || url.port || url.search || url.hash || url.pathname !== "/api/mcp") throw new Error("MCP requires the canonical managed Azure endpoint.");
  return url.href;
}
export type McpIdentityDependencies = {
  enabled: boolean; tenantId: string; now(): Date;
  store: { claim(appId: string, endpointUrl: string, tenantId: string): Promise<McpIdentityLease> };
  graph: McpIdentityGraph;
  enrollOwner?: (lease:McpIdentityLease)=>Promise<void>;
};
async function ensurePrincipal(graph: McpIdentityGraph, lease: McpIdentityLease, clientId: string, created: boolean) {
  // A newly created registration's ownership may not yet be visible to Graph.
  // Stay on the creating identity and repeat the lookup and write fences each time.
  const delays = [3000, 10000, 20000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await graph.ensureServicePrincipal(clientId, () => lease.assertCurrent());
    } catch (error) {
      if (!created || attempt >= delays.length || !(error instanceof McpGraphError) ||
          error.operation !== "POST servicePrincipals" || error.status !== 403) throw error;
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
      await lease.assertCurrent();
    }
  }
}

export async function ensureMcpIdentity(input: { appId: string; endpointUrl: string }, deps: McpIdentityDependencies): Promise<McpIdentityRecord> {
  if (!deps.enabled) throw new Error("MCP identity automation requires the approved live pilot. Ask an operator to complete MCP setup.");
  const endpointUrl = requireManagedMcpEndpoint(input.endpointUrl);
  // Reserve the last minute of the two-minute lease for Graph latency and owner enrollment.
  const readinessDeadline = Date.now() + 60_000;
  const lease = await deps.store.claim(input.appId, endpointUrl, deps.tenantId);
  let record = lease.record;
  try {
    if (record.endpointUrl !== endpointUrl || record.tenantId !== deps.tenantId) throw new Error("MCP resource identity cannot change during repair.");
    if (record.setupStatus === "REMOVED") throw new Error("This MCP resource was deleted. Create a new server request instead of replacing its identity during repair.");
    let stage = "APPLICATION";
    try {
      const { created = false, ...application } = await deps.graph.ensureApplication({ ...input, endpointUrl, applicationObjectId: record.applicationObjectId, scopeId: record.scopeId, authorizeMutation: () => lease.assertCurrent() });
      if (record.applicationObjectId && (record.applicationObjectId !== application.applicationObjectId || record.applicationClientId !== application.applicationClientId || record.scopeId !== application.scopeId)) throw new Error("MCP identity changed.");
      record = await lease.save(application);
      stage = "SERVICE_PRINCIPAL";
      const servicePrincipalId = await ensurePrincipal(deps.graph, lease, application.applicationClientId, created);
      if (record.servicePrincipalId && record.servicePrincipalId !== servicePrincipalId) throw new Error("MCP identity changed.");
      record = await lease.save({ servicePrincipalId });
      stage = "READINESS";
      const checkReady = () => deps.graph.isReady(application.applicationObjectId, servicePrincipalId, application.scopeId);
      const ready = deps.enrollOwner
        ? await waitForGraphReadback(checkReady, () => lease.assertCurrent(), readinessDeadline)
        : await checkReady();
      if (ready && deps.enrollOwner) {
        stage = "OWNER_ENROLLMENT";
        await deps.enrollOwner(lease);
      }
      return await lease.save({ setupStatus: ready ? "READY" : "ACTION_REQUIRED", failureCode: ready ? null : "MCP_CLIENT_ENROLLMENT_REQUIRED", checkedAt: deps.now() });
    } catch (error) {
      const graph = error instanceof McpGraphError ? error : null;
      const failureCode = `MCP_${stage}_${graph ? "HTTP_" + graph.status : "ACTION_REQUIRED"}`;
      console.warn("MCP identity reconciliation failed", {
        appId: input.appId, failureCode, operation: graph?.operation, requestId: graph?.requestId,
      });
      return await lease.save({ setupStatus: "ACTION_REQUIRED", failureCode, checkedAt: deps.now() });
    }
  } finally { await lease.release(); }
}
export const MCP_SETTING_NAMES = ["MCP_RESOURCE_URL", "MCP_ENTRA_TENANT_ID", "MCP_ENTRA_ISSUER", "MCP_ENTRA_AUDIENCE", "MCP_ENTRA_SCOPE", "MCP_ALLOWED_ORIGINS"] as const;
export class McpSetupRequired extends Error {
  constructor(readonly failureCode: string | null = null) {
    super("MCP resource identity setup is required before publishing.");
  }
}
export function buildMcpRuntimeSettings(identity: McpIdentityRecord): Record<string, string> {
  if (identity.setupStatus !== "READY" || !identity.applicationClientId) throw new McpSetupRequired(identity.failureCode);
  return { MCP_RESOURCE_URL: identity.endpointUrl, MCP_ENTRA_TENANT_ID: identity.tenantId, MCP_ENTRA_ISSUER: `https://login.microsoftonline.com/${identity.tenantId}/v2.0`, MCP_ENTRA_AUDIENCE: identity.applicationClientId, MCP_ENTRA_SCOPE: "mcp.access", MCP_ALLOWED_ORIGINS: "" };
}
