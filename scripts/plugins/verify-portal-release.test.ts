// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { verifyPublishedInstructions, catalogDigest, readMcpCatalog, verifyPortalRelease, readLocalReleaseSnapshot } from "./verify-portal-release.mjs";

const tool = { name: "get_app", description: "Recorded app state", inputSchema: { type: "object", properties: { appId: { type: "string" } }, required: ["appId"] }, annotations: { readOnlyHint: true } };
const serverInfo = { name: "cedarville-app-portal", version: "1.5.0" };
function response(result: unknown) { return Response.json({ jsonrpc: "2.0", id: "check", result }); }
const discovery = { supportedVersions: ["2026-07-28"], _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } };

describe("portal release catalog verification", () => {
  it("never sends the delegated token to an unapproved HTTPS MCP destination", async () => {
    const fetchImpl = vi.fn().mockImplementation(async (_url, init) =>
      JSON.parse(init.body).method === "server/discover" ? response(discovery) : response({ tools: [tool] }));
    await expect(readMcpCatalog({ url: "https://unapproved.example/api/mcp", token: "never-leave-approved-origin", fetchImpl }))
      .rejects.toThrow(/approved|destination|endpoint/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("rejects credential arguments at the CLI without echoing their values", () => {
    const result = spawnSync(process.execPath, [resolve("scripts/plugins/verify-portal-release.mjs"), "--token", "do-not-echo-this-value"], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("INVALID_INPUT");
    expect(result.stderr + result.stdout).not.toContain("do-not-echo-this-value");
  });
  it("ignores object/tool ordering but detects changed schemas, descriptions and risk annotations", () => {
    const second = { name: "list_my_apps", inputSchema: { type: "object" } };
    const digest = catalogDigest([tool, second]);
    expect(catalogDigest([second, { ...tool, inputSchema: { required: ["appId"], properties: { appId: { type: "string" } }, type: "object" } }])).toBe(digest);
    for (const change of [{ description: "Live state" }, { inputSchema: { type: "string" } }, { annotations: { readOnlyHint: false } }]) {
      expect(catalogDigest([{ ...tool, ...change }, second])).not.toBe(digest);
    }
    expect(() => catalogDigest([tool, tool])).toThrow(/catalog/i);
  });

  it("follows all discovery pages using the same approved endpoint and private token", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(discovery))
      .mockResolvedValueOnce(response({ tools: [tool], nextCursor: "page2" }))
      .mockResolvedValueOnce(response({ tools: [{ name: "list_my_apps", inputSchema: { type: "object" } }] }));
    const catalog = await readMcpCatalog({ url: "https://launch.cedarville.edu/api/mcp", token: "synthetic-private-token", fetchImpl });
    expect(catalog.tools.map((item: { name: string }) => item.name)).toEqual(["get_app", "list_my_apps"]);
    expect(catalog.serverInfo).toEqual(serverInfo);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(Array(3).fill("https://launch.cedarville.edu/api/mcp"));
    expect(JSON.parse(fetchImpl.mock.calls[2][1].body).params.cursor).toBe("page2");
    expect(fetchImpl.mock.calls[0][1].redirect).toBe("manual");
    expect(new Headers(fetchImpl.mock.calls[0][1].headers).get("Authorization")).toBe("Bearer synthetic-private-token");
    expect(JSON.stringify(catalog)).not.toContain("synthetic-private-token");
  });

  it.each(["http://portal.example.edu/api/mcp", "https://user:password@portal.example.edu/api/mcp", "https://launch.cedarville.edu/api/mcp?token=secret", "https://portal.example.edu/other"])("refuses unsafe endpoint %s before sending credentials", async url => {
    const fetchImpl = vi.fn();
    await expect(readMcpCatalog({ url, token: "token", fetchImpl })).rejects.toThrow(/endpoint/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects redirects and provider errors without echoing bodies or credentials", async () => {
    const options = { url: "https://launch.cedarville.edu/api/mcp", token: "never-echo" };
    for (const status of [302, 401, 403, 500]) {
      const fetchImpl = vi.fn().mockResolvedValue(new Response("never-echo secret=provider", { status }));
      await expect(readMcpCatalog({ ...options, fetchImpl })).rejects.toSatisfy((error: unknown) => error instanceof Error && !error.message.includes("never-echo") && !error.message.includes("provider"));
    }
  });

  it("rejects repeated cursors, malformed catalogs and unexpected protocol versions", async () => {
    const options = { url: "https://launch.cedarville.edu/api/mcp", token: "token" };
    await expect(readMcpCatalog({ ...options, fetchImpl: vi.fn().mockResolvedValue(response({ supportedVersions: ["old"] })) })).rejects.toThrow(/protocol/i);
    const fetchImpl = vi.fn().mockResolvedValueOnce(response(discovery)).mockImplementation(async () => response({ tools: [tool], nextCursor: "same" }));
    await expect(readMcpCatalog({ ...options, fetchImpl })).rejects.toThrow(/catalog/i);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await expect(readMcpCatalog({ ...options, fetchImpl: vi.fn().mockResolvedValueOnce(response(discovery)).mockResolvedValue(response({ tools: "invalid" })) })).rejects.toThrow(/catalog/i);
  });

  it("separates backend validation from plugin visibility evidence", () => {
    const snapshot = { serverInfo, tools: [tool] };
    const result = verifyPortalRelease({ expected: snapshot, deployed: snapshot, pluginVersion: "test", catalogRevision: "test" });
    expect(result).toMatchObject({ backendVerified: true, pluginHostVerified: false, toolCount: 1 });
    expect(() => verifyPortalRelease({ expected: snapshot, deployed: { ...snapshot, tools: [] } })).toThrow(/catalog/i);
    expect(() => verifyPortalRelease({ expected: snapshot, deployed: { ...snapshot, serverInfo: { ...serverInfo, version: "old" } } })).toThrow(/version/i);
  });

  it("rejects stale instructions even if tool names and the plugin version match", async () => {
    const { readFile } = await import("node:fs/promises");
    const read = (path: string) => readFile(resolve("plugins/cedarville-app-portal", path), "utf8");
    const manifest = JSON.parse(await read(".codex-plugin/plugin.json"));
    const files = Object.fromEntries(await Promise.all([
      "skills/cedarville-app-portal-workspace/SKILL.md",
      "skills/cedarville-app-portal-workspace/references/mcp-server-plugin-creator.md",
      "skills/cu-launch-security-remediation/SKILL.md",
      "skills/cu-launch-utilities/SKILL.md",
    ].map(async path => [path, await read(path)])));
    await expect(verifyPublishedInstructions(files, manifest.version)).resolves.toMatchObject({ verified: true });
    files["skills/cedarville-app-portal-workspace/SKILL.md"] = "old instructions";
    await expect(verifyPublishedInstructions(files, manifest.version)).rejects.toThrow(/instructions/);
  });

  it("reads the actual local protocol catalog and checks packaged/operator tool coverage", async () => {
    const snapshot = await readLocalReleaseSnapshot();
    expect(snapshot.tools.some((item: { name: string }) => item.name === "refresh_app_status")).toBe(true);
    expect(snapshot.tools.some((item: { name: string }) => item.name === "get_app_security_review")).toBe(true);
    expect(snapshot.tools.some((item: { name: string }) => item.name === "set_app_security_finding_reviewed")).toBe(true);
    for (const name of ["request_app_database_backup", "list_app_database_backups", "set_app_database_backup_schedule", "get_app_database_backup_download"]) {
      expect(snapshot.tools.some((item: { name: string }) => item.name === name)).toBe(true);
    }
    expect(snapshot).toMatchObject({ serverInfo: { name: "cedarville-app-portal", version: "1.13.1" }, catalogRevision: "2026-12-23.automatic-backups" });
    expect(catalogDigest(snapshot.tools)).toMatch(/^[a-f0-9]{64}$/);
  });
});
