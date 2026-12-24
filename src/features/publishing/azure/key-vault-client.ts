type FetchLike = typeof fetch;

type KeyVaultClientOptions = {
  vaultUri: string;
  tokenProvider: () => Promise<string>;
  fetchImpl?: FetchLike;
};

const KEY_VAULT_API_VERSION = "7.4";

export function createKeyVaultClient({
  vaultUri,
  tokenProvider,
  fetchImpl = fetch,
}: KeyVaultClientOptions) {
  const baseUrl = vaultUri.replace(/\/+$/, "");

  async function headers() {
    return {
      Authorization: `Bearer ${await tokenProvider()}`,
      "Content-Type": "application/json",
    };
  }

  async function requireOk(response: Response) {
    await response.text();

    if (!response.ok) {
      throw new Error(
        `Azure Key Vault request failed: ${response.status}`,
      );
    }
  }

  return {
    async readDatabaseUrl() {
      const response = await fetchImpl(
        `${baseUrl}/secrets/CU-LAUNCH-DATABASE-URL?api-version=${KEY_VAULT_API_VERSION}`,
        { headers: await headers(), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) },
      );
      if (!response.ok) throw new Error("Cannot read the app's database credential.");
      const secret = await response.json();
      if (typeof secret.value !== "string") throw new Error("Missing database credential.");
      return secret.value as string;
    },
    async setSecret(input: { name: string; value: string }) {
      const writeSecret = async () =>
        fetchImpl(
          `${baseUrl}/secrets/${input.name}?api-version=${KEY_VAULT_API_VERSION}`,
          {
            method: "PUT",
            headers: await headers(),
            body: JSON.stringify({ value: input.value }),
          },
        );
      const response = await writeSecret();
      if (response.status !== 409) {
        await requireOk(response);
        return;
      }

      // Deleted names remain reserved by soft delete, including case-only
      // renames. Recover only when that exact name is actually deleted.
      const findDeleted = async () => fetchImpl(
        `${baseUrl}/deletedsecrets/${input.name}?api-version=${KEY_VAULT_API_VERSION}`,
        { method: "GET", headers: await headers() },
      );
      let deleted = await findDeleted();
      // DELETE can return before the deleted-secret record becomes visible.
      for (let attempt = 0; deleted.status === 404 && attempt < 4; attempt++) {
        await deleted.text();
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
        deleted = await findDeleted();
      }
      if (deleted.status === 404) {
        await deleted.text();
        await requireOk(response);
        return;
      }
      await response.text();
      await requireOk(deleted);
      await requireOk(await fetchImpl(
        `${baseUrl}/deletedsecrets/${input.name}/recover?api-version=${KEY_VAULT_API_VERSION}`,
        { method: "POST", headers: await headers() },
      ));

      // Recovery is eventually consistent. Success requires writing the new
      // value; recovering an old version alone must never count as a save.
      for (let attempt = 0; attempt < 5; attempt++) {
        const saved = await writeSecret();
        if ((saved.status !== 404 && saved.status !== 409) || attempt === 4) {
          await requireOk(saved);
          return;
        }
        await saved.text();
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    },
    async deleteSecret(input: { name: string }) {
      const response = await fetchImpl(
        `${baseUrl}/secrets/${input.name}?api-version=${KEY_VAULT_API_VERSION}`,
        {
          method: "DELETE",
          headers: await headers(),
        },
      );

      if (response.status === 404) {
        await response.text();

        return;
      }

      await requireOk(response);
    },
  };
}
