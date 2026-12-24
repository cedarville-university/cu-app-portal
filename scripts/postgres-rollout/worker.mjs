// A single execution uses the reviewed plan injected by prepare.py.
// The deployed bundle supplies the same provisioning functions as new apps.
import { registerHooks } from "node:module";
import { Client } from "pg";
import { ManagedIdentityCredential } from "@azure/identity";
const bundle = "file:///app/dist/main.js";
registerHooks({
  load(u, c, next) {
    const r = next(u, c);
    if (u === bundle)
      return {
        ...r,
        source:
          r.source +
          "\nexport {ensureDatabaseLogin,databaseIdentity,createKeyVaultClient,provisionDatabaseLogin};",
      };
    return r;
  },
});
let seq = 0,
  stage = "bundle";
const emit = (k, v) => console.log(tag + " " + JSON.stringify([++seq, k, v]));
const check = (flag, reason) => {
  if (!flag) throw Object.assign(Error(), { guard: reason });
};
const { target, admin, tables, ledger, enumNames, oid, columnCount, peerCount } = plan;
const vaultUri = "https://" + plan.vault + ".vault.azure.net";
const identity = new ManagedIdentityCredential(plan.clientId);
const tokenProvider = async () => (await identity.getToken("https://vault.azure.net/.default")).token;
const key = "CU-LAUNCH-DATABASE-URL",
  old = "DATABASE-URL";
async function kv(path, method = "GET", body) {
  const r = await fetch(vaultUri + "/secrets/" + path + "?api-version=7.4", {
    method,
    headers: { Authorization: "Bearer " + (await tokenProvider()), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  check(r.ok, "vault-" + r.status);
  return r.json();
}
async function versions(name) {
  const r = await kv(name + "/versions");
  check(!r.nextLink && Array.isArray(r.value), "versions");
  return r.value.map((x) => {
    const id = x.id.split("/").pop();
    check(x.id === vaultUri + "/secrets/" + name + "/" + id && /^[a-f0-9]{32}$/.test(id), "version-id");
    return { id, enabled: x.attributes.enabled, created: x.attributes.created };
  });
}
const host = target.server + ".postgres.database.azure.com",
  database = target.database;
const cfg = {
  host,
  database,
  ssl: { rejectUnauthorized: true },
  connectionTimeoutMillis: 12000,
  lock_timeout: 5000,
  statement_timeout: 20000,
  application_name: "cu-launch-db-cutover",
};
async function main() {
  emit("plan", planHash);
  check(
    process.env.AZURE_PUBLISH_POSTGRES_SERVER === target.server &&
      process.env.AZURE_PUBLISH_POSTGRES_ADMIN_USER === admin,
    "worker-target",
  );
  const { databaseIdentity, ensureDatabaseLogin, createKeyVaultClient, provisionDatabaseLogin } =
    await import(bundle);
  const { login, marker } = databaseIdentity(target),
    reader = "backup_" + marker.slice(10, 42);
  const vault = createKeyVaultClient({ vaultUri, tokenProvider });
  const db = new Client({
    ...cfg,
    user: admin,
    password: process.env.AZURE_PUBLISH_POSTGRES_ADMIN_PASSWORD,
    options:
      "-c search_path=pg_catalog" + (mode === "cut" ? "" : " -c default_transaction_read_only=on"),
  });
  const one = async (q, p = []) => {
    const { rows } = await db.query(q, p);
    check(rows.length === 1, "one");
    return rows[0];
  };
  stage = "connect";
  await db.connect();
  try {
    stage = "scope";
    const scope = await one(
      "SELECT current_database()=$1 AND current_user=session_user AND current_user=$4 AND pg_has_role('pg_read_all_stats','USAGE') AND current_setting('max_connections')::int=$6 AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS ok,oid=$5 AND datdba=current_user::regrole AND datallowconn AS owned,shobj_description(oid,'pg_database') IS NULL AS legacy,shobj_description(oid,'pg_database')=$2 AS marked, EXISTS(SELECT FROM pg_roles WHERE rolname=$3) AS haslogin,(SELECT count(*)::int FROM pg_database d WHERE d.datallowconn AND NOT d.datistemplate AND d.datname NOT IN ('azure_sys','azure_maintenance') AND EXISTS(SELECT FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) WHERE grantee=0 AND privilege_type='CONNECT')) AS open FROM pg_database WHERE datname=current_database()",
      [database, marker, login, admin, oid, plan.maxConnections],
    );
    emit("scope", scope);
    check(scope.ok && scope.owned && !scope.open, "identity");
    const prior = mode === "inspect" || mode === "cut";
    check(prior ? scope.legacy && !scope.haslogin : scope.marked && scope.haslogin, "binding");
    const sessions = () =>
      one(
        "SELECT count(*)::int AS total,count(*) FILTER(WHERE usename=current_user)::int AS publisher,count(*) FILTER(WHERE usename=$1)::int AS dedicated,count(*) FILTER(WHERE usename=$2)::int AS reader FROM pg_stat_activity WHERE datid=$3 AND pid<>pg_backend_pid() AND backend_type='client backend'",
        [login, reader, oid],
      );
    const clients = await sessions();
    emit("sessions", clients);
    stage = "catalog";
    async function structure(owner) {
      const rel = await db.query(
        "SELECT c.relname,pg_get_userbyid(c.relowner)=$1 AS owned, c.relkind='r' AND NOT c.relrowsecurity AND NOT c.relispartition AND NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal) AS plain,has_table_privilege($2::name,c.oid,'SELECT') AND NOT has_table_privilege($2::name,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE') AS backup FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind NOT IN ('i','I') ORDER BY c.relname COLLATE \"C\"",
        [owner, reader],
      );
      const all = rel.rows.every((x) => x.owned && x.plain && x.backup);
      const r = await one(
        "SELECT (SELECT count(*)::int FROM pg_default_acl) AS defaults,(SELECT count(*)::int FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema','public')) AS extra, (SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace) AS routines,(SELECT count(*)::int FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid WHERE c.relnamespace='public'::regnamespace AND c.relkind='r' AND attnum>0 AND NOT attisdropped) AS cols, EXISTS(SELECT FROM pg_roles WHERE rolname=$1 AND shobj_description(oid,'pg_authid')=$2 AND has_schema_privilege(oid,'public','USAGE')) AS reader",
        [reader, marker],
      );
      emit("schema", { ...r, tables: rel.rows.length, all });
      check(
        !r.defaults &&
          !r.extra &&
          !r.routines &&
          r.cols === columnCount &&
          r.reader &&
          all &&
          JSON.stringify(rel.rows.map((x) => x.relname)) === JSON.stringify(tables),
        "structure",
      );
      const hist = await db.query(
        "SELECT migration_name,checksum,finished_at IS NOT NULL AND rolled_back_at IS NULL AS complete FROM public._prisma_migrations ORDER BY migration_name",
      );
      const checks = hist.rows.filter(
        (x) => x.complete && ledger.some(([n, h]) => x.migration_name === n && x.checksum === h),
      );
      emit("ledger", { completed: hist.rowCount, match: checks.length, expected: ledger.length });
      check(
        hist.rowCount === ledger.length &&
          new Set(checks.map((x) => x.migration_name)).size === ledger.length,
        "ledger",
      );
      emit("migrationChecksums", ledger.length);
      const enums = await db.query(
        "SELECT typname,pg_get_userbyid(typowner)=$1 AS owned FROM pg_type WHERE typnamespace='public'::regnamespace AND typtype='e'",
        [owner],
      );
      check(
        enums.rows.every((x) => x.owned) &&
          JSON.stringify(enums.rows.map((x) => x.typname).sort()) === JSON.stringify(enumNames),
        "enums",
      );
    }
    await structure(prior ? admin : login);
    stage = "vault-check";
    const oldList = await versions(old),
      newList = await versions(key);
    const versionHash = (await import("node:crypto"))
      .createHash("sha256")
      .update(JSON.stringify(oldList.map((v) => [v.id, v.created]).sort()))
      .digest("hex");
    emit("versions", {
      versionHash,
      legacy: oldList.length,
      enabled: oldList.filter((x) => x.enabled).length,
      dedicated: newList.length,
      active: newList.filter((x) => x.enabled).length,
    });
    check(
      oldList.length > 0 &&
        (mode === "inspect" ? oldList.every((v) => v.enabled) : versionHash === expected.versionHash) &&
        (prior ? newList.length === 0 : newList.length === 1 && newList[0].enabled),
      "vault-state",
    );

    const publicConnectDatabases = `
  SELECT d.datname FROM pg_database d WHERE d.datallowconn AND NOT d.datistemplate
    AND d.datname NOT IN ('azure_sys','azure_maintenance')
    AND EXISTS(SELECT FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba)))
      WHERE grantee=0 AND privilege_type='CONNECT')`;
    async function catalog(db) {
      const { rows } = await db.query(`
    SELECT d.datname AS database,d.oid,d.datdba AS owner,current_user::regrole::oid AS publisher,
      pg_has_role(d.datdba,'USAGE') AND has_database_privilege(d.oid,'CONNECT WITH GRANT OPTION') AS "canManage",
      d.datname IN (${publicConnectDatabases}) AS "publicConnect",
      has_database_privilege(d.oid,'CONNECT') AS "publisherConnect",
      (SELECT json_agg(json_build_object('grantee',x.grantee::bigint,'role',r.rolname,
        'grantor',x.grantor::bigint,'privilege',x.privilege_type,'grantable',x.is_grantable)
        ORDER BY x.grantee,x.grantor,x.privilege_type)
       FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) x
       LEFT JOIN pg_roles r ON r.oid=x.grantee) AS acl
    FROM pg_database d WHERE d.datallowconn AND NOT d.datistemplate
      AND d.datname NOT IN ('azure_sys','azure_maintenance') ORDER BY d.oid`);
      return rows.map((row) => ({ ...row, acl: row.acl ?? [] }));
    }

    const remaining = (await catalog(db)).filter((d) => d.oid !== oid);
    const peerHash = (await import("node:crypto"))
      .createHash("sha256")
      .update(JSON.stringify(remaining))
      .digest("hex");
    emit("peerAcl", { hash: peerHash, count: remaining.length });
    check(remaining.length === peerCount, "other-count");
    if (mode !== "inspect") check(peerHash === expected.peerHash, "peer-grants");

    if (mode === "cut") {
      stage = "drain";
      check(!clients.total && oldList.every((x) => x.enabled), "not-drained");
      const tx = {
        query: async (sql, ...params) => {
          if (sql === "BEGIN") {
            await db.query("BEGIN");
            await db.query(
              "LOCK TABLE " +
                tables.map((n) => 'public."' + n + '"').join(",") +
                " IN ACCESS EXCLUSIVE MODE NOWAIT",
            );
            check(!(await sessions()).total, "busy");
            check(
              (
                await one(
                  "SELECT shobj_description(oid,'pg_database') IS NULL AND datdba=current_user::regrole AS ok FROM pg_database WHERE oid=$1",
                  [oid],
                )
              ).ok,
              "claimed",
            );
            await structure(admin);
            await db.query("REVOKE ALL ON DATABASE " + database + " FROM PUBLIC");
            await db.query("COMMENT ON DATABASE " + database + " IS '" + marker + "'");
            stage = "create-login";
            return;
          }
          if (sql === "COMMIT") stage = "commit";
          return db.query(sql, ...params);
        },
      };
      const store = {
        setSecret: async (input) => {
          stage = "ownership";
          check(input.name === key, "key");
          for (const n of enumNames) await db.query('ALTER TYPE public."' + n + '" OWNER TO ' + login);
          for (const name of tables)
            await db.query('ALTER TABLE public."' + name + '" OWNER TO ' + login);
          await structure(login);
          check(!(await sessions()).total, "concurrent-access");
          stage = "set-vault";
          check(!(await versions(key)).length, "exists");
          await vault.setSecret(input);
          check((await vault.readDatabaseUrl()) === input.value, "vault-verification");
        },
      };
      const credentials = await ensureDatabaseLogin(tx, target, store);
      check(credentials?.user === login, "login");
      emit("committed", { tables: tables.length, appLogins: 1 });
    }
    if (mode !== "inspect") {
      stage = "rights";
      const p = await one(
        "SELECT count(*)::int AS checked,count(*) FILTER(WHERE d.datname<>current_database() AND has_database_privilege(r.oid,d.oid,'CONNECT'))::int AS other, bool_or(d.datname=current_database() AND has_database_privilege(r.oid,d.oid,'CONNECT')) AS own, bool_and(r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls) AND NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid) AND shobj_description(r.oid,'pg_authid')=$2 AND has_schema_privilege(r.oid,'public','USAGE,CREATE')) AS restricted FROM pg_database d CROSS JOIN pg_roles r WHERE r.rolname=$1 AND d.datallowconn AND NOT d.datistemplate AND d.datname NOT IN ('azure_sys','azure_maintenance')",
        [login, marker],
      );
      emit("rights", p);
      check(p.checked === peerCount + 1 && !p.other && p.own && p.restricted, "isolation");
      stage = "probe";
      const u = new URL(await vault.readDatabaseUrl());
      check(
        u.hostname === host &&
          u.username === login &&
          u.pathname === "/" + database &&
          u.port === "5432" &&
          u.password.length === 67 &&
          u.search === "?sslmode=require",
        "vault-url",
      );
      const cred = { ...cfg, user: login, password: u.password };
      const probe = new Client(cred);
      try {
        await probe.connect();
        const {
          rows: [r],
        } = await probe.query(
          "SELECT current_user=$1 AND current_database()=$2 AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AND has_schema_privilege('public','CREATE') AND (SELECT count(*)=$3 FROM public._prisma_migrations WHERE finished_at IS NOT NULL) AS ok",
          [login, database, ledger.length],
        );
        check(r.ok, "identity");
        if (mode === "cut") {
          stage = "write-test";
          await probe.query("BEGIN");
          try {
            const test = "cu_launch_check_" + crypto.randomUUID();
            await probe.query(
              'INSERT INTO public."AppSetting" (key,value,"createdAt","updatedAt") VALUES ($1,$2,now(),now())',
              [test, "probe"],
            );
            check(
              (
                await probe.query("SELECT FROM public.\"AppSetting\" WHERE key=$1 AND value='probe'", [
                  test,
                ])
              ).rowCount === 1,
              "write",
            );
            await probe.query("CREATE TABLE public.cu_launch_migration_probe (id integer PRIMARY KEY)");
          } finally {
            await probe.query("ROLLBACK");
          }
          emit("rolledBackTest", { ddl: true, writeRead: true });
        }
      } finally {
        await probe.end();
      }
      stage = "deny";
      const peer = new Client({ ...cred, database: "postgres" });
      let code;
      try {
        await peer.connect();
      } catch (e) {
        code = e.code;
      } finally {
        await peer.end();
      }
      check(code === "42501", "postgres-denial");
      emit("authenticated", { own: true, postgresDenied: code });
    }

    if (mode === "retire") {
      stage = "disable";
      check(
        clients.total === clients.dedicated &&
          oldList.every((x) => x.enabled) &&
          newList.length === 1 &&
          newList[0].enabled,
        "legacy-session",
      );
      for (const v of oldList)
        if (v.enabled) await kv(old + "/" + v.id, "PATCH", { attributes: { enabled: false } });
      const closed = await versions(old);
      check(
        closed.length === oldList.length &&
          closed.every((v) => !v.enabled && oldList.some((o) => o.id === v.id)),
        "disable",
      );
      emit("retired", { disabled: closed.length, purged: 0 });
    }

    if (mode === "confirm") {
      check(clients.total === clients.dedicated && oldList.every((x) => !x.enabled), "legacy");
      check((await provisionDatabaseLogin(target, vault)) === "isolated", "reuse");
      emit("repairCheck", "isolated");
    }
  } finally {
    await db.end();
  }
  emit("complete", mode);
}
main().catch((e) => {
  process.exitCode = 1;
  emit("stopped", {
    stage,
    guard: e.guard,
    code: /^[A-Z0-9]{5}$/.test(e.code || "") ? e.code : "failed",
  });
});
