import { randomUUID } from "node:crypto";
import type { DatabaseBackup } from "@prisma/client";
import { prisma } from "@/lib/db";
import { readAccess } from "./credentials";
import { authorizeSource, enqueueDue, sourceFor } from "./service";
import { blobRequest, verifyBytes } from "./storage";
import { exportArchive } from "./export";

const pending = (now: Date) => ({
  OR: [{ status: "QUEUED" }, { status: "RUNNING", leaseUntil: { lte: now } }],
});
export async function sweep(
  send: (id: string) => Promise<void>,
  now = new Date(),
) {
  const due = await prisma.databaseBackupSchedule.findMany({
    where: { enabled: true, nextAt: { lte: now } },
  });
  for (const schedule of due) await enqueueDue(schedule.appId, now);
  const work = await prisma.databaseBackup.findMany({
    where: pending(now),
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  for (const row of work) {
    const awaitingAccess =
      !!process.env.BACKUP_SERVER &&
      !sourceFor(row.appId) &&
      (!row.preparedUntil ||
        row.preparedUntil.getTime() <= now.getTime() + 120000);
    if (
      awaitingAccess &&
      row.status === "QUEUED" &&
      now.getTime() - row.createdAt.getTime() < 15 * 60000
    )
      continue;
    if (row.attempts >= 3 || awaitingAccess) {
      await prisma.databaseBackup.updateMany({
        where: { id: row.id, ...pending(now) },
        data: {
          status: "FAILED",
          failure: awaitingAccess ? "ACCESS_TIMEOUT" : "WORKER_TIMEOUT",
        },
      });
      console.error("Backup failed", row.id);
    } else await send(row.id);
  }
  const overdue = await prisma.databaseBackupSchedule.findMany({
    where: {
      enabled: true,
      configuredAt: { lt: new Date(now.getTime() - 26 * 3600000) },
    },
  });
  for (const schedule of overdue) {
    const recent = await prisma.databaseBackup.findFirst({
      where: {
        appId: schedule.appId,
        binding: schedule.binding,
        trigger: "SCHEDULED",
        status: "READY",
        createdAt: { gt: new Date(now.getTime() - 26 * 3600000) },
      },
    });
    if (!recent) console.error("Stale scheduled backup", schedule.appId);
  }
}

export async function checkSource(row: DatabaseBackup) {
  const { source, binding } = await authorizeSource(
    prisma,
    row.actorId,
    row.appId,
  );
  if (binding !== row.binding) throw new Error("Source changed");
  if (row.trigger === "SCHEDULED") {
    const active = await prisma.databaseBackupSchedule.findFirst({
      where: { appId: row.appId, actorId: row.actorId, binding, enabled: true },
    });
    if (!source.schedules || !active) throw new Error("Schedule paused");
  }
  return source;
}

export async function runBackup(
  id: string,
  deps = { exportArchive, blobRequest },
) {
  const lease = randomUUID();
  const deadline = () => new Date(Date.now() + 120000);
  const claimed = await prisma.databaseBackup.updateMany({
    where: { id, ...pending(new Date()), attempts: { lt: 3 } },
    data: {
      status: "RUNNING",
      attempts: { increment: 1 },
      lease,
      leaseUntil: deadline(),
    },
  });
  if (!claimed.count) return;
  const own = () => ({
    id,
    status: "RUNNING",
    lease,
    leaseUntil: { gt: new Date() },
  });
  const abort = new AbortController();
  const heartbeat = setInterval(async () => {
    try {
      const result = await prisma.databaseBackup.updateMany({
        where: own(),
        data: { leaseUntil: deadline() },
      });
      if (!result.count) abort.abort();
    } catch {
      abort.abort();
    }
  }, 20000);
  const blob = id + "-" + lease + ".dump.age";
  let failure = "SOURCE_UNAVAILABLE";
  try {
    const row = await prisma.databaseBackup.findFirstOrThrow({ where: own() });
    const source = await checkSource(row);
    const { password, recipient } = source.recipient
      ? {
          password: process.env["BACKUP_PASSWORD_" + source.login],
          recipient: source.recipient,
        }
      : await readAccess(row.binding, row.id);
    if (!password) throw new Error("Export credentials unavailable");
    failure = "EXPORT_FAILED";
    const { data, metadata } = await deps.exportArchive(
      {
        host: source.server + ".postgres.database.azure.com",
        database: source.database,
        user: source.login,
        password,
        recipient,
      },
      abort.signal,
    );
    failure = "STORAGE_FAILED";
    await deps.blobRequest(blob, "PUT", data, abort.signal);
    const uploaded = await deps.blobRequest(
      blob,
      "GET",
      undefined,
      abort.signal,
    );
    const etag = uploaded.headers.get("etag");
    if (!etag) throw new Error("Missing archive version");
    await verifyBytes(uploaded, metadata.bytes, metadata.digest);
    failure = "COMMIT_FAILED";
    await checkSource(row);
    abort.signal.throwIfAborted();
    await prisma.$transaction(async (tx) => {
      const result = await tx.databaseBackup.updateMany({
        where: own(),
        data: { status: "READY", lease: null, leaseUntil: null },
      });
      if (!result.count) throw new Error("Lost lease");
      await tx.databaseArchive.create({
        data: {
          backupId: id,
          blob,
          etag,
          recipient,
          ...metadata,
          expiresAt: new Date(metadata.snapshotAt.getTime() + 30 * 86400000),
        },
      });
    });
  } catch {
    // An uncertain commit may have succeeded. Only delete an unreferenced object.
    await prisma.databaseBackup.updateMany({
      where: own(),
      data: { status: "FAILED", failure, lease: null, leaseUntil: null },
    });
    const saved = await prisma.databaseArchive.findUnique({ where: { blob } });
    if (!saved) await deps.blobRequest(blob, "DELETE").catch(() => undefined);
    console.error("Backup failed", id, failure);
    throw new Error("Backup failed");
  } finally {
    clearInterval(heartbeat);
  }
}
