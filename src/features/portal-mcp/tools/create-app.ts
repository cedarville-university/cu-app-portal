import { prisma } from "@/lib/db";
import { z } from "zod/v3";
import { createAppSchema } from "@/features/create-app/validation";
import { getTemplatePolicy } from "@/features/templates/policy";
import { PortalApiError } from "@/features/portal-api/errors";
import {
  portalMcpInputSchema,
  portalToolFailure,
  portalToolSuccess,
} from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

const IDEMPOTENCY_TTL_SECONDS = 604800;

export const createAppToolInputSchema = z
  .object({
    idempotencyKey: z.string().uuid(),
    templateSlug: z.string().min(1).max(100),
    appName: z.string().max(100),
    description: z.string().max(2000),
    databaseProvider: z.enum(["none", "postgresql"]),
    entraLogin: z.boolean(),
    publicAcknowledgement: z.literal(true).optional(),
  })
  .strict();

const createAppMcpInputSchema = portalMcpInputSchema(
  createAppToolInputSchema,
);

type CreateAppToolInput = z.infer<typeof createAppToolInputSchema>;

export function registerCreateAppTool(
  server: PortalMcpServer,
  context: PortalMcpToolContext,
) {
  server.registerTool(
    "create_app",
    {
      title: "Launch App",
      description:
        "Launch a template-backed app and private managed repository. This never publishes to Azure.",
      inputSchema: createAppMcpInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async (input: CreateAppToolInput) => {
      try {
        const template = context.getActiveTemplateBySlug(input.templateSlug);
        if (!template) {
          throw new PortalApiError(
            "INVALID_INPUT",
            "Choose an active Cedarville app template.",
          );
        }

        const candidate = {
          appName: input.appName,
          description: input.description,
          hostingTarget: template.hostingTarget,
          databaseProvider: input.databaseProvider,
          entraLogin: input.entraLogin,
          ...(input.publicAcknowledgement === true
            ? { publicAcknowledgement: true as const }
            : {}),
        };
        const validated = createAppSchema({
          hostingTarget: template.hostingTarget,
          features: template.features,
          audience: getTemplatePolicy(template).audience,
          requirePublicAcknowledgement: true,
        }).safeParse(candidate);
        if (!validated.success) {
          throw new PortalApiError(
            "INVALID_INPUT",
            validated.error.issues[0]?.message ?? "Check the app creation choices.",
          );
        }

        const mutationInput = {
          templateSlug: input.templateSlug,
          appName: validated.data.appName,
          description: validated.data.description,
          databaseProvider: validated.data.databaseProvider,
          entraLogin: validated.data.entraLogin,
          ...(validated.data.publicAcknowledgement
            ? { publicAcknowledgement: true as const }
            : {}),
        };
        const result = await context.executeIdempotentMutationWithMetadata({
          actorUserId: context.actor.userId,
          operation: "create_app",
          idempotencyKey: input.idempotencyKey,
          input: mutationInput,
          expiresInSeconds: IDEMPOTENCY_TTL_SECONDS,
          claimRateLimit: () =>
            context.claimPortalRateLimit(context.actor.userId, "create_app"),
          reconcile: async portalCreationOperationId => {
            const app = await prisma.appRequest.findUnique({ where: { portalCreationOperationId }, select: { id: true } });
            return app ? { requestId: app.id } : null;
          },
          execute: async portalOperationId => {
            const creation = await context.createGeneratedApp({
              actorUserId: context.actor.userId,
              source: "codex-mcp",
              portalOperation: "create_app",
              portalOperationId,
              idempotencyKey: input.idempotencyKey,
              input: {
                ...mutationInput,
                hostingTarget: template.hostingTarget,
              },
            });
            return { requestId: creation.requestId };
          },
          resultReferences: (creation) => ({
            appRequestId: creation.requestId,
          }),
        });

        // Every response, including an older cached receipt, requires current access.
        const app = await context.getAccessibleAppSummary(context.actor, result.value.requestId);
        return portalToolSuccess({
          requestId: app.id, supportReference: app.supportReference,
          generationStatus: app.generationStatus, repositoryStatus: app.repositoryStatus,
          repositoryUrl: app.repository.url, allowedNextActions: app.allowedNextActions,
          publishStatus: app.publishStatus, operation: result.operation,
        }, `${result.operation.execution === "REPLAYED" ? "Existing app found. " : "App recorded. "}Current repository status is ${app.repositoryStatus}. Current publishing status is ${app.publishStatus}.`);
      } catch (error) {
        return portalToolFailure(error);
      }
    },
  );
}
