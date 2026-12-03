import { prisma } from "@/lib/db";
import { PortalApiError } from "@/features/portal-api/errors";
export async function claimProbeProviderRead(actorUserId: string, appId: string) {
  const action = `verify_app_database_read:${appId}`;
  await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`probe-read-actor:${actorUserId}`}, 0))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${action}, 0))`;
    const now = new Date();
    const [actor, app] = await Promise.all([
      tx.portalApiRateLimitEvent.count({ where: { actorUserId, action: { startsWith: "verify_app_database_read:" }, createdAt: { gt: new Date(now.getTime() - 600_000) } } }),
      tx.portalApiRateLimitEvent.findFirst({ where: { action, createdAt: { gt: new Date(now.getTime() - 30_000) } }, orderBy: { createdAt: "desc" } }),
    ]);
    if (actor >= 20 || app) throw new PortalApiError("RATE_LIMITED", "Database verification provider-read budget is cooling down. No provider call was made.", app ? Math.max(1, Math.ceil((app.createdAt.getTime() + 30_000 - now.getTime()) / 1000)) : 600);
    await tx.portalApiRateLimitEvent.create({ data: { actorUserId, action, createdAt: now, expiresAt: new Date(now.getTime() + 600_000) } });
  });
}
