import { describe, expect, it, vi } from "vitest";

import { verifyPublishedUrl } from "./verify-deployment";

describe("verifyPublishedUrl", () => {
  it.each([500, 503, 302, 401])("verification rejects contradictory health %i even when the homepage works", async status => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(new Response("App", { status: 200 }));
    await expect(verifyPublishedUrl("https://app.example.test", { fetchImpl })).rejects.toThrow(/health/i);
  });

  it("verification allows a missing health route only with an explicit root-only warning", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response("App", { status: 200 }));
    expect(await verifyPublishedUrl("https://app.example.test", { fetchImpl }))
      .toMatchObject({ warningSummary: expect.stringContaining("missing") });
  });

  it("accepts the fixed public health endpoint", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("ok", { status: 200 }));

    await expect(
      verifyPublishedUrl("https://app.example.test", { fetchImpl }),
    ).resolves.toEqual({ verifiedAt: expect.any(Date) });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://app.example.test/api/health",
      { method: "GET", redirect: "manual", cache: "no-store", signal: expect.any(AbortSignal) },
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([404, 410])("publishes with a warning when health returns %i but root returns 200", async (status) => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(new Response("App", { status: 200 }));

    const result = await verifyPublishedUrl("https://app.example.test/nested", { fetchImpl });
    expect(result).toEqual({ verifiedAt: expect.any(Date), warningSummary: expect.stringContaining("/api/health") });
    if (status === 404) expect(result.warningSummary).toMatch(/missing/i);

    expect(fetchImpl).toHaveBeenLastCalledWith("https://app.example.test/", {
      method: "GET", redirect: "manual", cache: "no-store", signal: expect.any(AbortSignal),
    });
  });

  it("reports root 200 but rejects publication after a health network failure", async () => {
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(new Response("App", { status: 200 }));
    await expect(verifyPublishedUrl("https://app.example.test", { fetchImpl }))
      .rejects.toThrow(/unreachable.*Homepage.*200/);
  });

  it.each([302, 404, 500])("rejects a missing health route when root returns %i", async (status) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status }));
    await expect(verifyPublishedUrl("https://app.example.test", { fetchImpl })).rejects.toThrow(/health endpoint/i);
  });

  it("rejects when both probes fail to connect", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline"));
    await expect(verifyPublishedUrl("https://app.example.test", { fetchImpl })).rejects.toThrow();
  });

  it.each([302, 500])("rejects a non-200 health response (%i)", async (status) => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status }));

    await expect(
      verifyPublishedUrl("https://app.example.test", { fetchImpl }),
    ).rejects.toThrow(new RegExp(`health endpoint.*Status: ${status}`, "i"));
  });

  it("does not follow a health endpoint redirect", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://attacker.example/health" },
      }),
    );

    await expect(
      verifyPublishedUrl("https://app.example.test", { fetchImpl }),
    ).rejects.toThrow(/health endpoint.*Status: 302/i);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
