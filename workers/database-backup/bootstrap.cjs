// Manual Azure job. The publisher's existing portal connection stays in Key Vault.
const { Client } = require("pg");
const { ManagedIdentityCredential } = require("@azure/identity");
const { randomBytes } = require("node:crypto");
const env = process.env;
let step = "connect";
async function bootstrap() {
  const url = new URL(env.DATABASE_URL);
  if (!url.hostname.endsWith(".postgres.database.azure.com")) throw Error();
  url.searchParams.set("sslmode", "verify-full");
  const db = new Client({
    connectionString: url.href,
    connectionTimeoutMillis: 15000,
  });
  await db.connect();
  try {
    step = "grants";
    await db.query(Buffer.from(env.GRANTS_SQL, "base64").toString("utf8"));
    await db.query("BEGIN");
    step = "login";
    const role = "cu_backup_runner";
    const pw = randomBytes(36).toString("hex") + "Aa!";
    // Fail closed on a pre-existing role. Rotation is a separate controlled change.
    await db.query(
      "CREATE ROLE " +
        role +
        " LOGIN PASSWORD '" +
        pw +
        "' IN ROLE cu_backup_operations",
    );
    url.username = role;
    url.password = pw;
    step = "save";
    const credential = new ManagedIdentityCredential({
      clientId: env.CLIENT_ID,
    });
    const token = await credential.getToken("https://vault.azure.net/.default");
    const response = await fetch(
      "https://" +
        env.VAULT +
        ".vault.azure.net/secrets/backup-portal-url?api-version=7.4",
      {
        method: "PUT",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + token.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ value: url.href }),
      },
    );
    if (!response.ok) {
      step += " HTTP " + response.status;
      throw Error();
    }
    step = "commit";
    await db.query("COMMIT");
    step = "verify";
    const worker = new Client({
      connectionString: url.href,
      connectionTimeoutMillis: 15000,
    });
    await worker.connect();
    try {
      const result = await worker.query(
        'SELECT enabled,(SELECT count(*)::int FROM "PortalAllowedGroup") AS groups FROM "PortalAccessPolicy" WHERE id=\'portal\'',
      );
      console.log(
        "Backup bootstrap verified, policy enabled",
        result.rows[0]?.enabled,
        "group count",
        result.rows[0]?.groups,
      );
    } finally {
      await worker.end();
    }
  } finally {
    await db.end();
  }
}
bootstrap().catch((e) => {
  console.error(
    "Backup bootstrap failed",
    step,
    e.position,
    /^[A-Z0-9]{5}$/.test(e.code) ? e.code : "",
  );
  process.exitCode = 1;
});
