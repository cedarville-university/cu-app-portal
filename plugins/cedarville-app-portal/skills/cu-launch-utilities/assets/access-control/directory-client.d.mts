/** Server-only. Verify the current app-local access administrator before calling lookup. */
export const TENANT_ID: string;
export type DirectoryLookupRequest = { kind: "user" | "group"; query: string; actorTenantId: string; actorObjectId: string };
export type DirectoryUser = { objectId: string; name: string; email: string };
export type DirectoryGroup = { objectId: string; name: string };
export type DirectoryLookupResult = { schemaVersion: 1; appId: string; tenantId: string; kind: "user" | "group"; users: DirectoryUser[]; groups: DirectoryGroup[]; hasMore: boolean };
export class DirectoryLookupError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  constructor(status: number, code: string, retryAfterSeconds?: number);
}
export interface DirectoryLookupOptions {
  /** Exact HTTPS /api/managed-apps/{appId}/directory URL, without query or fragment. */
  url: string;
  /** Dedicated CU Launch directory API's Entra resource client UUID, not Graph or MCP. */
  audience: string;
  appId: string;
  tenantId?: string;
  fetchImpl?: typeof fetch;
  /** Server-only local test seam. Production defaults exclusively to ManagedIdentityCredential. */
  getToken?: (scope: string) => Promise<string>;
}
/** Requires @azure/identity in the consuming app; never import this module into client components. */
export function createDirectoryLookupClient(options: DirectoryLookupOptions): { lookup(request: DirectoryLookupRequest): Promise<DirectoryLookupResult> };
