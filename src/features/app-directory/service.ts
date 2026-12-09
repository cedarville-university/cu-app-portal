import { getTemplateBySlug } from "@/features/templates/catalog";
import { AccessUserLookupError, type createAccessUserLookup } from "@/features/directory/access-users";
import type { createEntraGroupClient } from "@/features/directory/groups";
import { directoryUuid, type AppDirectoryConfig } from "./config";
import { DirectoryLookupError, directoryInvalid, directoryUnavailable } from "./errors";
import { withDirectoryDeadline } from "./deadline";

export type DirectoryLookupKind = "user" | "group";
export type DirectoryLookupClaim = { appId: string; appReportedActorTenantId: string; appReportedActorObjectId: string; workloadObjectId: string; kind: DirectoryLookupKind };
export type DirectoryLookupCompletion = { outcome: string; resultCount: number };
export type DirectoryLedger = { claim(input: DirectoryLookupClaim): Promise<string>; finish(id: string, result: DirectoryLookupCompletion): Promise<void> };
export type DirectoryApp = { azureResourceGroup: string | null; azureWebAppName: string | null; lastPublishedAt: Date | null; publishStatus?: string; submittedConfig: unknown; template: { slug: string } };
export type RuntimeIdentity = { principalId?: string; type?: string; tenantId?: string } | null;
export type DirectoryServiceDependencies = {
  config: AppDirectoryConfig;
  authenticate(authorization: string | null): Promise<{ objectId: string; clientId: string }>;
  loadApp(id: string): Promise<DirectoryApp | null>;
  readRuntimeIdentity(target: { resourceGroup: string; name: string }, signal: AbortSignal): Promise<RuntimeIdentity>;
  directory: { findEligibleUserByEmail: ReturnType<typeof createAccessUserLookup>; searchGroups: ReturnType<typeof createEntraGroupClient>["searchGroups"] };
  ledger: DirectoryLedger;
};
export type DirectoryLookupResponse = { schemaVersion: 1; appId: string; tenantId: string; kind: DirectoryLookupKind; users: { objectId: string; name: string; email: string }[]; groups: { objectId: string; name: string }[]; hasMore: boolean };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const emailPattern = /^[^@\s\u0000-\u001f\u007f]+@cedarville\.edu$/i;
const control = /[\u0000-\u001f\u007f-\u009f]/;
function request(raw: unknown, tenantId: string): {kind:DirectoryLookupKind;query:string;actorTenantId:string;actorObjectId:string} {
  if (!object(raw) || Object.keys(raw).length !== 4 || !["kind", "query", "actorTenantId", "actorObjectId"].every(key => Object.hasOwn(raw,key)) ||
    (raw.kind !== "user" && raw.kind !== "group") || typeof raw.query !== "string" ||
    typeof raw.actorTenantId !== "string" || raw.actorTenantId.toLowerCase() !== tenantId ||
    typeof raw.actorObjectId !== "string" || !directoryUuid.test(raw.actorObjectId)) throw directoryInvalid();
  const query = raw.query.trim();
  if (control.test(raw.query) || (raw.kind === "user" && (query.length > 254 || !emailPattern.test(query))) ||
      (raw.kind === "group" && (query.length < 2 || query.length > 100))) throw directoryInvalid();
  return { kind: raw.kind, query: raw.kind === "user" ? query.toLowerCase() : query, actorTenantId: tenantId, actorObjectId: raw.actorObjectId.toLowerCase() };
}
function entraEnabled(app: DirectoryApp) {
  if (app.template.slug === "mcp-server") return false;
  const selected = object(app.submittedConfig) ? app.submittedConfig.entraLogin : undefined;
  if (typeof selected === "boolean") return selected;
  if (app.template.slug === "imported-web-app") return true;
  return getTemplateBySlug(app.template.slug)?.features.entraLogin.defaultEnabled ?? false;
}
function label(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || control.test(value)) throw directoryUnavailable();
  return value.trim();
}
function resultId(value: unknown): string {
  if (typeof value !== "string" || !directoryUuid.test(value)) throw directoryUnavailable();
  return value.toLowerCase();
}
function safeError(error: unknown) {
  if (error instanceof DirectoryLookupError) return error;
  if (error instanceof AccessUserLookupError) return new DirectoryLookupError(409, "DIRECTORY_CONFLICT", "Multiple accounts match this address. Ask IT to resolve the directory entries.");
  return directoryUnavailable();
}
export function createAppDirectoryService(deps: DirectoryServiceDependencies) {
  async function lookup(input: { appId: string; authorization: string | null; body: unknown }): Promise<DirectoryLookupResponse> {
    try {
      return await withDirectoryDeadline(async overallSignal => {
        const ensureActive=()=>{if(overallSignal.aborted)throw directoryUnavailable();};
        const workload = await withDirectoryDeadline(() => deps.authenticate(input.authorization), 6000);
        ensureActive();
        const parsed = request(input.body, deps.config.tenantId);
        if (!/^[a-zA-Z0-9_-]{1,128}$/.test(input.appId)) throw directoryInvalid();
        const app = await withDirectoryDeadline(() => deps.loadApp(input.appId), 3000);
        ensureActive();
        if (!app || !app.azureResourceGroup || !app.azureWebAppName || (!app.lastPublishedAt && app.publishStatus !== "SUCCEEDED") || app.publishStatus === "DELETED" || !entraEnabled(app))
          throw new DirectoryLookupError(404, "DIRECTORY_NOT_FOUND", "This app is unavailable for directory lookup.");
        // Persisted target only: naming fallbacks are inappropriate for authentication.
        const identity = await withDirectoryDeadline(signal => deps.readRuntimeIdentity({ resourceGroup: app.azureResourceGroup!, name: app.azureWebAppName! },AbortSignal.any([signal,overallSignal])), 6000);
        ensureActive();
        if (!identity || typeof identity.principalId !== "string" || identity.principalId.toLowerCase() !== workload.objectId ||
          !identity.type?.split(",").map(value=>value.trim()).includes("SystemAssigned") ||
          (identity.tenantId !== undefined && identity.tenantId.toLowerCase() !== deps.config.tenantId))
          throw new DirectoryLookupError(404, "DIRECTORY_NOT_FOUND", "This app is unavailable for directory lookup.");
        // Claim only after workload binding: foreign apps cannot exhaust another app's quota.
        const eventId = await withDirectoryDeadline(() => deps.ledger.claim({ appId: input.appId, appReportedActorTenantId: parsed.actorTenantId,
          appReportedActorObjectId: parsed.actorObjectId, workloadObjectId: workload.objectId, kind: parsed.kind }), 3000);
        const result: DirectoryLookupResponse = { schemaVersion: 1, appId: input.appId, tenantId: deps.config.tenantId, kind: parsed.kind, users: [], groups: [], hasMore: false };
        try {
          ensureActive();
          if (parsed.kind === "user") {
            const user = await withDirectoryDeadline(() => deps.directory.findEligibleUserByEmail(parsed.query), 10500);
            if (user) {
              if (typeof user.email !== "string" || user.email.length > 254 || user.email.toLowerCase() !== parsed.query || !emailPattern.test(user.email)) throw directoryUnavailable();
              result.users = [{ objectId: resultId(user.entraOid), name: label(user.displayName), email: user.email.toLowerCase() }];
            }
          } else {
            const groups = await withDirectoryDeadline(() => deps.directory.searchGroups(parsed.query), 10500);
            if (!Array.isArray(groups) || groups.length > 25) throw directoryUnavailable();
            result.groups = groups.map(group => ({ objectId: resultId(group?.id), name: label(group?.displayName) }));
            if (new Set(result.groups.map(group => group.objectId)).size !== result.groups.length) throw directoryUnavailable();
            result.hasMore = groups.length === 25;
          }
          ensureActive();
        } catch (error) {
          const safe = safeError(error);
          await withDirectoryDeadline(() => deps.ledger.finish(eventId, { outcome: safe.code, resultCount: 0 }), 3000);
          throw safe;
        }
        await withDirectoryDeadline(() => deps.ledger.finish(eventId, { outcome: "SUCCESS", resultCount: result.users.length + result.groups.length }), 3000);
        return result;
      }, 15000);
    } catch (error) { throw safeError(error); }
  }
  return { lookup };
}
