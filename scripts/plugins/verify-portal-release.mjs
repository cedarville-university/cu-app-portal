import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const protocolVersion = "2026-07-28";
// This is the administrator-configured canonical CU Launch MCP resource.
// Changing credential destinations requires a reviewed source release, never
// a CLI argument or a token-bearing redirect.
const approvedMcpEndpoint = "https://launch.cedarville.edu/api/mcp";
const toolNamePattern = /^[A-Za-z0-9_.-]{1,128}$/;

class ReleaseVerificationError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
/** @returns {never} */
function fail(code, message) { throw new ReleaseVerificationError(code, message); }
function isObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }

function canonical(value, key = "") {
  if (Array.isArray(value)) {
    const values = value.map(item => canonical(item));
    return ["required", "enum", "type", "allOf", "anyOf", "oneOf"].includes(key)
      ? values.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : values;
  }
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key], key)]));
  return value;
}

export function catalogDigest(tools) {
  if (!Array.isArray(tools) || tools.length > 1_000) fail("INVALID_CATALOG", "Invalid tool catalog.");
  const names = new Set();
  const normalized = tools.map(tool => {
    if (!isObject(tool) || !toolNamePattern.test(tool.name) || names.has(tool.name) || !isObject(tool.inputSchema)) fail("INVALID_CATALOG", "Invalid or duplicate tool in catalog.");
    names.add(tool.name);
    return { name: tool.name, title: tool.title ?? null, description: tool.description ?? null,
      inputSchema: tool.inputSchema, outputSchema: tool.outputSchema ?? null, annotations: tool.annotations ?? null };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return createHash("sha256").update(JSON.stringify(canonical(normalized))).digest("hex");
}

function requestFor(url, method, params, token) {
  return new Request(url, { method: "POST", redirect: "manual",
    headers: { Accept: "application/json", "Content-Type": "application/json", "MCP-Protocol-Version": protocolVersion,
      "Mcp-Method": method, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method, params: { ...params,
      _meta: { "io.modelcontextprotocol/protocolVersion": protocolVersion, "io.modelcontextprotocol/clientCapabilities": {} } } }),
  });
}

async function readBoundedJson(response) {
  if (response.status === 401 || response.status === 403) fail("AUTHENTICATION_REQUIRED", "Delegated authentication is required for release verification.");
  if (!response.ok || response.status >= 300) fail("DISCOVERY_FAILED", "MCP discovery failed or redirected.");
  let size = 0;
  const chunks = [];
  const reader = response.body?.getReader();
  if (!reader) fail("DISCOVERY_FAILED", "MCP discovery returned no result.");
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 2_000_000) { await reader.cancel(); fail("INVALID_CATALOG", "MCP catalog response exceeds the budget."); }
      chunks.push(Buffer.from(chunk.value));
    }
    const frame = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!isObject(frame.result) || frame.error) fail("DISCOVERY_FAILED", "MCP discovery returned an invalid result.");
    return frame.result;
  } catch (error) {
    if (error instanceof ReleaseVerificationError) throw error;
    fail("DISCOVERY_FAILED", "MCP discovery returned an unreadable result.");
  } finally { reader.releaseLock(); }
}

async function collectCatalog(send) {
  const discovery = await send("server/discover", {});
  if (!Array.isArray(discovery.supportedVersions) || !discovery.supportedVersions.includes(protocolVersion)) fail("PROTOCOL_MISMATCH", "MCP protocol does not match the reviewed release.");
  const serverInfo = discovery._meta?.["io.modelcontextprotocol/serverInfo"];
  if (!isObject(serverInfo) || typeof serverInfo.name !== "string" || typeof serverInfo.version !== "string") fail("DISCOVERY_FAILED", "MCP discovery has no server version.");
  const tools = [], cursors = new Set();
  let cursor;
  for (let page = 0; page < 100; page++) {
    const result = await send("tools/list", cursor ? { cursor } : {});
    if (!Array.isArray(result.tools)) fail("INVALID_CATALOG", "Invalid tool catalog page.");
    tools.push(...result.tools);
    if (tools.length > 1_000) fail("INVALID_CATALOG", "Tool catalog exceeds the budget.");
    cursor = result.nextCursor;
    if (cursor === undefined || cursor === null) {
      catalogDigest(tools);
      return { serverInfo, tools };
    }
    if (typeof cursor !== "string" || !cursor || cursor.length > 8_192 || cursors.has(cursor)) fail("INVALID_CATALOG", "Invalid or repeated tool catalog cursor.");
    cursors.add(cursor);
  }
  fail("INVALID_CATALOG", "Tool catalog pagination exceeds the budget.");
}

export async function readMcpCatalog({ url, token, fetchImpl = fetch }) {
  let endpoint;
  try { endpoint = new URL(url); } catch { fail("UNSAFE_ENDPOINT", "Invalid MCP endpoint."); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== "/api/mcp") fail("UNSAFE_ENDPOINT", "Use the approved HTTPS /api/mcp endpoint without credentials or query parameters.");
  if (endpoint.href !== approvedMcpEndpoint) fail("UNAPPROVED_DESTINATION", "The MCP endpoint is not the approved credential destination.");
  if (!token || /\s/.test(token)) fail("AUTHENTICATION_REQUIRED", "A delegated release-verification token is required.");
  return collectCatalog(async (method, params) => {
    const request = requestFor(endpoint.href, method, params, token);
    let response;
    try { response = await fetchImpl(endpoint.href, { method: request.method, redirect: "manual", headers: Object.fromEntries(request.headers),
      body: await request.text(), signal: AbortSignal.timeout(10_000) }); }
    catch { fail("DISCOVERY_FAILED", "MCP discovery could not be reached."); }
    return readBoundedJson(response);
  });
}

/** @param {{ expected: {serverInfo: {name: string, version: string}, tools: Record<string, unknown>[]}, deployed: {serverInfo: {name: string, version: string}, tools: Record<string, unknown>[]}, pluginVersion?: string|null, catalogRevision?: string|null }} options */
export function verifyPortalRelease({ expected, deployed, pluginVersion = null, catalogRevision = null }) {
  if (expected.serverInfo.name !== deployed.serverInfo.name || expected.serverInfo.version !== deployed.serverInfo.version) fail("VERSION_MISMATCH", "Deployed MCP server version differs from the reviewed version.");
  const expectedDigest = catalogDigest(expected.tools), deployedDigest = catalogDigest(deployed.tools);
  if (expectedDigest !== deployedDigest) fail("CATALOG_MISMATCH", "Deployed tool catalog differs from the reviewed catalog.");
  return { backendVerified: true, pluginHostVerified: false, serverInfo: expected.serverInfo,
    pluginVersion, catalogRevision, catalogDigest: expectedDigest, toolCount: expected.tools.length,
    verifiedAt: new Date().toISOString(), pendingChecks: ["Workspace plugin sync", "Fresh host chat tool visibility and safe invocation"] };
}

// Compare a fresh Plugin Creator get_plugin_files readback, independent of
// MCP discovery. The App-backed manifests have different presentation fields.
export async function verifyPublishedInstructions(contents, version) {
  const directory = resolve(root, "plugins/cedarville-app-portal");
  const plugin = JSON.parse(await readFile(resolve(directory, ".codex-plugin/plugin.json"), "utf8"));
  if (plugin.version !== version) fail("VERSION_MISMATCH", "Listed plugin version differs from source.");
  const paths = [
    "skills/cedarville-app-portal-workspace/SKILL.md",
    "skills/cedarville-app-portal-workspace/references/mcp-server-plugin-creator.md",
    "skills/cu-launch-security-remediation/SKILL.md",
    "skills/cu-launch-utilities/SKILL.md",
  ];
  for (const path of paths) {
    if (contents?.[path] !== await readFile(resolve(directory, path), "utf8"))
      fail("INSTRUCTION_DRIFT", `Listed instructions differ at ${path}.`);
  }
  return { verified: true, version, paths };
}

export async function readLocalReleaseSnapshot() {
  const serverModule = await import("../../src/features/portal-mcp/server.ts");
  const catalogModule = await import("../../src/features/portal-mcp/tool-catalog.ts");
  const { createPortalMcpHandler } = serverModule.default ?? serverModule;
  const { PORTAL_TOOL_NAMES, PORTAL_CATALOG_REVISION, PORTAL_MCP_PROTOCOL_VERSION } = catalogModule.default ?? catalogModule;
  if (PORTAL_MCP_PROTOCOL_VERSION !== protocolVersion) fail("PROTOCOL_MISMATCH", "Release verifier protocol needs review.");
  const handler = createPortalMcpHandler({ userId: "catalog-verification", entraOid: "catalog-verification",
    email: "catalog-verification@cedarville.edu", displayName: "Catalog verification", isAdmin: false });
  const catalog = await collectCatalog(async (method, params) => readBoundedJson(await handler(requestFor("https://portal.invalid/api/mcp", method, params))));
  if (JSON.stringify(catalog.tools.map(tool => tool.name).sort()) !== JSON.stringify([...PORTAL_TOOL_NAMES].sort())) fail("INVALID_CATALOG", "Registered tool catalog differs from its approved inventory.");
  const [plugin, skill, docs] = await Promise.all([
    readFile(resolve(root, "plugins/cedarville-app-portal/.codex-plugin/plugin.json"), "utf8").then(JSON.parse),
    readFile(resolve(root, "plugins/cedarville-app-portal/skills/cedarville-app-portal-workspace/SKILL.md"), "utf8"),
    readFile(resolve(root, "docs/portal/codex-workspace-plugin.md"), "utf8"),
  ]);
  for (const tool of catalog.tools) {
    if (!skill.includes(`\`${tool.name}\``) || !docs.includes(`\`${tool.name}\``)) fail("DOCUMENTATION_DRIFT", "Packaged skill or operator inventory omits a registered tool.");
  }
  return { ...catalog, pluginVersion: plugin.version, catalogRevision: PORTAL_CATALOG_REVISION, catalogDigest: catalogDigest(catalog.tools) };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 2 && args[0] === "--instructions") {
    const { contents, plugin } = JSON.parse(await readFile(resolve(args[1]), "utf8"));
    const checked = await verifyPublishedInstructions(contents, plugin?.version);
    process.stdout.write(JSON.stringify(checked) + "\n");
    return;
  }
  if (!(args.length === 1 && args[0] === "--snapshot") && !(args.length === 2 && args[0] === "--url")) fail("INVALID_INPUT", "Use --snapshot or --url with the approved MCP endpoint; tokens come from the environment only.");
  const snapshot = await readLocalReleaseSnapshot();
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const sourceDirty = Boolean(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim());
  if (args.length === 1 && args[0] === "--snapshot") {
    process.stdout.write(JSON.stringify({ ...snapshot, sourceCommit, sourceDirty }, null, 2) + "\n");
    return;
  }
  if (sourceDirty) fail("UNCLEAN_SOURCE", "Use a clean reviewed checkout for deployed release verification; --snapshot can inspect local changes.");
  const deployed = await readMcpCatalog({ url: args[1], token: process.env.PORTAL_MCP_RELEASE_TOKEN });
  const result = verifyPortalRelease({ expected: snapshot, deployed, pluginVersion: snapshot.pluginVersion, catalogRevision: snapshot.catalogRevision });
  process.stdout.write(JSON.stringify({ ...result, sourceCommit, sourceDirty }, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    process.stderr.write(JSON.stringify({ code: error instanceof ReleaseVerificationError ? error.code : "VERIFICATION_FAILED",
      message: error instanceof ReleaseVerificationError ? error.message : "Release verification failed; review local configuration and delegated access." }) + "\n");
    process.exitCode = 1;
  });
}
