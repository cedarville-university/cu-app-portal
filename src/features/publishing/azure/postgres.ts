import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { Client } from "pg";
import { loadDatabaseProvisioningConfig } from "./config";
import type { AppSecretStoreDeps } from "./managed-secrets";

export type DatabaseTarget = { appId: string; resourceGroup: string; server: string; database: string };
type Authorize = () => Promise<void>;
type Vault = ReturnType<AppSecretStoreDeps["createKeyVaultClient"]>;

export function databaseIdentity({ appId, resourceGroup, server, database }: DatabaseTarget) {
  if (!appId || !resourceGroup || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(server) || !/^db_[a-z0-9_]{1,60}$/.test(database))
    throw Error("Invalid managed database target");
  const id = createHash("sha256").update(JSON.stringify([appId, resourceGroup, server, database])).digest("hex");
  return { login: "cu_app_" + id.slice(0, 32), marker: "cu-launch:" + id };
}

function client(target: DatabaseTarget, database: string, credentials = loadDatabaseProvisioningConfig(target.server)) {
  return new Client({
    ...credentials, database, host: target.server + ".postgres.database.azure.com",
    ssl: { rejectUnauthorized: true }, options: "-c search_path=pg_catalog",
    connectionTimeoutMillis: 12000, lock_timeout: 5000, statement_timeout: 30000,
  });
}

// The publisher never changes other databases' permissions. PUBLIC includes
// newly created logins, so a grant on even one peer would defeat isolation.
const databases = `FROM pg_database d WHERE d.datallowconn AND NOT d.datistemplate
  AND d.datname NOT IN ('azure_sys','azure_maintenance')`;

export async function createClosedDatabase(db: Client, target: DatabaseTarget, checkpoint: Authorize, authorize?: Authorize) {
  const { marker } = databaseIdentity(target);
  const name = target.database;
  const { rows: [policy] } = await db.query(`SELECT current_database()='postgres'
    AND NOT EXISTS (SELECT 1 ${databases} AND EXISTS (
      SELECT FROM aclexplode(coalesce(datacl,acldefault('d',datdba)))
      WHERE grantee=0 AND privilege_type='CONNECT')) AS ready`);
  if (!policy.ready) throw Error("Server CONNECT policy requires review");
  await authorize?.();
  // CREATE DATABASE cannot run in a transaction. Never open the database
  // before the binding is durable and the removal of PUBLIC access commits.
  await db.query(`CREATE DATABASE ${name} WITH TEMPLATE template0 ENCODING 'UTF8'
    LOCALE 'en_US.UTF-8' ALLOW_CONNECTIONS false`);
  await checkpoint();
  await authorize?.();
  await db.query("BEGIN");
  try {
    await db.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
    await db.query(`COMMENT ON DATABASE ${name} IS '${marker}'`);
    await db.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`);
    await authorize?.();
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function createDatabase(target: DatabaseTarget, checkpoint: Authorize, authorize?: Authorize) {
  databaseIdentity(target);
  const db = client(target, "postgres");
  try {
    await db.connect();
    await createClosedDatabase(db, target, checkpoint, authorize);
  } catch {
    throw Error("Database creation stopped. Check server CONNECT permissions and the saved database binding.");
  } finally {
    await db.end();
  }
}

// PostgreSQL role DDL cannot bind a password parameter. Send only a
// SCRAM-SHA-256 verifier, never a usable password in the SQL statement.
function passwordVerifier(password: string) {
  const salt = randomBytes(16);
  const iterations = 32768;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const client = createHmac("sha256", salted).update("Client Key").digest();
  const stored = createHash("sha256").update(client).digest("base64");
  const server = createHmac("sha256", salted).update("Server Key").digest("base64");
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${stored}:${server}`;
}

// The database marker distinguishes interrupted first publishes from existing
// apps. A repair may reuse a login, but cannot enroll a legacy app or rotate it.
export async function ensureDatabaseLogin(db: Client, target: DatabaseTarget, vault: Vault, authorize?: Authorize) {
  const { login, marker } = databaseIdentity(target);
  const url = (password: string) =>
    `postgresql://${login}:${password}@${target.server}.postgres.database.azure.com:5432/${target.database}?sslmode=require`;
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL search_path=pg_catalog");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('cu-launch:login',0))");
    const { rows: [binding] } = await db.query(`SELECT shobj_description(oid,'pg_database') AS marker,
      datdba=current_user::regrole AS owned, EXISTS(SELECT FROM pg_roles WHERE rolname=$2) AS existing,
      EXISTS(SELECT FROM aclexplode(coalesce(datacl,acldefault('d',datdba)))
        WHERE grantee=0 AND privilege_type='CONNECT') AS open
      FROM pg_database WHERE datname=current_database() AND datname=$1`, [target.database, login]);
    if (!binding?.owned) throw Error("Unexpected database owner");
    if (!binding.marker && !binding.existing) {
      await db.query("ROLLBACK");
      return null;
    }
    if (binding.open || binding.marker !== marker) throw Error("Database binding mismatch");

    let password: string;
    if (!binding.existing) {
      await authorize?.();
      password = randomBytes(32).toString("hex") + "Az!";
      await db.query(`CREATE ROLE ${login} LOGIN NOINHERIT PASSWORD '${passwordVerifier(password)}'`);
      await db.query(`COMMENT ON ROLE ${login} IS '${marker}'`);
      // The publisher needs access to grant backup readers SELECT on app-owned tables.
      await db.query(`GRANT ${login} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`);
      await db.query(`GRANT CONNECT ON DATABASE ${target.database} TO ${login}`);
      await db.query("REVOKE ALL ON SCHEMA public FROM PUBLIC");
      await db.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${login}`);
    } else {
      const saved = await vault.readDatabaseUrl();
      const match = saved.match(/:([a-f0-9]{64}Az!)@/);
      if (!match || saved !== url(match[1])) throw Error("Invalid app database credential");
      password = match[1];
    }
    const { rows: [role] } = await db.query(`SELECT shobj_description(r.oid,'pg_authid')=$2
      AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
      AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid OR (roleid=r.oid AND member<>current_user::regrole))
      AND NOT EXISTS (SELECT 1 ${databases} AND d.datname<>current_database()
        AND has_database_privilege(r.oid,d.oid,'CONNECT'))
      AND NOT EXISTS (SELECT FROM pg_database WHERE datdba=r.oid)
      AND NOT EXISTS (SELECT FROM pg_roles peer WHERE peer.rolname ~ '^cu_app_[a-f0-9]{32}$'
        AND peer.oid<>r.oid AND has_database_privilege(peer.oid,current_database(),'CONNECT'))
      AND has_database_privilege(r.oid,current_database(),'CONNECT')
      AND has_schema_privilege(r.oid,'public','USAGE') AND has_schema_privilege(r.oid,'public','CREATE')
      AND pg_has_role(r.oid,'USAGE') AS safe FROM pg_roles r WHERE rolname=$1`, [login, marker]);
    if (!role?.safe) throw Error("Unsafe database grants");
    if (!binding.existing) {
      // A failed vault write rolls back the new login. An interrupted commit
      // leaves either an unusable secret or a matching pair for the next retry.
      await authorize?.();
      await vault.setSecret({ name: "CU-LAUNCH-DATABASE-URL", value: url(password) });
      await authorize?.();
    }
    await db.query("COMMIT");
    return { user: login, password };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

// Only retry Azure's initial database visibility delay. Never replay SQL or vault writes.
async function connectDatabase(target: DatabaseTarget, authorize?: Authorize) {
  for (const delay of [0, 1000, 2000, 4000, 8000, 10000, 10000, 10000]) {
    if (delay) {
      await new Promise(resolve => setTimeout(resolve, delay));
      await authorize?.();
    }
    const db = client(target, target.database);
    try {
      await db.connect();
      return db;
    } catch (error) {
      await db.end();
      if ((error as { code?: string }).code !== "3D000") throw error;
    }
  }
  throw Error("Database unavailable");
}

export async function provisionDatabaseLogin(target: DatabaseTarget, vault: Vault, authorize?: Authorize) {
  databaseIdentity(target);
  try {
    const db = await connectDatabase(target, authorize);
    const credentials = await ensureDatabaseLogin(db, target, vault, authorize).finally(() => db.end());
    if (!credentials) return "legacy" as const;

    const probe = client(target, target.database, credentials);
    try {
      await probe.connect();
      const { rows: [identity] } = await probe.query("SELECT current_user AS login, current_database() AS db");
      if (identity.login !== credentials.user || identity.db !== target.database) throw Error("Unexpected login");
    } finally {
      await probe.end();
    }
    return "isolated" as const;
  } catch {
    // Never copy SQL, secret values or driver errors to durable diagnostics.
    throw Error("Check the app database binding, credential and connection permissions.");
  }
}
