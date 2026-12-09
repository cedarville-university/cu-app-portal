export type Principal = { tenantId: string; objectId: string };
export type AccessPolicy = { schemaVersion: 1; tenantId: string; allowedUsers: string[]; allowedGroups: string[]; administrators: string[] };
export type PolicySnapshot = { revision: number; policy: AccessPolicy };
export type AuditEvent = { event: "access-policy.updated"; actor: Principal; revision: number; before: AccessPolicy; after: AccessPolicy; occurredAt: string };
export interface AccessTransaction {
  readForUpdate(): Promise<unknown>;
  write(next: PolicySnapshot, expectedRevision: number): Promise<boolean>;
  audit(event: AuditEvent): Promise<void>;
}
export interface AccessStore {
  read(): Promise<unknown>;
  transaction<T>(work: (tx: AccessTransaction) => Promise<T>): Promise<T>;
}
export const TENANT_ID: string;
export const AUDIENCES: ReadonlyArray<Readonly<{ alias: string; name: string; description: string; id: string }>>;
export class AccessError extends Error { status: number; code: string; constructor(status: number, code: string, message: string); }
export function validatePolicy(raw: unknown): AccessPolicy;
export function requireAccess(store: AccessStore, identity: unknown, loadGroupIds: () => Promise<string[]>): Promise<{ reason: "administrator" | "user" | "group" }>;
export function readAccessPolicy(store: AccessStore, identity: unknown): Promise<PolicySnapshot>;
export function updateAccessPolicy(store: AccessStore, identity: unknown, expectedRevision: number, candidate: unknown): Promise<PolicySnapshot>;
