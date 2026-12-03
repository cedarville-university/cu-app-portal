import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db";
import { PortalApiError } from "@/features/portal-api/errors";

type OwnerAppDb = Pick<PrismaClient, "appRequest" | "userRole">;

export async function authorizeOwnerApp(actorUserId: string, appId: string, db: OwnerAppDb = prisma) {
  const admin = await db.userRole.findFirst({ where: { userId: actorUserId, role: "ADMIN" }, select: { id: true } });
  const app = await db.appRequest.findFirst({ where: admin ? { id: appId } : { id: appId, userId: actorUserId },
    include: { template: true, mcpConfiguration: true,
      publishAttempts: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } } });
  if (!app) throw new PortalApiError("NOT_FOUND", "App not found.");
  return app;
}

export type OwnerApp = Awaited<ReturnType<typeof authorizeOwnerApp>>;
