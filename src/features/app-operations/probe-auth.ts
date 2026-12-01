import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { authorizeOwnerApp, type OwnerApp } from "./authorization";
import { maintenanceTargetFingerprint } from "./lease";
import { hasActiveMaintenance } from "./state";
import { PortalApiError } from "@/features/portal-api/errors";

export const DATABASE_PROBE_PATH = "/api/cu-launch/diagnostics/database";
export const DATABASE_PROBE_CONSUME_URL = "https://launch.cedarville.edu/api/cu-launch/diagnostics/consume";
export const probeRequestSchema = z.object({ protocol: z.literal("v1"), appId: z.string().min(1).max(128),
  operationId: z.string().uuid(), mode: z.enum(["CONNECTIVITY", "SYNTHETIC_PERSISTENCE"]), nonce: z.string().regex(/^[a-f0-9]{64}$/), issuedAt: z.number().int().positive() }).strict();
export type ProbeRequest = z.infer<typeof probeRequestSchema>;
export type ProbeMode = ProbeRequest["mode"];
export function canonicalProbe(body: ProbeRequest) {
  return JSON.stringify({ protocol: body.protocol, appId: body.appId, operationId: body.operationId, mode: body.mode, nonce: body.nonce, issuedAt: body.issuedAt });
}
function digest(body: ProbeRequest, capability: string) {
  return createHash("sha256").update(`POST\n${DATABASE_PROBE_PATH}\n${canonicalProbe(body)}\n${capability}`).digest("hex");
}
export function mintDatabaseProbe(appId: string, mode: ProbeMode) {
  const body: ProbeRequest = { protocol: "v1", appId, operationId: randomUUID(), mode, nonce: randomBytes(32).toString("hex"), issuedAt: Date.now() };
  const capability = randomBytes(32).toString("base64url");
  return { body, capability, digest: digest(body, capability), expiresAt: new Date(body.issuedAt + 60_000) };
}
export function probeDeploymentIdentity(app: OwnerApp) {
  return JSON.stringify([app.publishAttempts[0]?.id ?? null, app.publishAttempts[0]?.githubWorkflowRunId ?? null, app.lastPublishedAt?.toISOString() ?? null]);
}
export function probeTargetFingerprint(app: OwnerApp) {
  return createHash("sha256").update(`${maintenanceTargetFingerprint(app)}\n${probeDeploymentIdentity(app)}`).digest("hex");
}
const defaults = { db: prisma, authorize: authorizeOwnerApp };
export async function consumeDatabaseProbe(raw: unknown, capability: string | null, deps = defaults) {
  const deny = () => new PortalApiError("FORBIDDEN", "Diagnostic capability is invalid or no longer current.");
  const parsed = probeRequestSchema.safeParse(raw);
  if (!parsed.success || !capability || !/^[A-Za-z0-9_-]{43}$/.test(capability)) throw deny();
  const body = parsed.data, now = new Date();
  if (body.issuedAt > now.getTime() + 5_000 || now.getTime() - body.issuedAt > 60_000) throw deny();
  const operation = await deps.db.appDatabaseVerification.findUnique({ where: { id: body.operationId } });
  const expected = digest(body, capability);
  if (!operation || operation.appRequestId !== body.appId || operation.expiresAt <= now || operation.phase !== "STARTED"
    || operation.consumedAt || operation.capabilityDigest.length !== expected.length
    || !timingSafeEqual(Buffer.from(operation.capabilityDigest), Buffer.from(expected))) throw deny();
  let app: OwnerApp;
  try { app = await deps.authorize(operation.actorUserId, body.appId); } catch { throw deny(); }
  if (probeTargetFingerprint(app) !== operation.targetFingerprint || hasActiveMaintenance(app)
    || ["QUEUED", "PROVISIONING", "DEPLOYING"].includes(app.publishStatus) || ["CHECKING", "REPAIRING"].includes(app.publishingSetupStatus)) throw deny();
  const consumed = await deps.db.appDatabaseVerification.updateMany({ where: { id: operation.id, capabilityDigest: expected, phase: "STARTED", consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
  if (consumed.count !== 1) throw deny();
  return body;
}
