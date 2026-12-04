import { z } from "zod/v3";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { authorizeOwnerApp } from "./authorization";
import { appOperationMetadata } from "./provider";
import { deployedDatabaseCapability } from "./probe-capability";
import { DATABASE_PROBE_PATH, mintDatabaseProbe, probeTargetFingerprint, type ProbeMode, probeRequestSchema } from "./probe-auth";
import { managedHealthUrl } from "@/features/publishing/app-health";
import { resolveSelectedDatabaseProvider } from "@/features/publishing/setup/database-state";
import { hasActiveMaintenance } from "./state";
import { PortalApiError } from "@/features/portal-api/errors";
import { claimProbeProviderRead } from "./probe-rate-limit";

const status = z.enum(["PASSED", "FAILED", "UNKNOWN", "NOT_REQUESTED", "MIGRATION_REQUIRED", "WRITE_DENIED", "NOT_CONFIGURED"]);
const responseSchema = probeRequestSchema.extend({ connectivity: status, write: status, independentRead: status, cleanup: status,
  applicationWorkflows: z.literal("UNVERIFIED"), runtimeDeploymentId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).nullable() }).strict();
const defaults = { db: prisma, budget: claimProbeProviderRead, authorize: authorizeOwnerApp, metadata: appOperationMetadata, capability: deployedDatabaseCapability, fetch };
type Result = Record<string, unknown> & { outcome: string; applicationWorkflows: "UNVERIFIED" };
export async function verifyAppDatabase(actorUserId: string, appId: string, mode: ProbeMode, idempotencyKey: string, deps = defaults): Promise<Result> {
  const app = await deps.authorize(actorUserId, appId);
  const fingerprint = probeTargetFingerprint(app);
  const replay = (old: { id: string; appRequestId: string; mode: string; safeResult: Prisma.JsonValue | null }) => {
    if (old.appRequestId !== appId || old.mode !== mode) throw new PortalApiError("CONFLICT", "This verification key belongs to different input.");
    return { outcome: "UNKNOWN", applicationWorkflows: "UNVERIFIED" as const, operationId: old.id,
      ...(old.safeResult as Record<string, unknown> ?? {}), replayed: true, evidence: "Historical operation result; no new runtime check was dispatched." };
  };
  const old = await deps.db.appDatabaseVerification.findUnique({ where: { actorUserId_idempotencyKey: { actorUserId, idempotencyKey } } });
  if (old) return replay(old);
  const base = { appId, mode, applicationWorkflows: "UNVERIFIED" as const, connectivity: "UNKNOWN", write: "NOT_REQUESTED", independentRead: "NOT_REQUESTED", cleanup: "NOT_REQUESTED" };
  if (hasActiveMaintenance(app) || ["QUEUED", "PROVISIONING", "DEPLOYING"].includes(app.publishStatus) || ["CHECKING", "REPAIRING"].includes(app.publishingSetupStatus))
    throw new PortalApiError("CONFLICT", "Wait for publishing, setup or maintenance before verifying the database.");
  if (resolveSelectedDatabaseProvider(app) !== "postgresql") return { ...base, outcome: "UNSUPPORTED", handoff: "Select PostgreSQL and integrate the application adapter before runtime verification." };
  await deps.budget(actorUserId, appId);
  let capability: Awaited<ReturnType<typeof deployedDatabaseCapability>>;
  try { capability = await deps.capability(app); } catch { return { ...base, outcome: "UNKNOWN", handoff: "The latest managed deployment or its checkout source could not be confirmed. Check its deployment status and source before retrying. No runtime probe was sent." }; }
  if (!capability || mode === "SYNTHETIC_PERSISTENCE" && !capability.syntheticPersistence)
    return { ...base, outcome: "UNSUPPORTED", handoff: "Deliberately upgrade and publish the versioned diagnostics adapter/manifest and optional diagnostics-table migration. See the PostgreSQL integration reference." };
  const url = managedHealthUrl(app);
  if (!url || !(await deps.metadata(app)).exists) throw new PortalApiError("ACTION_REQUIRED", "A verified managed app target is required.");
  const probe = mintDatabaseProbe(appId, mode);
  const claim = await deps.db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`database-verification-actor:${actorUserId}`}, 0))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`database-verification:${appId}`}, 0))`;
    const existing = await tx.appDatabaseVerification.findUnique({ where: { actorUserId_idempotencyKey: { actorUserId, idempotencyKey } } });
    if (existing) return { existing };
    if (await tx.appDatabaseVerification.count({ where: { actorUserId, createdAt: { gt: new Date(Date.now() - 600_000) } } }) >= 20)
      throw new PortalApiError("RATE_LIMITED", "Twenty database verifications per actor per ten minutes are allowed.", 600);
    if (await tx.appDatabaseVerification.count({ where: { appRequestId: appId, createdAt: { gt: new Date(Date.now() - 30_000) } } }))
      throw new PortalApiError("RATE_LIMITED", "Wait 30 seconds before a fresh database verification.", 30);
    await tx.appDatabaseVerification.create({ data: { id: probe.body.operationId, appRequestId: appId, actorUserId, idempotencyKey, mode,
      targetFingerprint: fingerprint, deploymentIdentity: capability.deploymentIdentity, capabilityDigest: probe.digest, expiresAt: probe.expiresAt } });
    return { existing: null };
  });
  if (claim.existing) return replay(claim.existing);
  let result: Result = { ...base, outcome: "UNKNOWN", operationId: probe.body.operationId, replayed: false, observedAt: new Date().toISOString(),
    ...(mode === "SYNTHETIC_PERSISTENCE" ? { write: "UNKNOWN", independentRead: "UNKNOWN", cleanup: "UNKNOWN" } : {}),
    recordedDeploymentIdentity: capability.deploymentIdentity, evidence: "Bounded runtime diagnostic; application workflows remain unverified." };
  try {
    const current = await deps.authorize(actorUserId, appId);
    if (probeTargetFingerprint(current) !== fingerprint || hasActiveMaintenance(current)) throw new Error("Changed target");
    if ((await deps.capability(current))?.deploymentIdentity !== capability.deploymentIdentity) throw new Error("Changed deployment");
    const response = await deps.fetch(`${url}${DATABASE_PROBE_PATH}`, { method: "POST", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json", "x-cu-launch-capability": probe.capability }, body: JSON.stringify(probe.body) });
    if (response.status === 409) { await response.body?.cancel(); result = { ...result, outcome: "UNSUPPORTED", write: "NOT_REQUESTED", independentRead: "NOT_REQUESTED", cleanup: "NOT_REQUESTED" }; throw new Error("Runtime opted out"); }
    if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== "application/json") { await response.body?.cancel(); throw new Error("Invalid response"); }
    const reader = response.body?.getReader(); if (!reader) throw new Error("No response");
    const chunks: Uint8Array[] = []; let length = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break; length += next.value.length; if (length > 4096) throw new Error("Oversize"); chunks.push(next.value); } }
    finally { await reader.cancel().catch(() => {}); }
    const safe = responseSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    for (const key of ["protocol", "appId", "operationId", "mode", "nonce", "issuedAt"] as const) if (safe[key] !== probe.body[key]) throw new Error("Wrong response binding");
    if (mode === "CONNECTIVITY" && [safe.write, safe.independentRead, safe.cleanup].some(value => value !== "NOT_REQUESTED")) throw new Error("Unexpected write evidence");
    if (safe.connectivity !== "PASSED" && [safe.write, safe.independentRead, safe.cleanup].some(value => value !== "NOT_REQUESTED")) throw new Error("Inconsistent connectivity evidence");
    if (mode === "SYNTHETIC_PERSISTENCE" && safe.connectivity === "PASSED" && (safe.write === "NOT_REQUESTED"
      || safe.write !== "PASSED" && safe.independentRead !== "NOT_REQUESTED"
      || safe.write === "PASSED" && [safe.independentRead, safe.cleanup].some(value => !["PASSED", "FAILED", "UNKNOWN"].includes(value)))) throw new Error("Inconsistent persistence evidence");
    const consumed = await deps.db.appDatabaseVerification.findFirst({ where: { id: probe.body.operationId, phase: "STARTED", consumedAt: { not: null } }, select: { id: true } });
    if (!consumed) throw new Error("Missing capability consumption");
    const latest = await deps.authorize(actorUserId, appId);
    if (probeTargetFingerprint(latest) !== fingerprint) throw new Error("Changed target");
    if ((await deps.capability(latest))?.deploymentIdentity !== capability.deploymentIdentity) throw new Error("Changed deployment");
    result = { ...result, outcome: "OBSERVED", observedAt: new Date().toISOString(), connectivity: safe.connectivity,
      write: safe.write, independentRead: safe.independentRead, cleanup: safe.cleanup, runtimeDeploymentId: safe.runtimeDeploymentId };
  } catch { /* Safe UNKNOWN only. Capabilities and raw provider errors never leave this service. */ }
  await deps.db.appDatabaseVerification.updateMany({ where: { id: probe.body.operationId, phase: "STARTED" }, data: { phase: "FINISHED", finishedAt: new Date(), safeResult: result as Prisma.InputJsonObject } });
  return result;
}
