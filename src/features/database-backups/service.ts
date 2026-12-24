import { adminRequestPrefix, requireBackupAdmin } from "./admin";
import { ManagedIdentityCredential } from "@azure/identity";
import { createHash } from "node:crypto";
import { checkPortalAccess } from "@/features/portal-access/service";
import type { Prisma } from "@prisma/client";
import { z } from "zod/v3";
import { prisma } from "@/lib/db";
import { PortalApiError } from "@/features/portal-api/errors";
import { resolveSelectedDatabaseProvider } from "@/features/publishing/setup/database-state";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const requestInput = z
  .object({ appId: id, idempotencyKey: z.string().uuid() })
  .strict();
export const scheduleInput = requestInput.extend({
  enabled: z.boolean(),
  utcTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});
export const listInput = z
  .object({ appId: id, cursor: id.optional() })
  .strict();
export const downloadInput = z.object({ appId: id, backupId: id }).strict();

const sourceSchema = z
  .object({
    server: z.string().regex(/^[a-z0-9-]+$/),
    group: id,
    database: id,
    login: z.string().regex(/^backup_[a-z0-9_]+$/),
    recipient: z.string().regex(/^age1[a-z0-9]{58}$/),
    schedules: z.boolean().default(false),
  })
  .strict();

type RecordedSource = {
  azurePostgresServer: string | null;
  azureResourceGroup: string | null;
  azureDatabaseName: string | null;
};

export function sourceFor(appId: string, app?: RecordedSource) {
  try {
    const config = JSON.parse(process.env.BACKUP_SOURCES || "{}");
    if (!Object.hasOwn(config, appId)) {
      const server = app?.azurePostgresServer;
      const group = app?.azureResourceGroup;
      const database = app?.azureDatabaseName;
      if (
        !server ||
        !group ||
        !database ||
        server !== process.env.BACKUP_SERVER ||
        group !== process.env.BACKUP_GROUP ||
        !/^[a-z0-9-]+$/.test(server) ||
        !/^db_[a-z0-9_]{1,60}$/.test(database)
      )
        return undefined;
      const hash = createHash("sha256")
        .update(JSON.stringify([appId, group, server, database]))
        .digest("hex");
      return {
        server,
        group,
        database,
        login: "backup_" + hash.slice(0, 32),
        recipient: null,
        schedules: !(process.env.BACKUP_SCHEDULE_HOLD || "")
          .split(",")
          .includes(appId),
      };
    }
    const parsed = sourceSchema.safeParse(config[appId]);
    if (parsed.success) return parsed.data;
  } catch {
    // Never include configuration or parser input in logs.
  }
  console.error("Invalid backup enrollment");
  return undefined;
}

export function nextRun(time: string, now: Date) {
  const next = new Date(now.toISOString().slice(0, 10) + "T" + time + ":00Z");
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

type Db = Prisma.TransactionClient;
const missing = () =>
  new PortalApiError("NOT_FOUND", "Backup or app unavailable.");

let identity: ManagedIdentityCredential | undefined;
async function jobAdmission(appId: string, actorId: string) {
  const audience = process.env.BACKUP_DIRECTORY_AUDIENCE;
  if (!audience || !process.env.BACKUP_CLIENT_ID)
    throw Error("Missing worker identity");
  identity ??= new ManagedIdentityCredential({
    clientId: process.env.BACKUP_CLIENT_ID,
  });
  const token = await identity.getToken("api://" + audience + "/.default");
  const response = await fetch(
    "https://launch.cedarville.edu/api/internal/backup-admission",
    {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(13000),
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token.token,
      },
      body: JSON.stringify({ appId, actorId }),
    },
  );
  if (response.status === 404) return false;
  if (response.status !== 204) throw Error("Admission unavailable");
  return true;
}

export async function authorizeSource(db: Db, actorId: string, appId: string) {
  const app = await db.appRequest.findFirst({
    where: { id: appId, userId: actorId },
    select: {
      azureDatabaseName: true,
      user: { select: { email: true, entraOid: true } },
      azurePostgresServer: true,
      azureResourceGroup: true,
      publishStatus: true,
      submittedConfig: true,
      sourceOfTruth: true,
      template: { select: { slug: true } },
    },
  });
  const source = sourceFor(appId, app ?? undefined);
  if (
    !app ||
    !source ||
    app.publishStatus === "DELETED" ||
    app.azurePostgresServer !== source.server ||
    app.azureDatabaseName !== source.database ||
    app.azureResourceGroup !== source.group ||
    resolveSelectedDatabaseProvider(app) !== "postgresql"
  )
    throw missing();
  const matches = await db.appRequest.count({
    where: {
      azurePostgresServer: { equals: source.server, mode: "insensitive" },
      azureDatabaseName: source.database,
    },
  });
  if (matches !== 1) throw missing();
  const allowed = process.env.BACKUP_MODE
    ? await jobAdmission(appId, actorId)
    : (await checkPortalAccess(app.user, db)).allowed;
  if (!allowed) throw missing();
  const binding = createHash("sha256")
    .update(
      JSON.stringify([appId, source.group, source.server, source.database]),
    )
    .digest("hex");
  return { source, binding };
}

export async function lockApp(tx: Db, appId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"backup:" + appId},0))`;
}

const active = { status: { in: ["QUEUED", "RUNNING"] } };
// The administrator path only requests a backup and reads its receipt.
// Never use this delegation for schedules, archive downloads or key release.
async function requestOwner(
  db: Db,
  appId: string,
  requesterId: string,
  allowAdmin: boolean,
) {
  if (!allowAdmin) return requesterId;
  const app = await db.appRequest.findUnique({
    where: { id: appId },
    select: { userId: true },
  });
  if (!app) throw missing();
  if (app.userId !== requesterId) await requireBackupAdmin(db, requesterId);
  return app.userId;
}

export async function requestDatabaseBackup(
  requesterId: string,
  raw: z.input<typeof requestInput>,
  allowAdmin = false,
) {
  const { appId, idempotencyKey } = requestInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    await lockApp(tx, appId);
    const actorId = await requestOwner(tx, appId, requesterId, allowAdmin);
    const administrative = actorId !== requesterId;
    const trigger = administrative ? "ADMIN" : "MANUAL";
    const requestKey = administrative
      ? adminRequestPrefix(requesterId) + idempotencyKey
      : idempotencyKey;
    const { binding } = await authorizeSource(tx, actorId, appId);
    const prior = await tx.databaseBackup.findUnique({
      where: { appId_requestKey: { appId, requestKey } },
    });
    if (prior && (prior.actorId !== actorId || prior.binding !== binding))
      throw missing();
    if (prior)
      return { backupId: prior.id, status: prior.status, replayed: true };
    if (await tx.databaseBackup.findFirst({ where: { appId, ...active } }))
      throw new PortalApiError("CONFLICT", "A backup is already in progress.");
    const count = await tx.databaseBackup.count({
      where: {
        appId,
        trigger: { in: ["MANUAL", "ADMIN"] },
        createdAt: { gt: new Date(Date.now() - 3600000) },
      },
    });
    if (count >= 3)
      throw new PortalApiError(
        "RATE_LIMITED",
        "Up to three on-demand backups per hour are available.",
      );
    const result = await tx.databaseBackup.create({
      data: { appId, actorId, binding, requestKey, trigger },
    });
    if (administrative) {
      await tx.auditLog.create({
        data: {
          event: "ADMIN_DATABASE_BACKUP_REQUESTED",
          details: {
            appId,
            actorId: requesterId,
            ownerId: actorId,
            backupId: result.id,
            purpose: "MAINTENANCE",
          },
        },
      });
    }
    return { backupId: result.id, status: result.status, replayed: false };
  });
}

const scheduleFields = { enabled: true, utcTime: true, nextAt: true } as const;
export async function setDatabaseBackupSchedule(
  actorId: string,
  raw: z.input<typeof scheduleInput>,
) {
  const {
    appId,
    idempotencyKey: key,
    enabled,
    utcTime,
  } = scheduleInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    await lockApp(tx, appId);
    const { binding, source } = await authorizeSource(tx, actorId, appId);
    if (enabled && !source.schedules)
      throw new PortalApiError(
        "ACTION_REQUIRED",
        "Scheduled backups require pilot enrollment.",
      );
    const old = await tx.backupScheduleChange.findUnique({
      where: { appId_key: { appId, key } },
    });
    if (
      old &&
      (old.actorId !== actorId ||
        old.enabled !== enabled ||
        old.utcTime !== utcTime)
    )
      throw new PortalApiError(
        "CONFLICT",
        "This request ID was already used for a different change.",
      );
    if (!old) {
      await tx.backupScheduleChange.create({
        data: { appId, key, actorId, enabled, utcTime },
      });
      const settings = {
        configuredAt: new Date(),
        actorId,
        binding,
        enabled,
        utcTime,
        nextAt: nextRun(utcTime, new Date()),
      };
      await tx.databaseBackupSchedule.upsert({
        where: { appId },
        create: { appId, ...settings },
        update: settings,
      });
    }
    const schedule = await tx.databaseBackupSchedule.findUniqueOrThrow({
      where: { appId },
      select: scheduleFields,
    });
    return { schedule, replayed: Boolean(old) };
  });
}

export async function enqueueDue(appId: string, now: Date) {
  await prisma.$transaction(
    async (tx) => {
      await lockApp(tx, appId);
      const current = await tx.databaseBackupSchedule.findUnique({
        where: { appId },
      });
      if (!current?.enabled || current.nextAt > now) return;
      const { actorId, binding, utcTime } = current;
      const access = await authorizeSource(tx, actorId, appId).catch(
        (error) => {
          if (error instanceof PortalApiError) return null;
          throw error;
        },
      );
      if (access?.binding !== binding || !access.source.schedules) {
        await tx.databaseBackupSchedule.update({
          where: { appId },
          data: { enabled: false },
        });
        return;
      }
      if (await tx.databaseBackup.findFirst({ where: { appId, ...active } }))
        return;
      const nextAt = nextRun(utcTime, now);
      const requestKey =
        "daily:" + new Date(nextAt.getTime() - 86400000).toISOString();
      await tx.databaseBackup.upsert({
        where: { appId_requestKey: { appId, requestKey } },
        update: {},
        create: { appId, binding, actorId, requestKey, trigger: "SCHEDULED" },
      });
      await tx.databaseBackupSchedule.update({
        where: { appId },
        data: { nextAt },
      });
    },
    { timeout: 20000 },
  );
}

const metadata = {
  recipient: true,
  snapshotAt: true,
  expiresAt: true,
  bytes: true,
  digest: true,
  postgresVersion: true,
  extensions: true,
  schemaDigest: true,
};
export async function listBackupReceipts(
  adminId: string,
  raw: z.input<typeof listInput>,
) {
  const { appId, cursor } = listInput.parse(raw);
  await requireBackupAdmin(prisma, adminId);
  const app = await prisma.appRequest.findUnique({
    where: { id: appId },
    select: { userId: true },
  });
  if (!app) throw missing();
  const { binding } = await authorizeSource(prisma, app.userId, appId);
  const rows = await prisma.databaseBackup.findMany({
    where: {
      appId,
      actorId: app.userId,
      binding,
      trigger: "ADMIN",
      // Escape LIKE wildcards even for imported user IDs.
      requestKey: {
        startsWith: adminRequestPrefix(adminId).replace(/[\\%_]/g, "\\\\$&"),
      },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 21,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: {
      id: true,
      status: true,
      trigger: true,
      createdAt: true,
      failure: true,
      archive: {
        select: {
          snapshotAt: true,
          expiresAt: true,
          bytes: true,
          digest: true,
        },
      },
    },
  });
  return {
    scope: "ADMIN_REQUESTS" as const,
    backups: rows
      .slice(0, 20)
      .map((row) =>
        row.archive && row.archive.expiresAt <= new Date()
          ? { ...row, status: "EXPIRED", archive: null }
          : row,
      ),
    nextCursor: rows.length > 20 ? rows[19].id : null,
  };
}

export async function listBackupsForPortal(
  actorId: string,
  raw: z.input<typeof listInput>,
  isAdmin: boolean,
) {
  const input = listInput.parse(raw);
  if (isAdmin) {
    const app = await prisma.appRequest.findUnique({
      where: { id: input.appId },
      select: { userId: true },
    });
    if (!app) throw missing();
    if (app.userId !== actorId) return listBackupReceipts(actorId, input);
  }
  return listDatabaseBackups(actorId, input);
}

export async function listDatabaseBackups(
  actorId: string,
  raw: z.input<typeof listInput>,
) {
  const { appId, cursor } = listInput.parse(raw);
  const { binding, source } = await authorizeSource(prisma, actorId, appId);
  const where = { appId, binding, actorId };
  const [schedule, rows] = await Promise.all([
    prisma.databaseBackupSchedule.findFirst({ where, select: scheduleFields }),
    prisma.databaseBackup.findMany({
      where,
      orderBy: { id: "desc" },
      take: 21,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        status: true,
        createdAt: true,
        failure: true,
        trigger: true,
        archive: { select: metadata },
      },
    }),
  ]);
  const backups = rows
    .slice(0, 20)
    .map((row) =>
      row.archive && row.archive.expiresAt <= new Date()
        ? { ...row, status: "EXPIRED", archive: null }
        : row,
    );
  return {
    schedule,
    schedulesAllowed: source.schedules,
    backups,
    nextCursor: rows.length > 20 ? backups[19].id : null,
  };
}

export async function downloadRecord(
  actorId: string,
  raw: z.input<typeof downloadInput>,
) {
  const { appId, backupId } = downloadInput.parse(raw);
  const { binding } = await authorizeSource(prisma, actorId, appId);
  const record = await prisma.databaseBackup.findFirst({
    where: {
      appId,
      id: backupId,
      actorId,
      binding,
      status: "READY",
      archive: { expiresAt: { gt: new Date() } },
    },
    select: { archive: true },
  });
  if (!record?.archive) throw missing();
  return record.archive;
}

export function downloadPath(appId: string, backupId: string) {
  return `/download/${appId}/backups/${backupId}`;
}
