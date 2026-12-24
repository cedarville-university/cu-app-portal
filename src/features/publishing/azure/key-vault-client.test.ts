import { afterEach, describe, expect, it, vi } from "vitest";

import { createKeyVaultClient } from "./key-vault-client";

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

describe("createKeyVaultClient", () => {
  afterEach(() => vi.useRealTimers());

  it("reads only the dedicated app URL without caching or exposing errors", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ value: "fixture" }))
      .mockResolvedValueOnce(text("private provider detail", { status: 403 }));
    const client = createKeyVaultClient({ vaultUri: "https://vault.example/", tokenProvider: async () => "token", fetchImpl });
    await expect(client.readDatabaseUrl()).resolves.toBe("fixture");
    expect(fetchImpl).toHaveBeenCalledWith("https://vault.example/secrets/CU-LAUNCH-DATABASE-URL?api-version=7.4",
      expect.objectContaining({ cache: "no-store", redirect: "error" }));
    await expect(client.readDatabaseUrl()).rejects.toThrow(/^Cannot read the app's database credential\.$/);
  });

  it("re-adds a deleted secret with the replacement value after recovery propagates", async () => {
    vi.useFakeTimers();
    let state = "active";
    let writesAfterRecovery = 0;
    let deletedLookups = 0;
    let storedValue = "old-key";
    const fetchImpl: typeof fetch = async (url, init) => {
      const path = new URL(String(url)).pathname.toLowerCase();
      if (path === "/secrets/kuali-api-key" && init?.method === "DELETE") {
        state = "deleted";
        return json({ recoveryId: "deleted-secret" });
      }
      if (path === "/deletedsecrets/kuali-api-key" && init?.method === "GET") {
        if (++deletedLookups < 3) return text("deletion pending", { status: 404 });
        return json({ recoveryId: "deleted-secret" });
      }
      if (path === "/deletedsecrets/kuali-api-key/recover" && init?.method === "POST") {
        state = "recovering";
        return json({ id: "recovered-secret" });
      }
      if (path === "/secrets/kuali-api-key" && init?.method === "PUT") {
        if (state === "deleted") return json({ error: { code: "Conflict" } }, { status: 409 });
        if (++writesAfterRecovery === 1) return text("not ready", { status: 404 });
        if (writesAfterRecovery === 2) return text("not ready", { status: 409 });
        storedValue = JSON.parse(String(init.body)).value;
        state = "active";
        return json({ id: "new-version" });
      }
      throw new Error(`Unexpected request: ${init?.method} ${path}`);
    };
    const client = createKeyVaultClient({ vaultUri: "https://vault.example", tokenProvider: async () => "token", fetchImpl });
    await client.deleteSecret({ name: "Kuali-API-Key" });
    await Promise.all([
      expect(client.setSecret({ name: "KUALI-API-KEY", value: "replacement-key" })).resolves.toBeUndefined(),
      vi.runAllTimersAsync(),
    ]);
    expect(state).toBe("active");
    expect(storedValue).toBe("replacement-key");
  });

  it("does not recover an unrelated conflict", async () => {
    vi.useFakeTimers();
    const requests: string[] = [];
    const client = createKeyVaultClient({
      vaultUri: "https://vault.example", tokenProvider: async () => "token",
      fetchImpl: async (url, init) => {
        requests.push(`${init?.method} ${new URL(String(url)).pathname}`);
        return init?.method === "PUT" ? text("private provider detail", { status: 409 }) : text("missing", { status: 404 });
      },
    });
    await Promise.all([
      expect(client.setSecret({ name: "API-KEY", value: "new-key" })).rejects.toThrow(/^Azure Key Vault request failed: 409$/),
      vi.runAllTimersAsync(),
    ]);
    expect(requests[0]).toBe("PUT /secrets/API-KEY");
    expect(requests.slice(1)).toEqual(Array(5).fill("GET /deletedsecrets/API-KEY"));
  });

  it("reports recovery permission failures without exposing provider content", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(text("conflict", { status: 409 }))
      .mockResolvedValueOnce(json({ recoveryId: "deleted-secret" }))
      .mockResolvedValueOnce(text("private key material", { status: 403 }));
    const client = createKeyVaultClient({ vaultUri: "https://vault.example", tokenProvider: async () => "token", fetchImpl });
    await expect(client.setSecret({ name: "API-KEY", value: "new-key" })).rejects.toThrow(/^Azure Key Vault request failed: 403$/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("fails a bounded recovery retry without reporting the old secret as saved", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(text("conflict", { status: 409 }))
      .mockResolvedValueOnce(json({ recoveryId: "deleted-secret" }))
      .mockResolvedValueOnce(json({ id: "recovered-secret" }))
      .mockImplementation(async () => text("private details", { status: 409 }));
    const client = createKeyVaultClient({ vaultUri: "https://vault.example", tokenProvider: async () => "token", fetchImpl });
    await Promise.all([
      expect(client.setSecret({ name: "API-KEY", value: "new-key" })).rejects.toThrow(/^Azure Key Vault request failed: 409$/),
      vi.runAllTimersAsync(),
    ]);
    expect(fetchImpl.mock.calls.length).toBeGreaterThan(3);
    expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(9);
  });

  it("sets a secret value", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(json({ value: "s3cret" }));
    const client = createKeyVaultClient({
      vaultUri: "https://kv-campus-dashb-clx9abc1.vault.azure.net/",
      tokenProvider: async () => "token",
      fetchImpl,
    });

    await client.setSecret({ name: "API-KEY", value: "s3cret" });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://kv-campus-dashb-clx9abc1.vault.azure.net/secrets/API-KEY?api-version=7.4",
      expect.objectContaining({
        method: "PUT",
        headers: expect.objectContaining({ Authorization: "Bearer token" }),
        body: JSON.stringify({ value: "s3cret" }),
      }),
    );
  });

  it("does not expose provider response bodies on failure", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(text("credential-from-provider", { status: 403 }));
    const client = createKeyVaultClient({
      vaultUri: "https://kv-campus-dashb-clx9abc1.vault.azure.net",
      tokenProvider: async () => "token",
      fetchImpl,
    });

    await expect(
      client.setSecret({ name: "API-KEY", value: "s3cret" }),
    ).rejects.toThrow(/^Azure Key Vault request failed: 403$/);
  });

  it("deletes a secret and tolerates a missing secret", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ deletedDate: 1 }))
      .mockResolvedValueOnce(text("not found", { status: 404 }));
    const client = createKeyVaultClient({
      vaultUri: "https://kv-campus-dashb-clx9abc1.vault.azure.net",
      tokenProvider: async () => "token",
      fetchImpl,
    });

    await client.deleteSecret({ name: "API-KEY" });
    await client.deleteSecret({ name: "MISSING" });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      "https://kv-campus-dashb-clx9abc1.vault.azure.net/secrets/API-KEY?api-version=7.4",
      expect.objectContaining({ method: "DELETE" }),
    );
  });
});
