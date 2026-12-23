import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { prisma } from "@/lib/db";
import { storeAccess } from "./credentials";
import { checkSource } from "./worker";
import type { DatabaseBackup } from "@prisma/client";

type Source = Awaited<ReturnType<typeof checkSource>>;
const quote = (s: string) => '"' + s.replaceAll('"', '""') + '"';

function connect(server: string, database: string) {
  const password = process.env.AZURE_PUBLISH_POSTGRES_ADMIN_PASSWORD;
  const user = process.env.AZURE_PUBLISH_POSTGRES_ADMIN_USER;
  if (!password || !user || server !== process.env.BACKUP_SERVER)
    throw Error("Invalid provisioning settings");
  return new Client({
    host: server + ".postgres.database.azure.com",
    user,
    password,
    database,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 12000,
    statement_timeout: 20000,
    lock_timeout: 5000,
  });
}

export async function grantReadAccess(
  db: Client,
  login: string,
  binding: string,
) {
  if (
    !/^[a-f0-9]{64}$/.test(binding) ||
    login !== "backup_" + binding.slice(0, 32)
  )
    throw Error("Invalid binding");
  const marker = "cu-launch:" + binding;
  const { rows } = await db.query(
    `SELECT shobj_description(oid,'pg_authid') AS marker,
    rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR
    EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid) AS unsafe
    FROM pg_roles r WHERE rolname=$1`,
    [login],
  );
  if (!rows.length) {
    await db.query("CREATE ROLE " + login + " NOLOGIN");
    await db.query("COMMENT ON ROLE " + login + " IS '" + marker + "'");
  } else {
    if (rows[0].marker !== marker || rows[0].unsafe)
      throw Error("Unmanaged role");
    await db.query("ALTER ROLE " + login + " NOLOGIN PASSWORD NULL");
  }
  const database = (await db.query("SELECT current_database() AS name")).rows[0]
    .name;
  await db.query(
    "GRANT CONNECT ON DATABASE " + quote(database) + " TO " + login,
  );
  await db.query(
    "ALTER ROLE " + login + " SET default_transaction_read_only = on",
  );
  const schemas =
    await db.query(`SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
    AND (nspname='public' OR EXISTS (SELECT FROM pg_class WHERE relnamespace=pg_namespace.oid AND relkind IN ('r','p','v','m','S','f')))`);
  for (const { nspname } of schemas.rows) {
    const schema = quote(nspname);
    await db.query("GRANT USAGE ON SCHEMA " + schema + " TO " + login);
    for (const kind of ["TABLES", "SEQUENCES"])
      await db.query(
        "GRANT SELECT ON ALL " + kind + " IN SCHEMA " + schema + " TO " + login,
      );
  }
  for (const { oid } of (
    await db.query("SELECT oid FROM pg_largeobject_metadata")
  ).rows)
    await db.query(
      "GRANT SELECT ON LARGE OBJECT " + Number(oid) + " TO " + login,
    );
  const unsafe = await db.query(
    `SELECT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND p.prosecdef
     AND has_schema_privilege($1::name,n.oid,'USAGE') AND has_function_privilege($1::name,p.oid,'EXECUTE'))
    OR EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p','v','m','f')
     AND (has_any_column_privilege($1::name,c.oid,'INSERT,UPDATE,REFERENCES') OR
       has_table_privilege($1::name,c.oid,'TRIGGER,DELETE,TRUNCATE'))) AS unsafe`,
    [login],
  );
  if (unsafe.rows[0].unsafe) throw Error("Source grants too broad");
}

async function verifyIsolation(db: Client, source: Source) {
  const sql = readFileSync(
    "workers/database-backup/check-other-database.sql",
    "utf8",
  )
    .replaceAll(":'export_login'", "$1::name")
    .replaceAll("$1::name::regrole", "$1::name::text::regrole");
  const others =
    await db.query(`SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate
   AND datname <> current_database() AND datname NOT IN ('azure_maintenance','azure_sys')`);
  for (let i = 0; i < others.rows.length; i += 4) {
    const checked = await Promise.all(
      others.rows.slice(i, i + 4).map(async ({ datname }) => {
        const other = connect(source.server, datname);
        try {
          await other.connect();
          return (
            (await other.query(sql, [source.login])).rows[0]
              ?.other_app_isolated === true
          );
        } finally {
          await other.end();
        }
      }),
    );
    if (!checked.every(Boolean)) throw Error("Cross-app access");
  }
}

async function prepare(row: DatabaseBackup) {
  let failure = "ACCESS_DENIED";
  try {
    const source = await checkSource(row);
    if (source.recipient) return;
    failure = "GRANTS_FAILED";
    const db = connect(source.server, source.database);
    try {
      await db.connect();
      await db.query("BEGIN");
      await grantReadAccess(db, source.login, row.binding);
      await db.query("COMMIT");
      failure = "ISOLATION_FAILED";
      await verifyIsolation(db, source);
      await checkSource(row);
      const password = randomBytes(36).toString("hex") + "Aa!";
      const expiry = new Date(Date.now() + 30 * 60000);
      failure = "ESCROW_FAILED";
      const key = execFileSync("age-keygen", [], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
      });
      const recipient = execFileSync("age-keygen", ["-y"], {
        input: key,
        encoding: "utf8",
        env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
      }).trim();
      await storeAccess(row.binding, row.id, password, recipient, key, expiry);
      failure = "ACTIVATION_FAILED";
      await db.query(
        "ALTER ROLE " +
          source.login +
          " LOGIN PASSWORD '" +
          password +
          "' VALID UNTIL '" +
          expiry.toISOString() +
          "'",
      );
      await prisma.databaseBackup.updateMany({
        where: { id: row.id, status: "QUEUED" },
        data: { preparedUntil: expiry },
      });
      console.info("Backup access prepared", row.id);
    } finally {
      await db.end();
    }
  } catch (e) {
    const code = (e as { code?: string })?.code;
    console.error(
      "Backup failed",
      row.id,
      failure,
      code && /^[A-Z0-9]{5}$/.test(code) ? code : "",
    );
    await prisma.databaseBackup.updateMany({
      where: { id: row.id, status: "QUEUED" },
      data: { status: "FAILED", failure },
    });
  }
}

// Only the provisioning job receives database role administration privileges.
// Serialize across scheduler replicas without keeping a transaction open during exports.
export async function provisionPending() {
  await prisma.$transaction(
    async (tx) => {
      const [lock] = await tx.$queryRaw<
        { held: boolean }[]
      >`SELECT pg_try_advisory_xact_lock(hashtextextended('cu-launch:backup-provisioner',0)) AS held`;
      if (!lock.held) return;
      const rows = await tx.databaseBackup.findMany({
        where: {
          status: "QUEUED",
          OR: [
            { preparedUntil: null },
            { preparedUntil: { lte: new Date(Date.now() + 120000) } },
          ],
        },
        take: 3,
        orderBy: { createdAt: "asc" },
      });
      for (const row of rows) await prepare(row);
    },
    { timeout: 210000 },
  );
}
