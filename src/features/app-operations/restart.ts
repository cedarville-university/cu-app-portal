import { authorizeOwnerApp, type OwnerApp } from "./authorization";
import { appOperationMetadata, appOperationsArmClient, requireAppOperationTarget } from "./provider";
import { claimAppMaintenance, assertMaintenanceClaim, markMaintenanceDispatch, finishAppMaintenance, maintenanceTargetFingerprint } from "./lease";
import { PortalApiError } from "@/features/portal-api/errors";
import { recordAuditEvent } from "@/lib/audit";
import { managedHealthUrl } from "@/features/publishing/app-health";
import { verifyPublishedUrl } from "@/features/publishing/azure/verify-deployment";
import { probeMcpDeployment } from "@/features/mcp-servers/deployment-probe";

async function restartHealth(app: OwnerApp) {
  const url = managedHealthUrl(app);
  for (let index = 0; index < 3; index++) {
    try {
      if (!url) throw new Error("No managed hostname.");
      if (app.template.slug === "mcp-server") {
        if (!app.mcpConfiguration || new URL(app.mcpConfiguration.endpointUrl).origin !== url) throw new Error("MCP target differs.");
        await probeMcpDeployment(app.mcpConfiguration, { maxAttempts: 1 });
        return { status: "HEALTHY", checkedAt: new Date().toISOString() };
      }
      const result = await verifyPublishedUrl(url, { timeoutMs: 5_000, strictHealth: true });
      return { status: result.warningSummary ? "WARNING" : "HEALTHY", checkedAt: result.verifiedAt.toISOString() };
    } catch { /* No raw provider payloads in results. */ }
    if (index < 2) await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return { status: "UNHEALTHY", checkedAt: new Date().toISOString() };
}

const defaults = { authorize: authorizeOwnerApp, metadata: appOperationMetadata, claim: claimAppMaintenance,
  assertClaim: assertMaintenanceClaim, markDispatch: markMaintenanceDispatch, finish: finishAppMaintenance,
  dispatch: (target: { resourceGroup: string; name: string }, authorizeMutation: () => Promise<void>) => appOperationsArmClient().restartWebApp({ ...target, authorizeMutation }),
  health: restartHealth, audit: recordAuditEvent };

export async function restartApp(actorUserId: string, appId: string, idempotencyKey: string, deps = defaults): Promise<Record<string, unknown> & { restartStatus: string }> {
  const app = await deps.authorize(actorUserId, appId);
  const target = requireAppOperationTarget(app);
  // Replays still require current authorization. Durable identity outlives the generic MCP cache.
  const claim = await deps.claim({ appId, actorUserId, ownerUserId: app.userId, kind: "RESTART", idempotencyKey,
    targetFingerprint: maintenanceTargetFingerprint(app) });
  if (claim.replayed) return { restartStatus: "UNKNOWN", operationId: claim.id, deploymentDispatched: false,
    ...(claim.record.safeResult as Record<string, unknown> ?? {}), replayed: true };
  let dispatched = false;
  try {
    const current = await deps.authorize(actorUserId, appId);
    await deps.assertClaim(claim, appId);
    const metadata = await deps.metadata(current);
    if (!metadata.exists) throw new PortalApiError("ACTION_REQUIRED", "The managed Web App is absent. Use publishing support.");
    await deps.audit("APP_RESTART_REQUESTED", { appRequestId: appId, actorUserId, operationId: claim.id });
    await deps.markDispatch(claim);
    dispatched = true; // A timeout from this point cannot justify an automatic second POST.
    await deps.dispatch(target, async () => { await deps.authorize(actorUserId, appId); await deps.assertClaim(claim, appId); });
    const health = await deps.health(current);
    const result = { operationId: claim.id, replayed: false,
      restartStatus: health.status === "HEALTHY" ? "RECOVERED" : health.status === "UNHEALTHY" ? "UNHEALTHY" : "ACCEPTED",
      observedAt: new Date().toISOString(), health, deploymentDispatched: false,
      explanation: "Restart accepted. Health is a bounded observation; application code and migrations were not repaired." };
    await deps.finish(claim, appId, result, false);
    await deps.audit("APP_RESTART_OBSERVED", { appRequestId: appId, actorUserId, operationId: claim.id, restartStatus: result.restartStatus });
    return result;
  } catch (error) {
    const result = { operationId: claim.id, replayed: false, restartStatus: "UNKNOWN", observedAt: new Date().toISOString(),
      health: { status: "UNKNOWN", checkedAt: null }, deploymentDispatched: false,
      explanation: dispatched ? "Restart dispatch or its response was uncertain. This operation will not restart again. Inspect diagnostics." : "Restart was not dispatched." };
    await deps.finish(claim, appId, result, dispatched);
    if (!dispatched) throw error;
    return result;
  }
}
