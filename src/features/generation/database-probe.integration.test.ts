// @vitest-environment node
import { randomUUID } from "node:crypto";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "../../../templates/shared/diagnostics/prisma-adapter.mjs";
import { createDatabaseProbeHandler } from "../../../templates/shared/diagnostics/database-probe.mjs";
import { mintDatabaseProbe } from "@/features/app-operations/probe-auth";
import { createRequire } from "node:module";
import type { Server } from "node:http";
import { registerDatabaseProbe } from "../../../templates/shared/diagnostics/express-adapter.mjs";
const url = process.env.CU_LAUNCH_PROBE_TEST_DATABASE_URL;
const capability = { protocol: "v1", path: "/api/cu-launch/diagnostics/database", syntheticPersistence: true };
describe.skipIf(!url)("runtime probe with isolated PostgreSQL", () => {
  let db: PrismaClient;
  beforeAll(async () => {
    const target = new URL(url!);
    if (!["127.0.0.1", "localhost"].includes(target.hostname) || target.pathname !== "/cu_launch_probe_test") throw new Error("Use only the disposable local probe database.");
    db = new PrismaClient({ datasources: { db: { url } } });
    const sql = await readFile("templates/shared/diagnostics/migration.sql", "utf8");
    await db.$executeRawUnsafe("DROP TABLE IF EXISTS cu_launch_diagnostics");
    for (const statement of sql.split(";").filter(x => x.trim())) await db.$executeRawUnsafe(statement);
  });
  afterAll(async () => { await db?.$disconnect(); });
  it("commits, reads on a new connection and removes its synthetic row", async () => {
    const probe = mintDatabaseProbe("app", "SYNTHETIC_PERSISTENCE");
    const handler = createDatabaseProbeHandler({ connect, capability, env: { NODE_ENV: "test", CU_LAUNCH_APP_ID: "app", DATABASE_URL: url }, fetch: async () => Response.json(probe.body) });
    const result = await handler(new Request("https://app.azurewebsites.net/api/cu-launch/diagnostics/database", { method: "POST", headers: { "Content-Type": "application/json", "x-cu-launch-capability": probe.capability }, body: JSON.stringify(probe.body) }));
    expect(await result.json()).toMatchObject({ connectivity: "PASSED", write: "PASSED", independentRead: "PASSED", cleanup: "PASSED" });
    expect(await db.$queryRaw`SELECT * FROM cu_launch_diagnostics`).toEqual([]);
  });
  it("makes a committed write visible outside the writing adapter", async () => {
    const id = randomUUID(), value = "a".repeat(64);
    const writer = await connect(url!);
    await writer.query("INSERT", [id, value]); await writer.close();
    expect(await db.$queryRaw`SELECT value FROM cu_launch_diagnostics WHERE operation_id = ${id}::uuid`).toEqual([{ value }]);
    const cleanup = await connect(url!); await cleanup.query("DELETE", [id]); await cleanup.close();
  });
  it("runs the Express adapter with the same SQL contract before browser authentication", async () => {
    const express = createRequire(import.meta.url)("express");
    const app = express(); app.use(express.json({ limit: "2kb" }));
    const probe = mintDatabaseProbe("app", "SYNTHETIC_PERSISTENCE");
    const directory = await mkdtemp(path.join(tmpdir(), "cu-probe-express-"));
    const manifestPath = path.join(directory, "deployment-manifest.json");
    await writeFile(manifestPath, JSON.stringify({ diagnostics: { database: capability } }));
    registerDatabaseProbe(app, connect, { NODE_ENV: "test", CU_LAUNCH_APP_ID: "app", DATABASE_URL: url }, async () => Response.json(probe.body), manifestPath);
    app.use((_req: unknown, res: { redirect(url: string): void }) => res.redirect("/login"));
    const server: Server = await new Promise(resolve => { const running = app.listen(0, "127.0.0.1", () => resolve(running)); });
    try {
      const address = server.address(); if (!address || typeof address === "string") throw new Error("No test address");
      const endpoint = `http://127.0.0.1:${address.port}/api/cu-launch/diagnostics/database`;
      expect((await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(probe.body) })).status).toBe(403);
      const result = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", "x-cu-launch-capability": probe.capability }, body: JSON.stringify(probe.body) });
      expect(await result.json()).toMatchObject({ write: "PASSED", independentRead: "PASSED", cleanup: "PASSED" });
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); await rm(directory, { recursive: true, force: true }); }
  });
});
