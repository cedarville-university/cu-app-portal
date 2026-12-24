// @vitest-environment node
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { grantReadAccess } from "@/features/database-backups/provision";
import { exportArchive } from "@/features/database-backups/export";
import { createClosedDatabase, databaseIdentity, ensureDatabaseLogin } from "./postgres";

const socket = process.env.ISOLATION_TEST_SOCKET;
const a = { server: "fixture", resourceGroup: "group", appId: "first", database: "db_first" };
const b = { ...a, appId: "second", database: "db_second" };

function vault() {
  let url = "";
  return {
    setSecret: vi.fn(async ({ name, value }: { name: string; value: string }) => {
      expect(name).toBe("CU-LAUNCH-DATABASE-URL");
      url = value;
    }),
    readDatabaseUrl: vi.fn(async () => url),
  };
}

it.runIf(socket)("uses one login for Prisma and runtime while isolating other databases", async () => {
  if (!socket || !/^\/tmp\/launch-isolation\.[a-zA-Z0-9]{8}$/.test(socket)) throw Error("Unsafe test socket");
  const clients: Client[] = [];
  async function connect(database: string, user = "publisher", password?: string) {
    const db = new Client({ host: socket, port: 5432, database, user, password, ssl: false });
    clients.push(db);
    await db.connect();
    return db;
  }
  const first = vault();
  const second = vault();
  try {
    const root = await connect("postgres", "fixture");
    await root.query("CREATE ROLE publisher LOGIN CREATEROLE CREATEDB NOSUPERUSER");
    const maintenance = await connect("postgres");
    const checkpoint = vi.fn(async () => {});
    await expect(createClosedDatabase(maintenance, a, checkpoint)).rejects.toThrow(/CONNECT/);
    expect(checkpoint).not.toHaveBeenCalled();
    await root.query("GRANT CONNECT ON DATABASE postgres TO publisher; REVOKE CONNECT ON DATABASE postgres FROM PUBLIC");
    await createClosedDatabase(maintenance, a, checkpoint);
    const one = await connect(a.database);
    first.setSecret.mockRejectedValueOnce(Error("vault offline"));
    await expect(ensureDatabaseLogin(one, a, first)).rejects.toThrow("vault offline");
    expect((await one.query("SELECT FROM pg_roles WHERE rolname=$1", [databaseIdentity(a).login])).rowCount).toBe(0);
    const alice = (await ensureDatabaseLogin(one, a, first))!;
    const app = await connect(a.database, alice.user, alice.password);

    await createClosedDatabase(maintenance, b, async () => {
      await expect(connect(b.database, alice.user, alice.password)).rejects.toMatchObject({ code: "55000" });
    });
    const two = await connect(b.database);
    const bob = (await ensureDatabaseLogin(two, b, second))!;
    expect(alice.user).not.toBe(bob.user);
    expect(alice.password === bob.password).toBe(false);
    await expect(connect(b.database, alice.user, alice.password)).rejects.toMatchObject({ code: "42501" });
    await expect(connect(a.database, bob.user, bob.password)).rejects.toMatchObject({ code: "42501" });
    await expect(connect("postgres", alice.user, alice.password)).rejects.toMatchObject({ code: "42501" });
    await expect(app.query("CREATE ROLE other")).rejects.toMatchObject({ code: "42501" });
    await expect(app.query("SET ROLE publisher")).rejects.toMatchObject({ code: "42501" });

    // First startup and restart using the exact same login and generated migrations.
    for (let n = 0; n < 2; n++) {
      execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], {
        cwd: join(socket, "prisma7"), timeout: 30000,
        env: { NODE_ENV: "test", PATH: process.env.PATH, CHECKPOINT_DISABLE: "1",
          DATABASE_URL: `postgresql://${alice.user}:${alice.password}@localhost:5432/${a.database}?host=${socket}` },
      });
    }
    expect((await app.query("SELECT FROM _prisma_migrations WHERE finished_at IS NOT NULL")).rowCount).toBe(2);
    await app.query(`INSERT INTO "AppSetting" ("key","value") VALUES ('test','ok')`);
    expect((await app.query('SELECT value FROM "AppSetting"')).rows).toEqual([{ value: "ok" }]);
    expect((await ensureDatabaseLogin(one, a, first))?.user).toBe(alice.user);
    expect(first.setSecret).toHaveBeenCalledTimes(2);
    first.readDatabaseUrl.mockResolvedValueOnce(await second.readDatabaseUrl());
    await expect(ensureDatabaseLogin(one, a, first)).rejects.toThrow(/credential/);
    await expect(ensureDatabaseLogin(one, { ...a, appId: "foreign" }, first)).rejects.toThrow(/mismatch/);
    await root.query(`GRANT CONNECT ON DATABASE db_second TO ${alice.user}`);
    await expect(ensureDatabaseLogin(one, a, first)).rejects.toThrow(/Unsafe/);
    await root.query(`REVOKE CONNECT ON DATABASE db_second FROM ${alice.user}`);

    const binding = databaseIdentity(a).marker.slice("cu-launch:".length);
    const reader = "backup_" + binding.slice(0, 32);
    await grantReadAccess(one, reader, binding);
    const password = randomBytes(32).toString("hex");
    await one.query(`ALTER ROLE ${reader} LOGIN PASSWORD '${password}'`);
    const read = await connect(a.database, reader, password);
    await read.query("SET default_transaction_read_only=off");
    await expect(read.query('DELETE FROM "AppSetting"')).rejects.toMatchObject({ code: "42501" });
    const file = join(socket, "identity");
    execFileSync("age-keygen", ["-pq=false", "-o", file], { stdio: "ignore" });
    const recipient = execFileSync("age-keygen", ["-y", file], { encoding: "utf8" }).trim();
    const archive = await exportArchive({ database: a.database, host: socket, user: reader, password, recipient }, new AbortController().signal);
    expect(archive.data.length).toBeGreaterThan(100);

    const interrupted = { ...a, database: "db_interrupted" };
    await expect(createClosedDatabase(maintenance, interrupted, async () => {
      throw Error("lost checkpoint");
    })).rejects.toThrow("lost checkpoint");
    await expect(connect(interrupted.database, alice.user, alice.password)).rejects.toMatchObject({ code: "55000" });

    await root.query("CREATE DATABASE db_legacy OWNER publisher");
    await expect(ensureDatabaseLogin(one, a, first)).rejects.toThrow(/Unsafe/);
    const legacy = await connect("db_legacy");
    const old = vault();
    expect(await ensureDatabaseLogin(legacy, { ...a, database: "db_legacy" }, old)).toBeNull();
    expect(old.readDatabaseUrl).not.toHaveBeenCalled();
    expect(old.setSecret).not.toHaveBeenCalled();
  } finally {
    await Promise.allSettled(clients.map(db => db.end()));
  }
}, 90000);
