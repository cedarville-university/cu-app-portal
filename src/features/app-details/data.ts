import type { Prisma } from "@prisma/client";
import { notFound } from "next/navigation";
import { cache } from "react";
import { appAccessWhere } from "@/features/app-requests/access";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { getRenderAdminRole } from "@/features/app-requests/render-access";
import { prisma } from "@/lib/db";

export const getAppDetailsHeader = cache(async (requestId: string) => {
  const userId = await getCurrentUserIdOrNull();
  if (!userId) return null;
  const isAdmin = await getRenderAdminRole(userId);
  const where = appAccessWhere(requestId, userId, isAdmin);
  const app = await prisma.appRequest.findFirst({
    where,
    select: { id: true, userId: true, appName: true, publishStatus: true, azureDatabaseName: true, azurePostgresServer: true, azureResourceGroup: true, primaryPublishUrl: true, publishUrl: true },
  });
  return app ? { app, where, userId, isAdmin } : null;
});

export async function getAppDetailsFields<T extends Prisma.AppRequestSelect>(where: Prisma.AppRequestWhereInput, select: T) {
  const fields = await prisma.appRequest.findFirst({ where, select });
  if (!fields) notFound();
  return fields;
}
