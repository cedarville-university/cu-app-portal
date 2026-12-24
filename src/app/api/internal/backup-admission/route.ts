import { checkPendingAdminBackup } from "@/features/database-backups/admin";
import { validateAppDirectoryToken } from "@/features/app-directory/auth";
import { loadAppDirectoryConfig } from "@/features/app-directory/config";
import { checkPortalAccess } from "@/features/portal-access/service";
import { prisma } from "@/lib/db";
import { z } from "zod/v3";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const input = z.object({ appId: id, actorId: id }).strict();
const status = (code: number) =>
  new Response(null, {
    status: code,
    headers: { "Cache-Control": "no-store" },
  });

// The directory audience is shared with managed apps. Accept only the two
// explicitly configured job identities, never an app or delegated token.
export async function POST(request: Request) {
  try {
    const config = loadAppDirectoryConfig();
    if (!config) return status(503);
    const identity = await validateAppDirectoryToken(
      request.headers.get("authorization"),
      config,
    );
    const expected = process.env.BACKUP_JOB_IDENTITIES?.split(",") ?? [];
    if (!expected.includes(identity.objectId + "/" + identity.clientId))
      return status(403);
  } catch {
    return status(403);
  }
  try {
    const { appId, actorId } = input.parse(await request.json());
    const app = await prisma.appRequest.findFirst({
      where: { id: appId, userId: actorId, publishStatus: { not: "DELETED" } },
      select: { user: { select: { email: true, entraOid: true } } },
    });
    if (!app) return status(404);
    const decision = await checkPortalAccess(app.user);
    // The authenticated worker checks admission before provisioning, export
    // and archive commit. A revoked requester must not disable the owner's schedule.
    if (decision.allowed) await checkPendingAdminBackup(prisma, appId, actorId);
    return status(
      decision.allowed ? 204 : decision.reason === "unavailable" ? 503 : 404,
    );
  } catch {
    return status(503);
  }
}
