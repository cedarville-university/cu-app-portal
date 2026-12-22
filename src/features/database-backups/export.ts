import { spawn } from "node:child_process";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { Client } from "pg";
import { sha } from "./storage";

export async function limited(stream: Readable, max: number) {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > max) throw new Error("Backup exceeds size limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export type ExportOptions = {
  database: string;
  host: string;
  user: string;
  password: string;
  recipient: string;
};

export async function exportArchive(
  options: ExportOptions,
  signal: AbortSignal,
) {
  const { host, database, user, password, recipient } = options;
  const local = host.startsWith("/");
  const client = new Client({
    host,
    database,
    user,
    password,
    ssl: local ? false : { rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
    statement_timeout: 30000,
  });
  const abort = new AbortController();
  const stop = AbortSignal.any([
    signal,
    abort.signal,
    AbortSignal.timeout(600000),
  ]);
  client.on("error", () => abort.abort());
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const {
      rows: [info],
    } = await client.query(`
      SELECT pg_export_snapshot() AS snapshot, statement_timestamp() AS started,
        current_setting('server_version_num')::int / 10000 AS major,
        current_database() AS db, current_user AS login,
        ARRAY(SELECT extname || '@' || extversion FROM pg_extension ORDER BY extname) AS extensions,
        EXISTS(SELECT FROM pg_roles WHERE rolname<>current_user AND pg_has_role(oid,'MEMBER')) OR
        EXISTS(SELECT FROM pg_namespace WHERE has_schema_privilege(oid,'CREATE')) OR
        has_database_privilege(current_database(),'CREATE') OR
        EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind='S'
          AND (NOT has_sequence_privilege(c.oid,'SELECT') OR has_sequence_privilege(c.oid,'UPDATE,USAGE'))) OR
        EXISTS(SELECT FROM pg_largeobject_metadata m WHERE lomowner=current_user::regrole
          OR NOT EXISTS (SELECT FROM aclexplode(m.lomacl) WHERE grantee IN (0,current_user::regrole)
            AND privilege_type='SELECT')
          OR EXISTS (SELECT FROM aclexplode(m.lomacl) WHERE grantee IN (0,current_user::regrole)
            AND privilege_type='UPDATE')) OR
        EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND
          (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) OR
        EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
            AND c.relkind IN ('r','p','m','v','f') AND
            (c.relrowsecurity OR c.relkind='f' OR NOT has_table_privilege(c.oid,'SELECT')
             OR has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE'))) AS unsafe
    `);
    if (
      info.unsafe ||
      info.db !== database ||
      info.login !== user ||
      info.major !== 16
    )
      throw new Error("Unsupported source or export grants");
    const schema = await client.query(`
      SELECT table_schema,table_name,column_name,ordinal_position,udt_name,is_nullable
      FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog','information_schema')
      ORDER BY table_schema,table_name,ordinal_position`);
    const env = {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH,
      PGHOST: host,
      PGDATABASE: database,
      PGUSER: user,
      PGPASSWORD: password,
      PGCONNECT_TIMEOUT: "15",
      PGSSLMODE: local ? "disable" : "verify-full",
      PGSSLROOTCERT: "/etc/ssl/certs/ca-certificates.crt",
      PGOPTIONS: "-c default_transaction_read_only=on",
    };
    const dump = spawn(
      "pg_dump",
      [
        "--no-password",
        "--format=custom",
        "--no-acl",
        "--lock-wait-timeout=5s",
        "--snapshot=" + info.snapshot,
      ],
      { env, signal: stop, stdio: ["ignore", "pipe", "ignore"] },
    );
    const encrypt = spawn("age", ["-r", recipient], {
      env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH },
      signal: stop,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const [dumpExit, ageExit, , data] = await Promise.all([
      once(dump, "close"),
      once(encrypt, "close"),
      pipeline(dump.stdout, encrypt.stdin),
      limited(encrypt.stdout, 128 * 1024 * 1024),
    ]);
    if (dumpExit[0] !== 0 || ageExit[0] !== 0 || !data.length || stop.aborted)
      throw new Error("Export failed");
    return {
      data,
      metadata: {
        digest: sha(data),
        bytes: data.length,
        snapshotAt: info.started as Date,
        extensions: info.extensions as string[],
        postgresVersion: String(info.major),
        schemaDigest: sha(JSON.stringify(schema.rows)),
      },
    };
  } finally {
    abort.abort();
    await client.end();
  }
}
