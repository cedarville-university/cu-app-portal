import type { NextRequest } from "next/server";
import { z } from "zod/v3";
import { getServerSession } from "@/auth/session";
import { getPortalApiOrigin } from "@/features/portal-api/config";
import { downloadInput } from "@/features/database-backups/service";
import {
  browserRelease,
  collectRelease,
  confirmRelease,
  releaseCookie,
} from "@/features/database-backups/key-release";
import { prisma } from "@/lib/db";

const input = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("confirm"),
      confirmed: z.literal(true),
      publicKey: z.string().max(600),
    })
    .strict(),
  z.object({ action: z.literal("collect") }).strict(),
]);
const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const deny = () => new Response(null, { status: 404, headers });
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ requestId: string; backupId: string }> },
) {
  const { requestId: appId, backupId } = await params;
  if (
    !process.env.BACKUP_KEY_JOB_IDENTITY ||
    request.headers.get("origin") !== getPortalApiOrigin() ||
    request.headers.get("content-type") !== "application/json" ||
    Number(request.headers.get("content-length")) > 2048 ||
    !downloadInput.safeParse({ appId, backupId }).success
  )
    return deny();
  const user = (await getServerSession())?.user;
  if (!user?.id || !user.entraOid) return deny();
  const owner = { ...user, id: user.id };
  try {
    const data = input.parse(await request.json());
    const row = await browserRelease(
      owner,
      { appId, backupId },
      request.cookies.get(releaseCookie)?.value,
    );
    if (!row) throw Error();
    if (data.action === "confirm") {
      await confirmRelease(row, owner, data.publicKey);
      return new Response(null, { status: 202, headers });
    }
    const wrapped = await collectRelease(row, owner);
    return wrapped
      ? Response.json({ wrapped }, { headers })
      : new Response(null, { status: 202, headers });
  } catch {
    await prisma.auditLog
      .create({
        data: {
          event: "BACKUP_KEY_DENIED",
          details: { actorId: owner.id, appId, backupId },
        },
      })
      .catch(() => undefined);
    return deny();
  }
}
