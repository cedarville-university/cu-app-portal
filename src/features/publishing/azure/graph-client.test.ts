import { describe, expect, it, vi } from "vitest";

import { createMicrosoftGraphClient as createClient } from "./graph-client";

function createMicrosoftGraphClient(options: Parameters<typeof createClient>[0]) {
  return createClient({ withRegistrationLock: (_, fn) => fn(), sleep: async () => {}, ...options });
}

function json(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  });
}

function text(body: string, init: ResponseInit) {
  return new Response(body, {
    headers: { "Content-Type": "text/plain" },
    ...init,
  });
}

describe("createMicrosoftGraphClient", () => {
  it("adds a redirect uri only when it is missing", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ web: { redirectUris: ["https://old/cb"] } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ web: { redirectUris: ["https://old/cb", "https://app-campus-dashboard-clx9abc1.azurewebsites.net/api/auth/callback/microsoft-entra-id"] } }));
    const client = createMicrosoftGraphClient({
      tokenProvider: async () => "token",
      fetchImpl,
    });

    await client.ensureRedirectUri({
      applicationObjectId: "app-object-id",
      redirectUri:
        "https://app-campus-dashboard-clx9abc1.azurewebsites.net/api/auth/callback/microsoft-entra-id",
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(2,
      "https://graph.microsoft.com/v1.0/applications/app-object-id",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          web: {
            redirectUris: [
              "https://old/cb",
              "https://app-campus-dashboard-clx9abc1.azurewebsites.net/api/auth/callback/microsoft-entra-id",
            ],
          },
        }),
      }),
    );
  });

  it("does not patch when the redirect uri already exists", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          web: {
            redirectUris: [
              "https://app-campus-dashboard-clx9abc1.azurewebsites.net/api/auth/callback/microsoft-entra-id",
            ],
          },
        }),
      );
    const client = createMicrosoftGraphClient({
      tokenProvider: async () => "token",
      fetchImpl,
    });

    await client.ensureRedirectUri({
      applicationObjectId: "app-object-id",
      redirectUri:
        "https://app-campus-dashboard-clx9abc1.azurewebsites.net/api/auth/callback/microsoft-entra-id",
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://graph.microsoft.com/v1.0/applications/app-object-id",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("checks whether a redirect uri exists", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({
          web: {
            redirectUris: [
              "https://app-campus-dashboard.azurewebsites.net/api/auth/callback/microsoft-entra-id",
            ],
          },
        }),
      );
    const client = createMicrosoftGraphClient({
      tokenProvider: async () => "token",
      fetchImpl,
    });

    await expect(
      client.hasRedirectUri({
        applicationObjectId: "app-object-id",
        redirectUri:
          "https://app-campus-dashboard.azurewebsites.net/api/auth/callback/microsoft-entra-id",
      }),
    ).resolves.toEqual({ exists: true });
  });

  it("throws the Graph response status and text for non-JSON error bodies", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(text("plain Graph failure", { status: 500 }));
    const client = createMicrosoftGraphClient({
      tokenProvider: async () => "token",
      fetchImpl,
    });

    await expect(
      client.ensureRedirectUri({
        applicationObjectId: "app-object-id",
        redirectUri:
          "https://app-campus-dashboard-clx9abc1.azurewebsites.net/api/auth/callback/microsoft-entra-id",
      }),
    ).rejects.toThrow(
      "Microsoft Graph request failed: 500 plain Graph failure",
    );
  });

  it.each([200, 202])(
    "throws the Graph response status and text when PATCH returns %s",
    async (status) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(json({ web: { redirectUris: [] } }))
        .mockResolvedValueOnce(text("unexpected patch status", { status }));
      const client = createMicrosoftGraphClient({
        tokenProvider: async () => "token",
        fetchImpl,
      });

      await expect(
        client.ensureRedirectUri({
          applicationObjectId: "app-object-id",
          redirectUri:
            "https://app-campus-dashboard-clx9abc1.azurewebsites.net/api/auth/callback/microsoft-entra-id",
        }),
      ).rejects.toThrow(
        `Microsoft Graph request failed: ${status} unexpected patch status`,
      );
    },
  );
});

it("serializes two publishes, a repair and cleanup for the same registration", async () => {
  let uris = ["keep", "retire"];
  let pending = Promise.resolve();
  const withRegistrationLock = vi.fn((_: string, fn: () => Promise<void>) => pending = pending.then(fn));
  const fetchImpl: typeof fetch = async (_, init) => {
    if (init?.method === "GET") return json({ web: { redirectUris: uris } });
    uris = JSON.parse(String(init?.body)).web.redirectUris;
    return new Response(null, { status: 204 });
  };
  const client = () => createClient({ withRegistrationLock, fetchImpl, tokenProvider: async () => "token" });
  await Promise.all(["publish1", "publish2", "repair", "retire"].map(redirectUri =>
    client()[redirectUri === "retire" ? "removeRedirectUri" : "ensureRedirectUri"]({ applicationObjectId: "shared", redirectUri })));
  expect(withRegistrationLock.mock.calls.map(([key]) => key)).toEqual(Array(4).fill("shared"));
  expect(uris).toEqual(["keep", "publish1", "publish2", "repair"]);
});

it("fails if Graph acknowledges the patch but drops an earlier URI", async () => {
  const fetchImpl = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(json({ web: { redirectUris: ["old"] } }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockImplementation(async () => json({ web: { redirectUris: ["new"] } }));
  const client = createMicrosoftGraphClient({ fetchImpl, tokenProvider: async () => "token" });
  await expect(client.ensureRedirectUri({ applicationObjectId: "shared", redirectUri: "new" })).rejects.toThrow("could not confirm");
});
