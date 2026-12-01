import { prisma } from "@/lib/db";
import { PortalApiError } from "@/features/portal-api/errors";

// Shared across actors and processes; use a real user ID only for the event FK.
export async function claimAppStatusRefresh(actorUserId: string, appId: string, now = new Date()) {
  const action = `refresh_app_status:${appId}`;
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${action}, 0))`;
    await tx.portalApiRateLimitEvent.deleteMany({ where: { action, expiresAt: { lte: now } } });
    const recent = await tx.portalApiRateLimitEvent.findFirst({ where: { action, expiresAt: { gt: now } }, orderBy: { createdAt: "desc" } });
    if (recent) throw new PortalApiError("RATE_LIMITED", "This app was refreshed recently. Read get_app or wait before a new refresh.", Math.max(1, Math.ceil((recent.expiresAt.getTime() - now.getTime()) / 1000)));
    await tx.portalApiRateLimitEvent.create({ data: { actorUserId, action, createdAt: now, expiresAt: new Date(now.getTime() + 30_000) } });
  });
}
