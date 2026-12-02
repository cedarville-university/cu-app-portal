// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, HEAD } from "./[alias]/[[...path]]/route";
import { prisma } from "@/lib/db";

vi.mock("@/lib/db", () => ({ prisma: { appLaunchAlias: { findUnique: vi.fn() } } }));

const app = {
  publishStatus: "SUCCEEDED", lastPublishedAt: new Date(),
  azureWebAppName: "room-reservations-123",
  azureDefaultHostName: "room-reservations-123.azurewebsites.net",
  template: { slug: "web-app" },
};
function resolve(alias = "room-reservations", path?: string[], query = "") {
  return GET(new Request(`https://launch.example.edu/launch/${alias}${query}`), { params: Promise.resolve({ alias, path }) });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.appLaunchAlias.findUnique).mockResolvedValue({ alias: "room-reservations", appRequest: app } as never);
});

describe("public launch resolver", () => {
  it("redirects without a portal session and allows only short shared caching", async () => {
    const response = await resolve("Room-Reservations");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://room-reservations-123.azurewebsites.net/");
    expect(response.headers.get("cache-control")).toBe("public, max-age=0, s-maxage=60, must-revalidate");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(prisma.appLaunchAlias.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { alias: "room-reservations" } }));
  });

  it("preserves deep paths and the original query without allowing a new host", async () => {
    const response = await resolve("room-reservations", ["reports", "fall term"], "?room=42&room=43&next=https%3A%2F%2Fexample.edu");
    expect(response.headers.get("location")).toBe("https://room-reservations-123.azurewebsites.net/reports/fall%20term?room=42&room=43&next=https%3A%2F%2Fexample.edu");
    for (const path of [[".."], ["."], ["//evil.example"], ["\\evil.example"], ["a\nb"]]) {
      expect((await resolve("room-reservations", path)).status).toBe(404);
    }
  });

  it("returns a generic uncached page for unknown aliases", async () => {
    vi.mocked(prisma.appLaunchAlias.findUnique).mockResolvedValue(null);
    const response = await resolve();
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("location")).toBeNull();
    expect(await response.text()).toContain("Link unavailable");
  });

  it("does not resolve unclaimed, retired, deleted, unpublished, MCP, or unsafe destinations", async () => {
    for (const appRequest of [null, { ...app, publishStatus: "DELETED" }, { ...app, publishStatus: "NOT_STARTED", lastPublishedAt: null }, { ...app, template: { slug: "mcp-server" } }, { ...app, azureDefaultHostName: "evil.example" }]) {
      vi.mocked(prisma.appLaunchAlias.findUnique).mockResolvedValue({ appRequest } as never);
      const response = await resolve();
      expect(response.status).toBe(appRequest === null ? 410 : 404);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await resolve("https://evil.example")).status).toBe(404);
  });

  it("supports HEAD without a body", async () => {
    const response = await HEAD(new Request("https://launch.example.edu/launch/room-reservations", { method: "HEAD" }), { params: Promise.resolve({ alias: "room-reservations" }) });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://room-reservations-123.azurewebsites.net/");
    expect(await response.text()).toBe("");
  });

  it("returns a retryable error without leaking database details", async () => {
    vi.mocked(prisma.appLaunchAlias.findUnique).mockRejectedValue(new Error("secret database credentials"));
    const response = await resolve();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("retry-after")).toBe("60");
    expect(await response.text()).not.toContain("secret");
  });
});
