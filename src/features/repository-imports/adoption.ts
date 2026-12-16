import { createHash } from "node:crypto";
import { z } from "zod/v3";
import { prisma } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { createSupportReference } from "@/lib/support-reference";
import { PortalApiError } from "@/features/portal-api/errors";
import { sha256StableJson } from "@/features/portal-api/stable-json";
import { importChoicesSchema, repositoryUrlSchema } from "./import-input";
import { provisionLocalUpload } from "./local-upload";
import { upsertImportedTemplate } from "./template";
import { addExistingAppForActor, type ImportActor } from "./service";
import { createRepositoryImportQueue } from "./queue";
import { parseGitHubRepositoryUrl } from "./repo-url";

export const adoptionInputSchema = importChoicesSchema.extend({
  idempotencyKey: z.string().uuid(),
  repositoryUrl: repositoryUrlSchema.optional(),
}).strict();
export type AdoptionInput = z.infer<typeof adoptionInputSchema>;

// Creation keys are bound to durable app IDs, not an expiring response cache.
// A lost provider response can resume provisioning only that same marked repo.
export async function adoptExistingApp(actor: ImportActor, rawInput: AdoptionInput) {
  const parsed = adoptionInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new PortalApiError("INVALID_INPUT", "Check the import choices.");
  const input = parsed.data;
  if (!input.entraLogin && !input.publicAcknowledgement) {
    throw new PortalApiError("INVALID_INPUT", "Acknowledge that anyone with the address can use this public app.");
  }
  const source = input.repositoryUrl ? parseGitHubRepositoryUrl(input.repositoryUrl) : null;
  const normalized = {
    ...input,
    ...(source ? { repositoryUrl: source.normalizedUrl } : {}),
  };
  const digest = await sha256StableJson(normalized);
  const requestId = `adopt-${createHash("sha256").update(`${actor.userId}:${input.idempotencyKey}`).digest("hex").slice(0, 40)}`;
  const existing = await prisma.appRequest.findUnique({ where: { id: requestId }, include: { repositoryImport: true } });
  if (existing) {
    if (existing.userId !== actor.userId) throw new PortalApiError("NOT_FOUND", "App not found.");
    const config = existing.submittedConfig as Record<string, unknown>;
    if (config.adoptionDigest !== digest) throw new PortalApiError("CONFLICT", "This import key was used for different choices.");
    if (source) {
      // Resending the same attempt is safe: the durable runner claims it once.
      if (existing.repositoryImport?.activeAttemptId && existing.repositoryStatus === "PENDING") {
        await createRepositoryImportQueue().send({ attemptId: existing.repositoryImport.activeAttemptId });
      }
      return { requestId };
    }
    if (existing.repositoryStatus === "READY" && existing.repositoryImport) return { requestId };
  }

  if (source) {
    const form = new FormData();
    form.set("repositoryUrl", source.normalizedUrl);
    form.set("appName", input.appName); form.set("description", input.description);
    form.set("databaseProvider", input.databaseProvider); form.set("entraLogin", String(input.entraLogin));
    if (input.publicAcknowledgement) form.set("publicAcknowledgement", "true");
    try {
      return await addExistingAppForActor(actor, form, { requestIdentity: { requestId, digest } });
    } catch {
      // A queue/provider failure may have happened after the durable record was
      // created. Return that app, never suggest replacing it with another one.
      const recorded = await prisma.appRequest.findUnique({ where: { id: requestId } });
      if (recorded?.userId === actor.userId) {
        if ((recorded.submittedConfig as Record<string, unknown>).adoptionDigest !== digest) {
          throw new PortalApiError("CONFLICT", "This import key was used for different choices.");
        }
        return { requestId };
      }
      // Do not expose private lookup failures or provider payloads.
      throw new PortalApiError("ACTION_REQUIRED", "No app was created. Check the source URL and portal access, or approve the local upload route. Reuse this import key when checking an uncertain result.");
    }
  }

  if (!existing) {
    const template = await upsertImportedTemplate(prisma);
    try {
      await prisma.appRequest.create({ data: {
        id: requestId, userId: actor.userId, templateId: template.id, templateVersion: "1.0.0",
        appName: input.appName, supportReference: createSupportReference(),
        submittedConfig: {
          adoptionDigest: digest, description: input.description, templateSlug: "imported-web-app",
          hostingTarget: "Azure App Service", localOnlySource: true,
          databaseProvider: input.databaseProvider, entraLogin: input.entraLogin,
          importFeatures: { databaseProvider: input.databaseProvider, entraLogin: input.entraLogin },
        },
        generationStatus: "SUCCEEDED", sourceOfTruth: "IMPORTED_REPOSITORY", repositoryStatus: "PENDING", publishStatus: "NOT_STARTED", deploymentTarget: "Azure App Service",
      } });
    } catch (error) {
      if (isUniqueViolation(error)) throw new PortalApiError("CONFLICT", "This import is being created. Reuse the same import key to resume.");
      throw error;
    }
    await recordAuditEvent("EXISTING_APP_ADD_REQUESTED", { requestId, actorUserId: actor.userId, source: actor.source ?? "local-codex-app" });
  }
  return provisionLocalUpload(actor, requestId, actor.userId, { ...input, appName: existing?.infrastructureName ?? input.appName });
}

function isUniqueViolation(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}
