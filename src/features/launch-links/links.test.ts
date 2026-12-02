import { describe, expect, it } from "vitest";
import { getLaunchShareUrl, getLaunchTarget, normalizeLaunchAlias, suggestLaunchAlias } from "./links";

export const publishedApp = {
  publishStatus: "SUCCEEDED",
  lastPublishedAt: new Date("2026-12-01T12:00:00Z"),
  azureWebAppName: "campus-dashboard-123",
  azureDefaultHostName: "campus-dashboard-123.azurewebsites.net",
  template: { slug: "web-app" },
};

describe("launch links", () => {
  it("normalizes an alias without silently changing its meaning", () => {
    expect(normalizeLaunchAlias(" Room-Reservations ")).toBe("room-reservations");
    for (const alias of ["", "room reservations", "a--b", "-app", "app-", "../app", "café", "a".repeat(64)]) {
      expect(normalizeLaunchAlias(alias)).toBeNull();
    }
    expect(suggestLaunchAlias("Room Reservations!")).toBe("room-reservations");
  });

  it("uses only the managed Azure host, including newer regional hostnames", () => {
    expect(getLaunchTarget(publishedApp)).toBe("https://campus-dashboard-123.azurewebsites.net/");
    expect(getLaunchTarget({ ...publishedApp, azureDefaultHostName: null })).toBe("https://campus-dashboard-123.azurewebsites.net/");
    expect(getLaunchTarget({ ...publishedApp, azureDefaultHostName: "campus-dashboard-123.eastus-01.azurewebsites.net" })).toBe("https://campus-dashboard-123.eastus-01.azurewebsites.net/");
    for (const host of ["evil.example", "app.azurewebsites.net.evil.example", "app.azurewebsites.net/path", "user@app.azurewebsites.net", "app.azurewebsites.net:443", "app.azurewebsites.net\r\nLocation: https://evil.example"]) {
      expect(getLaunchTarget({ ...publishedApp, azureDefaultHostName: host })).toBeNull();
    }
  });

  it("keeps a previously published app reachable through a later deployment failure", () => {
    expect(getLaunchTarget({ ...publishedApp, publishStatus: "FAILED" })).toBeTruthy();
    expect(getLaunchTarget({ ...publishedApp, publishStatus: "DEPLOYING" })).toBeTruthy();
    expect(getLaunchTarget({ ...publishedApp, publishStatus: "FAILED", lastPublishedAt: null })).toBeNull();
    expect(getLaunchTarget({ ...publishedApp, publishStatus: "DELETED" })).toBeNull();
    expect(getLaunchTarget({ ...publishedApp, azureWebAppName: null })).toBeNull();
    expect(getLaunchTarget({ ...publishedApp, template: { slug: "mcp-server" } })).toBeNull();
  });

  it("uses the portal until the Fastly share prefix is explicitly configured", () => {
    expect(getLaunchShareUrl("room-reservations", {})).toBe("/launch/room-reservations");
    expect(getLaunchShareUrl("room-reservations", { PORTAL_APP_URL: "https://launch.example.edu" })).toBe("https://launch.example.edu/launch/room-reservations");
    expect(getLaunchShareUrl("room-reservations", { LAUNCH_SHARE_BASE_URL: "https://www.cedarville.edu/launch/" })).toBe("https://www.cedarville.edu/launch/room-reservations");
    for (const base of ["javascript:alert(1)", "https://user:pass@example.edu/launch", "https://example.edu/launch?next=", "https://example.edu/launch#x"]) {
      expect(() => getLaunchShareUrl("room-reservations", { LAUNCH_SHARE_BASE_URL: base })).toThrow();
    }
  });
});
