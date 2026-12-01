import { createDatabaseProbeHandler } from "./database-probe.mjs";
import { readFileSync } from "node:fs";

// Register this exact route before browser-session middleware. It authenticates
// itself with CU Launch before SQL. Reuse the application's reviewed DB adapter.
export function registerDatabaseProbe(app, connect, env = process.env, fetchImpl = fetch, manifestPath = "app-portal/deployment-manifest.json") {
  // Read only the local artifact; never trust the portal's older manifest for write opt-in.
  let capability = null;
  try { capability = JSON.parse(readFileSync(manifestPath, "utf8")).diagnostics?.database; } catch { /* Unsupported. */ }
  const handle = createDatabaseProbeHandler({ connect, capability, env, fetch: fetchImpl });
  app.post("/api/cu-launch/diagnostics/database", async (req, res) => {
    try {
      let raw;
      if (req.body !== undefined) raw = Buffer.from(JSON.stringify(req.body));
      else {
        const chunks = []; let size = 0;
        const timer = setTimeout(() => req.destroy(), 5000);
        try { for await (const chunk of req) { size += chunk.length; if (size > 2048) throw new Error("Denied"); chunks.push(chunk); } }
        finally { clearTimeout(timer); }
        raw = Buffer.concat(chunks);
      }
      if (raw.length > 2048) throw new Error("Denied");
      const request = new Request("https://managed-app.invalid/api/cu-launch/diagnostics/database", { method: "POST", headers: {
        "Content-Type": req.headers["content-type"] ?? "", "x-cu-launch-capability": req.headers["x-cu-launch-capability"] ?? "",
      }, body: raw });
      const response = await handle(request);
      res.status(response.status).set("Content-Type", "application/json").set("Cache-Control", "no-store").send(await response.text());
    } catch { res.status(403).json({ error: "Denied" }); }
  });
}
