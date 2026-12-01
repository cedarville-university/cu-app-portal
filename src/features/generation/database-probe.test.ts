// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createDatabaseProbeHandler } from "../../../templates/shared/diagnostics/database-probe.mjs";
import { mintDatabaseProbe } from "@/features/app-operations/probe-auth";
import { buildSourceSnapshot } from "./build-source-snapshot";
function fixture(mode: "CONNECTIVITY" | "SYNTHETIC_PERSISTENCE" = "CONNECTIVITY") {
  const probe = mintDatabaseProbe("app", mode); const events: string[] = []; const values = new Map(); let count = 0;
  const connect = vi.fn(async () => { const id = ++count; events.push(`open:${id}`); return {
    query: vi.fn(async (command, args) => { events.push(`${command}:${id}`); if (command === "INSERT") values.set(args[0], args[1]); if (command === "READ") return [{ value: values.get(args[0]) }]; if (command === "DELETE") values.delete(args[0]); return [{ ok: 1 }]; }),
    close: vi.fn(async () => { events.push(`close:${id}`); }),
  }; });
  const fetch = vi.fn(async () => Response.json(probe.body));
  const request = () => new Request("https://app.azurewebsites.net/api/cu-launch/diagnostics/database", { method: "POST", headers: { "Content-Type": "application/json", "x-cu-launch-capability": probe.capability }, body: JSON.stringify(probe.body) });
  return { probe, events, values, connect, fetch, request, capability: { protocol: "v1", path: "/api/cu-launch/diagnostics/database", syntheticPersistence: true }, env: { NODE_ENV: "test" as const, CU_LAUNCH_APP_ID: "app", DATABASE_URL: "postgresql://private" } };
}
describe("generated runtime database probe", () => {
  it("enforces the bundled artifact's synthetic opt-out before SQL despite an older portal opt-in", async () => {
    const f = fixture("SYNTHETIC_PERSISTENCE"); f.capability.syntheticPersistence = false;
    expect((await createDatabaseProbeHandler(f)(f.request())).status).toBe(409);
    expect(f.connect).not.toHaveBeenCalled();
  });
  it("generates a typed Next.js route and declarations for shared adapters", async () => {
    const files = await buildSourceSnapshot({ templateSlug: "web-app", appName: "Typed probe", description: "Build regression", hostingTarget: "Azure App Service", databaseProvider: "postgresql", entraLogin: false, publicAcknowledgement: true });
    expect(files["src/app/api/cu-launch/diagnostics/database/route.ts"]).toContain("createDatabaseProbeHandler");
    expect(files["src/lib/cu-launch-diagnostics.d.mts"]).toContain("Promise<Response>");
    expect(files["src/app/api/cu-launch/diagnostics/database/route.js"]).toBeUndefined();
  });
  it("authenticates before SELECT 1 and connectivity never writes", async () => {
    const f = fixture(); const handler = createDatabaseProbeHandler(f);
    const result = await handler(f.request()); const body = await result.json();
    expect(body).toMatchObject({ connectivity: "PASSED", write: "NOT_REQUESTED", independentRead: "NOT_REQUESTED", cleanup: "NOT_REQUESTED", applicationWorkflows: "UNVERIFIED" });
    expect(f.events).toEqual(["open:1", "PING:1", "close:1"]);
    expect(f.fetch.mock.invocationCallOrder[0]).toBeLessThan(f.connect.mock.invocationCallOrder[0]);
  });
  it.each(["missing-auth", "denied", "cross-app", "redirect"])("rejects %s before SQL", async reason => {
    const f = fixture(); const req = f.request();
    if (reason === "missing-auth") req.headers.delete("x-cu-launch-capability");
    if (reason === "denied") f.fetch.mockResolvedValue(new Response(null, { status: 403 }));
    if (reason === "cross-app") f.env.CU_LAUNCH_APP_ID = "other";
    if (reason === "redirect") f.fetch.mockResolvedValue(new Response(null, { status: 302 }));
    expect((await createDatabaseProbeHandler(f)(req)).status).toBe(403);
    expect(f.connect).not.toHaveBeenCalled();
  });
  it("commits/releases insert before independent read and deletes just its row", async () => {
    const f = fixture("SYNTHETIC_PERSISTENCE"); const body = await (await createDatabaseProbeHandler(f)(f.request())).json();
    expect(body).toMatchObject({ write: "PASSED", independentRead: "PASSED", cleanup: "PASSED", applicationWorkflows: "UNVERIFIED" });
    expect(f.events).toEqual(["open:1", "PING:1", "close:1", "open:2", "INSERT:2", "close:2", "open:3", "READ:3", "close:3", "open:4", "DELETE:4", "close:4"]);
    expect(f.values.size).toBe(0);
  });
  it.each(["missing-settings", "unresolved-vault", "connection-failure", "missing-table", "write-denied", "cleanup-failure"])("returns safe separate statuses for %s", async reason => {
    const f = fixture("SYNTHETIC_PERSISTENCE");
    if (reason === "missing-settings") f.env.DATABASE_URL = "";
    if (reason === "unresolved-vault") f.env.DATABASE_URL = "@Microsoft.KeyVault(SecretUri=private)";
    if (reason === "connection-failure") f.connect.mockRejectedValue(new Error("secret db response"));
    if (["missing-table", "write-denied", "cleanup-failure"].includes(reason)) {
      const connect = f.connect.getMockImplementation()!;
      f.connect.mockImplementation(async () => { const c = await connect(); const query = c.query.getMockImplementation()!;
        c.query.mockImplementation(async (command, args) => {
          if (command === (reason === "cleanup-failure" ? "DELETE" : "INSERT")) throw Object.assign(new Error("secret raw sql"), { code: reason === "missing-table" ? "42P01" : "42501" });
          return query(command, args);
        }); return c; });
    }
    const body = await (await createDatabaseProbeHandler(f)(f.request())).json();
    if (reason === "missing-table") expect(body.write).toBe("MIGRATION_REQUIRED");
    if (reason === "write-denied") expect(body.write).toBe("WRITE_DENIED");
    if (reason === "cleanup-failure") expect(body).toMatchObject({ write: "PASSED", independentRead: "PASSED", cleanup: "FAILED" });
    expect(JSON.stringify(body)).not.toMatch(/secret|private|KeyVault|sql/);
  });
});
