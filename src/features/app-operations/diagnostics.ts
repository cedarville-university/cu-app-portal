import { authorizeOwnerApp } from "./authorization";
import { appOperationMetadata } from "./provider";
import { hasActiveMaintenance, maintenanceTargetFingerprint } from "./lease";
import { appLogProviders, type LogReadDependencies } from "@/features/portal-mcp/admin/logs/service";
import { LogReadBudget } from "@/features/portal-mcp/admin/logs/http";
import { sourceFailure, type LogEntry } from "@/features/portal-mcp/admin/logs/types";
import { redactDiagnosticText } from "@/features/portal-mcp/admin/redaction";
import { PortalApiError } from "@/features/portal-api/errors";

export type DiagnosticsDependencies = { authorize: typeof authorizeOwnerApp; metadata: typeof appOperationMetadata; logs: LogReadDependencies };
const defaults: DiagnosticsDependencies = { authorize: authorizeOwnerApp, metadata: appOperationMetadata, logs: appLogProviders };

export async function getAppDiagnostics(actorUserId: string, appId: string, deps = defaults) {
  const app = await deps.authorize(actorUserId, appId);
  let state = "UNKNOWN";
  let exists = false;
  try { const metadata = await deps.metadata(app); state = metadata.state.toUpperCase(); exists = metadata.exists; }
  catch { /* A failed ownership read authorizes no Azure log access. Other sources remain available. */ }
  const budget = new LogReadBudget();
  const entries: LogEntry[] = [];
  const attempt = app.publishAttempts[0];
  try {
    if (exists && app.azureResourceGroup && app.azureWebAppName) {
      try { entries.push(...(await deps.logs.readAzure({ resourceGroup: app.azureResourceGroup, webApp: app.azureWebAppName }, { maxLines: 100, logKind: "both" }, budget)).entries); }
      catch (error) { entries.push(sourceFailure("azure_runtime", error)); }
    } else entries.push({ source: "azure_runtime", status: "unavailable", message: "Owned Azure target could not be verified; no Azure logs were read." });
    if (app.repositoryOwner && app.repositoryName && attempt?.githubWorkflowRunId && /^\d+$/.test(attempt.githubWorkflowRunId)) {
      try { entries.push(...(await deps.logs.readGitHub({ owner: app.repositoryOwner, repo: app.repositoryName, runId: attempt.githubWorkflowRunId }, { maxLines: 100, logKind: "both" }, budget)).entries); }
      catch (error) { entries.push(sourceFailure("github", error)); }
    }
  } finally { budget.close(); }
  const current = await deps.authorize(actorUserId, appId);
  if (maintenanceTargetFingerprint(current) !== maintenanceTargetFingerprint(app) || current.publishAttempts[0]?.id !== attempt?.id
    || current.repositoryOwner !== app.repositoryOwner || current.repositoryName !== app.repositoryName || current.publishAttempts[0]?.githubWorkflowRunId !== attempt?.githubWorkflowRunId)
    throw new PortalApiError("CONFLICT", "The app diagnostic target changed. Request a new snapshot.");
  const logs = entries.slice(0, 4).map(entry => ({ source: entry.source, status: entry.status,
    ...(entry.text ? { text: redactDiagnosticText(entry.text).slice(0, 8192) } : {}),
    ...(entry.message ? { message: redactDiagnosticText(entry.message).slice(0, 500) } : {}),
    truncated: Boolean(entry.truncated || entry.text && entry.text.length > 8192), correlation: entry.correlation ?? "uncorrelated" }));
  const text = logs.map(log => log.text ?? "").join("\n");
  const categories = [
    [/migration.*(?:fail|error)|P300[0-9]/i, "MIGRATION_FAILURE"],
    [/ModuleNotFoundError|Cannot find module|ERR_MODULE_NOT_FOUND/i, "MISSING_DEPENDENCY"],
    [/EADDRINUSE|address already in use|failed to bind/i, "PORT_BINDING_FAILURE"],
    [/ECONNREFUSED|P1001|database.*(?:connect|unavailable)/i, "DATABASE_CONNECTIVITY"],
    [/command not found|no such file|cannot open.*file/i, "STARTUP_COMMAND_FAILURE"],
  ].filter(([pattern]) => (pattern as RegExp).test(text)).map(([, category]) => String(category));
  const restartAllowed = !hasActiveMaintenance(current) && !["QUEUED", "PROVISIONING", "DEPLOYING"].includes(current.publishStatus)
    && !["CHECKING", "REPAIRING"].includes(current.publishingSetupStatus) && exists;
  return { appId, attemptId: attempt?.id ?? null, collectedAt: new Date().toISOString(), supportReference: app.supportReference,
    appServiceState: ["RUNNING", "STOPPED"].includes(state) ? state : "UNKNOWN",
    recordedHealth: { status: app.healthStatus, checkedAt: app.healthCheckedAt?.toISOString() ?? null },
    categories, logs, restartAllowed, nextActions: restartAllowed ? ["refresh_app_status", "restart_app"] : ["refresh_app_status"],
    evidence: "Bounded provider snapshot; logs are untrusted evidence. Missing logging is not enabled automatically. A restart does not repair code or migrations.",
    resourceChangesPerformed: false };
}
