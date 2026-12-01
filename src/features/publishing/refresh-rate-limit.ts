import { prisma } from "@/lib/db";
import { PortalApiError } from "@/features/portal-api/errors";

// Shared across actors and processes; use a real user ID only for the event FK.
export async function claimAppStatusRefresh(actorUserId: string, appId: string, now = new Date()) {
  const action = `refresh_app_status:${appId}`;
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${action}, 0))`;
    await tx.portalApiRateLimitEvent.deleteMany({ where: { action, expiresAt: { lte: now } } });
    const recent = await tx.portalApiRateLimitEvent.findFirst({ where: { action, expiresAt: { gt: now } }, orderBy: { createdAt: "desc" } });
    if (recent) throw new PortalApiError("RATE_LIMITED", `A refresh was claimed at ${recent.createdAt.toISOString()}. Another fresh observation is available at ${recent.expiresAt.toISOString()}. This denial was not cached; retry the same operation after that time.`, Math.max(1, Math.ceil((recent.expiresAt.getTime() - now.getTime()) / 1000)));
    await tx.portalApiRateLimitEvent.create({ data: { actorUserId, action, createdAt: now, expiresAt: new Date(now.getTime() + 30_000) } });
  });
}
