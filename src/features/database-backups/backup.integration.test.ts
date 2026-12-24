// @vitest-environment node
import { expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  writeFileSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prisma } from "@/lib/db";
import { Client } from "pg";
import { checkPendingAdminBackup } from "./admin";
import { grantReadAccess } from "./provision";
import { exportArchive } from "./export";
import {
  enqueueDue,
  listDatabaseBackups,
  requestDatabaseBackup,
  setDatabaseBackupSchedule,
  downloadRecord,
} from "./service";
import {
  beginRelease,
  browserRelease,
  confirmRelease,
  claimRelease,
  completeRelease,
  collectRelease,
} from "./key-release";
import { createRequire } from "node:module";
import { runBackup, sweep } from "./worker";
import { GET } from "@/app/download/[requestId]/backups/[backupId]/route";
import { registerBackupTools } from "@/features/portal-mcp/tools/backups";
import type {
  PortalMcpServer,
  PortalMcpToolContext,
} from "@/features/portal-mcp/server";

const fixture = vi.hoisted(() => ({ actor: "", bytes: Buffer.alloc(0) }));
vi.mock("@/features/app-requests/current-user", () => ({
  getCurrentUserIdOrNull: async () => fixture.actor,
}));
vi.mock("./storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./storage")>()),
  blobRequest: async (_name: string, method: string, bytes?: Buffer) => {
    if (method === "PUT" && bytes) fixture.bytes = Buffer.from(bytes);
    return new Response(new Uint8Array(fixture.bytes), {
      headers: { etag: '"v1"', "content-length": String(fixture.bytes.length) },
    });
  },
}));

it.runIf(process.env.BACKUP_TEST_SOCKET)(
  "exports, downloads and restores synthetic Badgeboard records using an isolated PG16 cluster",
  async () => {
    const host = process.env.BACKUP_TEST_SOCKET!;
    expect(host).toMatch(/^\/private\/tmp\/launch-db\.[a-zA-Z0-9]+$/);
    expect(process.env.DATABASE_URL).toBe(
      "postgresql://backup_test@localhost/backup_drill?host=" + host,
    );
    const dir = mkdtempSync(join(tmpdir(), "backup-drill-"));
    const key = join(dir, "key.txt");
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
    const login = "backup_" + suffix;
    const database = "db_" + suffix;
    const target = "restore_" + suffix;
    const sql = (db: string, query: string) =>
      execFileSync(
        "psql",
        [
          "-XAt",
          "-v",
          "ON_ERROR_STOP=1",
          "-h",
          host,
          "-U",
          "backup_test",
          "-d",
          db,
          "-c",
          query,
        ],
        { encoding: "utf8" },
      ).trim();
    try {
      execFileSync("age-keygen", ["-pq=false", "-o", key], { stdio: "ignore" });
      const recipient = execFileSync("age-keygen", ["-y", key], {
        encoding: "utf8",
      }).trim();
      sql("postgres", "CREATE DATABASE " + database);
      sql("postgres", "CREATE ROLE " + target + " LOGIN");
      sql("postgres", "CREATE DATABASE " + target + " OWNER " + target);
      sql("postgres", "CREATE ROLE " + login + " LOGIN");
      const migrations = process.env.BADGEBOARD_MIGRATIONS;
      sql(database, "CREATE SCHEMA badgeboard");
      if (migrations) {
        const files = readdirSync(migrations)
          .filter((name) => /^[0-9]{3}_[a-z_]+[.]sql$/.test(name))
          .sort();
        expect(files).toContain("202_course_reviewer_work.sql");
        for (const file of files) {
          const ddl = readFileSync(join(migrations, file), "utf8");
          sql(
            database,
            file.startsWith("001_") ? ddl.split("INSERT INTO")[0] : ddl,
          );
        }
      } else {
        sql(
          database,
          `CREATE TABLE badgeboard.kuali_review_history(review_id text primary key,course_code text,review_checklist jsonb);
        CREATE TABLE badgeboard.course_badge_decisions(course_code text primary key,badge_status text,canvas_master_id text,version int,saved_by uuid);
        CREATE TABLE badgeboard.course_revisions(course_code text,revised_on date,note text,saved_by uuid);
        CREATE TABLE badgeboard.course_work(id bigint generated always as identity primary key,kind text,course_code text,review_source text,source_id text,
          review_version text,criterion int,finding_hash text,snapshot jsonb,master_revision int,fixer_id uuid,assigned_by uuid,phase text);
        CREATE TABLE badgeboard.course_work_events(work_id bigint references badgeboard.course_work,version int,actor uuid,action text,note text,request_hash text)`,
        );
      }
      sql(
        database,
        `INSERT INTO badgeboard.kuali_review_history(review_id,course_code,review_checklist) VALUES (repeat('a',24),'DRILL-1000','{"finding":true}');
      INSERT INTO badgeboard.course_badge_decisions(course_code,badge_status,canvas_master_id,version,saved_by) VALUES('DRILL-1000','approved','1',1,gen_random_uuid());
      INSERT INTO badgeboard.course_revisions(course_code,revised_on,note,saved_by) VALUES('DRILL-1000',current_date,'revision',gen_random_uuid());
      INSERT INTO badgeboard.course_work(kind,course_code,review_source,source_id,review_version,criterion,finding_hash,snapshot,master_revision,fixer_id,assigned_by,phase)
        VALUES('master','DRILL-1000','master','DRILL-1000','master',0,'master','{}',1,gen_random_uuid(),gen_random_uuid(),'verify');
      INSERT INTO badgeboard.course_work_events(work_id,version,actor,action,note,request_hash)
        SELECT id,1,assigned_by,'assigned','second review','test' FROM badgeboard.course_work;
      GRANT USAGE ON SCHEMA badgeboard TO ${login};
      GRANT SELECT ON ALL TABLES IN SCHEMA badgeboard TO ${login};
      GRANT SELECT ON ALL SEQUENCES IN SCHEMA badgeboard TO ${login}`,
      );
      const binding = createHash("sha256").update(suffix).digest("hex");
      const generated = "backup_" + binding.slice(0, 32);
      const admin = new Client({ host, database, user: "backup_test" });
      await admin.connect();
      try {
        await grantReadAccess(admin, generated, binding);
        await grantReadAccess(admin, generated, binding);
        expect(
          sql(
            database,
            `SELECT has_table_privilege('${generated}','badgeboard.course_work','SELECT'),has_table_privilege('${generated}','badgeboard.course_work','UPDATE'),rolcanlogin FROM pg_roles WHERE rolname='${generated}'`,
          ),
        ).toBe("t|f|f");
        const other = readFileSync(
          "workers/database-backup/check-other-database.sql",
          "utf8",
        ).replaceAll(":'export_login'", "'" + generated + "'");
        expect(sql(target, other)).toBe("t");
        sql(
          target,
          `CREATE TABLE other_app(id int); GRANT SELECT ON other_app TO PUBLIC`,
        );
        expect(sql(target, other)).toBe("f");
        sql(target, "DROP TABLE other_app");
        sql(database, `GRANT pg_read_all_data TO ${generated}`);
        await expect(
          grantReadAccess(admin, generated, binding),
        ).rejects.toThrow("Unmanaged role");
      } finally {
        await admin.end();
      }
      const actor = await prisma.user.create({
        data: {
          entraOid: suffix,
          email: suffix + "@cedarville.edu",
          displayName: "Test",
        },
      });
      fixture.actor = actor.id;
      const app = await prisma.appRequest.create({
        data: {
          user: { connect: { id: actor.id } },
          appName: "Backup " + suffix,
          templateVersion: "1",
          generationStatus: "SUCCEEDED",
          supportReference: suffix,
          submittedConfig: { databaseProvider: "postgresql" },
          azureResourceGroup: "pilot",
          azurePostgresServer: "test",
          azureDatabaseName: database,
          template: {
            create: {
              slug: suffix,
              name: suffix,
              description: "test",
              version: "1",
              status: "ACTIVE",
              inputSchema: {},
              hostingOptions: {},
            },
          },
        },
      });
      const appId = app.id;
      vi.stubEnv(
        "BACKUP_SOURCES",
        JSON.stringify({
          [appId]: {
            database,
            group: "pilot",
            server: "test",
            login,
            recipient,
          },
        }),
      );
      vi.stubEnv("BACKUP_PASSWORD_" + login, "fixture");
      vi.stubEnv("PORTAL_APP_URL", "https://launch.cedarville.edu");
      const request = { appId, idempotencyKey: crypto.randomUUID() };
      const operations = await Promise.all([
        requestDatabaseBackup(actor.id, request),
        requestDatabaseBackup(actor.id, request),
      ]);
      const backupId = operations[0].backupId;
      expect(operations[1].backupId).toBe(backupId);
      await expect(
        setDatabaseBackupSchedule(actor.id, {
          ...request,
          enabled: true,
          utcTime: "03:00",
        }),
      ).rejects.toMatchObject({ code: "ACTION_REQUIRED" });
      vi.stubEnv(
        "BACKUP_SOURCES",
        JSON.stringify({
          [appId]: {
            database,
            group: "pilot",
            server: "test",
            login,
            recipient,
            schedules: true,
          },
        }),
      );
      await setDatabaseBackupSchedule(actor.id, {
        ...request,
        enabled: true,
        utcTime: "03:00",
      });
      const now = new Date(Date.now() + 3 * 86400000);
      await enqueueDue(appId, now);
      const send = vi.fn().mockResolvedValue(undefined);
      await sweep(send);
      expect(send).toHaveBeenCalledWith(backupId);
      const opts = {
        exportArchive: (
          o: Parameters<typeof exportArchive>[0],
          signal: AbortSignal,
        ) => exportArchive({ ...o, host }, signal),
        blobRequest: (await import("./storage")).blobRequest,
      };
      await runBackup(backupId, opts);
      const history = await listDatabaseBackups(actor.id, { appId });
      expect(history.backups[0]).toMatchObject({
        status: "READY",
        archive: { postgresVersion: "16" },
      });
      const tools = new Map();
      registerBackupTools(
        {
          registerTool: (name: string, _config: unknown, fn: unknown) =>
            tools.set(name, fn),
        } as unknown as PortalMcpServer,
        {
          actor: { userId: actor.id },
          claimPortalRateLimit: vi.fn(),
        } as unknown as PortalMcpToolContext,
      );
      const replay = await tools.get("request_app_database_backup")(request);
      expect(replay.structuredContent).toMatchObject({
        backupId,
        replayed: true,
      });
      const pause = await tools.get("set_app_database_backup_schedule")({
        appId,
        idempotencyKey: crypto.randomUUID(),
        enabled: false,
        utcTime: "03:00",
      });
      expect(pause.structuredContent.schedule.enabled).toBe(false);
      expect(
        (await listDatabaseBackups(actor.id, { appId })).schedule?.enabled,
      ).toBe(false);
      await setDatabaseBackupSchedule(actor.id, {
        appId,
        idempotencyKey: crypto.randomUUID(),
        enabled: true,
        utcTime: "03:00",
      });
      const listed = await tools.get("list_app_database_backups")({ appId });
      expect(listed.structuredContent.schedule.enabled).toBe(true);
      expect(listed.structuredContent.backups[0].id).toBe(backupId);
      const { downloadUrl, digest, recoveryUrl, localRestore } = (
        await tools.get("get_app_database_backup_download")({ appId, backupId })
      ).structuredContent;
      expect(downloadUrl).toBe(
        "https://launch.cedarville.edu/download/" +
          appId +
          "/backups/" +
          backupId,
      );
      const get = () =>
        GET(new Request(downloadUrl), {
          params: Promise.resolve({ requestId: appId, backupId }),
        });
      const response = await get();
      expect(response.status).toBe(200);
      expect(response.headers.get("content-disposition")).toBe(
        'attachment; filename="' + localRestore.archive + '"',
      );
      expect(localRestore.key).toBe(backupId + ".key.txt");
      expect(localRestore.decrypt).toContain(localRestore.archive);
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.equals(fixture.bytes)).toBe(true);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(digest);
      expect(digest).toBe(history.backups[0].archive?.digest);
      expect(recoveryUrl).toBe(downloadUrl + "/key");
      const originalSources = process.env.BACKUP_SOURCES;
      const owner = { id: actor.id, entraOid: suffix, entraLoginId: "initial" };
      const ref = { appId, backupId };
      await expect(beginRelease(owner, ref)).rejects.toThrow();
      vi.stubEnv("BACKUP_SOURCES", "{}");
      vi.stubEnv("BACKUP_SERVER", "test");
      vi.stubEnv("BACKUP_GROUP", "pilot");
      await expect(
        beginRelease({ ...owner, id: "other" }, ref),
      ).rejects.toThrow();
      const cookie = await beginRelease(owner, ref);
      const read = () => browserRelease(owner, ref, cookie);
      expect(
        await browserRelease({ ...owner, id: "other" }, ref, cookie),
      ).toBeNull();
      expect(await browserRelease(owner, ref, "a".repeat(64))).toBeNull();
      const row = (await read())!;
      const pair = await crypto.subtle.generateKey(
        {
          name: "RSA-OAEP",
          modulusLength: 3072,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: "SHA-256",
        },
        false,
        ["encrypt", "decrypt"],
      );
      const spki = Buffer.from(
        await crypto.subtle.exportKey("spki", pair.publicKey),
      ).toString("base64");
      const verified = {
        ...owner,
        entraLoginId: crypto.randomUUID(),
        entraAuthTime: Math.floor(Date.now() / 1000) + 1,
      };
      await expect(confirmRelease(row, owner, spki)).rejects.toThrow();
      await expect(
        confirmRelease(row, { ...verified, entraAuthTime: 1 }, spki),
      ).rejects.toThrow();
      await expect(confirmRelease(row, verified, "garbage")).rejects.toThrow();
      const confirmations = await Promise.allSettled([
        confirmRelease(row, verified, spki),
        confirmRelease(row, verified, spki),
      ]);
      expect(
        confirmations.filter((x) => x.status === "fulfilled"),
      ).toHaveLength(1);
      const claim = (await claimRelease())!;
      expect(claim.id).toBe(row.id);
      expect(await claimRelease()).toBeNull();
      const { wrapIdentity } = createRequire(import.meta.url)(
        "../../../workers/database-backup/release-key.cjs",
      );
      const keyMaterial = readFileSync(key, "utf8");
      expect(() => wrapIdentity(spki, "wrong", keyMaterial)).toThrow();
      const wrapped = wrapIdentity(
        claim.publicKey,
        claim.recipient,
        keyMaterial,
      );
      await completeRelease(row.id, wrapped);
      const ready = (await read())!;
      await expect(
        collectRelease(ready, { ...verified, entraLoginId: "different" }),
      ).rejects.toThrow();
      const deliveries = await Promise.allSettled([
        collectRelease(ready, verified),
        collectRelease(ready, verified),
      ]);
      const successful = deliveries.filter((x) => x.status === "fulfilled");
      expect(successful).toHaveLength(1);
      expect((await read())!.wrapped).toBeNull();
      const audit = await prisma.auditLog.findMany({
        where: { details: { path: ["releaseId"], equals: row.id } },
        orderBy: { createdAt: "asc" },
      });
      expect(audit.map((x) => x.event)).toEqual([
        "BACKUP_KEY_SIGN_IN_REQUESTED",
        "BACKUP_KEY_CONFIRMED",
        "BACKUP_KEY_VAULT_READ_REQUESTED",
        "BACKUP_KEY_VAULT_READ",
        "BACKUP_KEY_RELEASED",
      ]);
      expect(JSON.stringify(audit).includes("AGE-SECRET")).toBe(false);
      const recovered = join(dir, "recovered.txt");
      const unwrapped = await crypto.subtle.decrypt(
        { name: "RSA-OAEP" },
        pair.privateKey,
        Buffer.from(successful[0].value!, "base64"),
      );
      writeFileSync(recovered, new Uint8Array(unwrapped), { mode: 0o600 });
      vi.stubEnv("BACKUP_SOURCES", originalSources);
      const started = performance.now();
      const dump = execFileSync("age", ["-d", "-i", recovered], {
        input: bytes,
      });
      execFileSync(
        "pg_restore",
        [
          "-h",
          host,
          "-U",
          target,
          "--exit-on-error",
          "--no-owner",
          "--no-acl",
          "-d",
          target,
        ],
        { input: dump },
      );
      console.info(
        "Isolated decryption and restore (ms)",
        Math.round(performance.now() - started),
      );
      expect(
        sql(
          target,
          `SELECT review_checklist->>'finding',badge_status,r.note,e.note FROM badgeboard.kuali_review_history
      JOIN badgeboard.course_badge_decisions USING(course_code) JOIN badgeboard.course_revisions r USING(course_code) JOIN badgeboard.course_work w USING(course_code) JOIN badgeboard.course_work_events e ON w.id=e.work_id`,
        ),
      ).toBe("true|approved|revision|second review");
      fixture.actor = "";
      expect((await get()).status).toBe(404);
      fixture.actor = "foreign";
      expect((await get()).status).toBe(404);
      fixture.actor = actor.id;
      await prisma.databaseArchive.update({
        where: { backupId },
        data: { expiresAt: new Date(0) },
      });
      await expect(
        downloadRecord(actor.id, { appId, backupId }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await get()).status).toBe(404);
      await Promise.all([enqueueDue(appId, now), enqueueDue(appId, now)]);
      const scheduled = await prisma.databaseBackup.findMany({
        where: { appId, trigger: "SCHEDULED" },
      });
      expect(scheduled).toHaveLength(1);
      sql("postgres", "GRANT pg_read_all_data TO " + login);
      await expect(
        opts.exportArchive(
          { database, host, user: login, password: "fixture", recipient },
          new AbortController().signal,
        ),
      ).rejects.toThrow();
      sql("postgres", "REVOKE pg_read_all_data FROM " + login);
      await runBackup(scheduled[0].id, opts);
      expect(
        (await listDatabaseBackups(actor.id, { appId })).backups[0].status,
      ).toBe("READY");
      const broken = await requestDatabaseBackup(actor.id, {
        appId,
        idempotencyKey: crypto.randomUUID(),
      });
      await expect(
        runBackup(broken.backupId, {
          ...opts,
          blobRequest: async () => {
            throw new Error("provider failure");
          },
        }),
      ).rejects.toThrow("Backup failed");
      expect(
        await prisma.databaseBackup.findUniqueOrThrow({
          where: { id: broken.backupId },
        }),
      ).toMatchObject({ status: "FAILED", failure: "STORAGE_FAILED" });
      const stale = await requestDatabaseBackup(actor.id, {
        appId,
        idempotencyKey: crypto.randomUUID(),
      });
      await expect(
        runBackup(stale.backupId, {
          ...opts,
          blobRequest: async (name, method, data) => {
            if (method === "PUT")
              await prisma.databaseBackup.update({
                where: { id: stale.backupId },
                data: { lease: "replaced" },
              });
            return opts.blobRequest(name, method, data);
          },
        }),
      ).rejects.toThrow("Backup failed");
      expect(
        await prisma.databaseArchive.findUnique({
          where: { backupId: stale.backupId },
        }),
      ).toBeNull();
      await prisma.databaseBackup.update({
        where: { id: stale.backupId },
        data: { leaseUntil: new Date(0) },
      });
      vi.stubEnv("BACKUP_PASSWORD_" + login, "");
      await expect(runBackup(stale.backupId, opts)).rejects.toThrow(
        "Backup failed",
      );
      expect(
        await prisma.databaseBackup.findUniqueOrThrow({
          where: { id: stale.backupId },
        }),
      ).toMatchObject({ status: "FAILED", failure: "SOURCE_UNAVAILABLE" });
      // An administrator can protect another owner's data without gaining access to it.
      const operator = await prisma.user.create({
        data: {
          entraOid: "admin-" + suffix,
          email: "admin-" + suffix + "@cedarville.edu",
          displayName: "Admin",
        },
      });
      const adminTools = new Map();
      registerBackupTools(
        {
          registerTool: (name: string, _config: unknown, handler: unknown) =>
            adminTools.set(name, handler),
        } as unknown as PortalMcpServer,
        {
          actor: { userId: operator.id, isAdmin: true },
          claimPortalRateLimit: vi.fn(),
        } as unknown as PortalMcpToolContext,
      );
      const adminRequest = { appId, idempotencyKey: crypto.randomUUID() };
      const queue = () =>
        adminTools.get("request_app_database_backup")(adminRequest);
      const receipts = () =>
        adminTools.get("list_app_database_backups")({ appId });
      expect((await queue()).isError).toBe(true);
      expect((await receipts()).isError).toBe(true);
      const grant = () =>
        prisma.userRole.create({
          data: { userId: operator.id, role: "ADMIN" },
        });
      const role = await grant();
      expect((await queue()).structuredContent.code).toBe("RATE_LIMITED");
      await prisma.databaseBackup.update({
        where: { id: broken.backupId },
        data: { createdAt: new Date(Date.now() - 3600001) },
      });
      const scheduleBefore = await prisma.databaseBackupSchedule.findUnique({
        where: { appId },
      });
      const adminRuns = await Promise.all([queue(), queue()]);
      const adminBackup = adminRuns[0].structuredContent.backupId;
      expect(adminBackup).toBeTruthy();
      expect(adminRuns[1].structuredContent.backupId).toBe(adminBackup);
      expect(
        adminRuns.filter((x) => x.structuredContent.replayed),
      ).toHaveLength(1);
      expect(
        await prisma.auditLog.findMany({
          where: {
            event: "ADMIN_DATABASE_BACKUP_REQUESTED",
            details: { path: ["backupId"], equals: adminBackup },
          },
        }),
      ).toMatchObject([
        { details: { actorId: operator.id, ownerId: actor.id, appId } },
      ]);
      await checkPendingAdminBackup(prisma, appId, actor.id);
      await prisma.userRole.delete({ where: { id: role.id } });
      await expect(
        checkPendingAdminBackup(prisma, appId, actor.id),
      ).rejects.toThrow();
      expect((await receipts()).isError).toBe(true);
      await grant();
      vi.stubEnv("BACKUP_PASSWORD_" + login, "fixture");
      await runBackup(adminBackup, opts);
      const readback = (await receipts()).structuredContent;
      expect(readback).toMatchObject({
        scope: "ADMIN_REQUESTS",
        backups: [{ id: adminBackup, status: "READY", trigger: "ADMIN" }],
      });
      expect(readback.backups).toHaveLength(1);
      expect(readback).not.toHaveProperty("schedule");
      expect(Object.keys(readback.backups[0].archive).sort()).toEqual([
        "bytes",
        "digest",
        "expiresAt",
        "snapshotAt",
      ]);
      expect(readback.backups[0].archive.digest).toBe(
        createHash("sha256").update(fixture.bytes).digest("hex"),
      );
      expect(
        await prisma.databaseBackupSchedule.findUnique({ where: { appId } }),
      ).toEqual(scheduleBefore);
      const backupRef = { appId, backupId: adminBackup };
      expect(
        (await adminTools.get("get_app_database_backup_download")(backupRef))
          .isError,
      ).toBe(true);
      expect(
        (
          await adminTools.get("set_app_database_backup_schedule")({
            ...adminRequest,
            enabled: false,
            utcTime: "03:00",
          })
        ).isError,
      ).toBe(true);
      await expect(beginRelease(operator, backupRef)).rejects.toThrow();
      expect((await downloadRecord(actor.id, backupRef)).digest).toBe(
        readback.backups[0].archive.digest,
      );
      expect(
        (await listDatabaseBackups(actor.id, { appId })).backups.find(
          (row) => row.id === adminBackup,
        )?.trigger,
      ).toBe("ADMIN");
      await expect(
        requestDatabaseBackup(actor.id, {
          appId,
          idempotencyKey: crypto.randomUUID(),
        }),
      ).rejects.toMatchObject({ code: "RATE_LIMITED" });
      await prisma.user.update({
        where: { id: actor.id },
        data: { email: suffix + "@example.invalid" },
      });
      await enqueueDue(appId, new Date(now.getTime() + 86400000));
      await expect(
        requestDatabaseBackup(actor.id, request),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(
        (
          await prisma.databaseBackupSchedule.findUniqueOrThrow({
            where: { appId },
          })
        ).enabled,
      ).toBe(false);
      await prisma.appRequest.update({
        where: { id: appId },
        data: { publishStatus: "DELETED" },
      });
      await expect(
        requestDatabaseBackup(actor.id, request),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);
