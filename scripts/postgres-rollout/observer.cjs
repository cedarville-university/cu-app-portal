// The job receives only a server-side password reference. Log flags, never SQL text.
const { Client } = require("pg");
const { createHash } = require("node:crypto");
const { appId, resourceGroup, server, database } = plan.target;
const login =
  "cu_app_" +
  createHash("sha256")
    .update(JSON.stringify([appId, resourceGroup, server, database]))
    .digest("hex")
    .slice(0, 32);
let seq = 0;
const emit = (k, v) => console.log(tag + " " + JSON.stringify([++seq, k, v]));
async function watch() {
  emit("plan", planHash);
  const db = new Client({
    host: server + ".postgres.database.azure.com",
    database: "postgres",
    user: plan.admin,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 12000,
    options: "-c default_transaction_read_only=on -c search_path=pg_catalog -c statement_timeout=8000",
  });
  await db.connect();
  try {
    const {
      rows: [role],
    } = await db.query(
      "SELECT r.oid FROM pg_roles r,pg_database d WHERE r.rolname=$1 AND d.oid=$2 AND d.datname=$3",
      [login, plan.oid, database],
    );
    if (!role) throw Error();
    emit("monitor", true);
    const start = Date.now();
    while (Date.now() - start < 180000) {
      const { rows } = await db.query(
        `SELECT a.usesysid=$1::oid AS dedicated,s.ssl
       FROM pg_stat_activity a LEFT JOIN pg_stat_ssl s USING(pid)
       WHERE a.datid=$2 AND a.backend_type='client backend' AND a.usesysid IS NOT NULL
       AND a.application_name IS DISTINCT FROM 'cu-launch-db-cutover'`,
        [role.oid, plan.oid],
      );
      if (rows.length) {
        emit("sessions", rows);
        if (!rows.every((r) => r.dedicated && r.ssl)) throw Error();
        emit("complete", "observe");
        return;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    throw Error();
  } finally {
    await db.end();
  }
}
watch().catch(() => {
  emit("stopped", "no verified startup session");
  process.exitCode = 1;
});
