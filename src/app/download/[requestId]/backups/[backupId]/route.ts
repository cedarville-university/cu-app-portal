import { archiveFilename } from "@/features/database-backups/local-restore";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import {
  downloadRecord,
  downloadInput,
} from "@/features/database-backups/service";
import { blobRequest } from "@/features/database-backups/storage";
import { prisma } from "@/lib/db";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ requestId: string; backupId: string }> },
) {
  const { requestId: appId, backupId } = await params;
  const actorId = await getCurrentUserIdOrNull();
  const headers = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
  };
  if (!actorId || !downloadInput.safeParse({ appId, backupId }).success)
    return new Response(null, { status: 404, headers });
  const audit = (event: string) =>
    prisma.auditLog.create({
      data: { event, details: { actorId, appId, backupId } },
    });
  try {
    const record = await downloadRecord(actorId, { appId, backupId });
    const response = await blobRequest(
      record.blob,
      "GET",
      undefined,
      request.signal,
      record.etag,
    );
    if (
      !response.body ||
      response.headers.get("etag") !== record.etag ||
      Number(response.headers.get("content-length")) !== record.bytes
    )
      throw new Error("Archive changed");
    await downloadRecord(actorId, { appId, backupId });
    await audit("DATABASE_BACKUP_DOWNLOAD");
    return new Response(response.body, {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(record.bytes),
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `attachment; filename="${archiveFilename(backupId, record.snapshotAt)}"`,
      },
    });
  } catch {
    await audit("DATABASE_BACKUP_DOWNLOAD_DENIED");
    return new Response(null, { status: 404, headers });
  }
}
