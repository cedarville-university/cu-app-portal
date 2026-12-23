import { ManagedIdentityCredential } from "@azure/identity";
import { z } from "zod/v3";
import { sha } from "./storage";

const credential = new ManagedIdentityCredential({
  clientId: process.env.BACKUP_CLIENT_ID,
});
async function vaultRequest(
  vault: string | undefined,
  name: string,
  value?: string,
  expiry?: Date,
) {
  if (!vault || !/^[a-z0-9-]+$/.test(vault) || !/^[a-z0-9-]+$/.test(name))
    throw Error("Invalid vault configuration");
  const token = await credential.getToken("https://vault.azure.net/.default");
  const res = await fetch(
    "https://" +
      vault +
      ".vault.azure.net/secrets/" +
      name +
      "?api-version=7.4",
    {
      method: value ? "PUT" : "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: "Bearer " + token.token,
        "Content-Type": "application/json",
      },
      body: value
        ? JSON.stringify({
            value,
            attributes: expiry
              ? { exp: Math.floor(expiry.getTime() / 1000) }
              : undefined,
          })
        : undefined,
    },
  );
  if (!res.ok) throw Error("Backup credential unavailable");
  if (value) {
    await res.body?.cancel();
    return;
  }
  return (await res.json()).value as string;
}
const access = z.object({
  id: z.string(),
  password: z.string().min(32),
  recipient: z.string().regex(/^age1[a-z0-9]{58}$/),
});
export async function storeAccess(
  binding: string,
  id: string,
  password: string,
  recipient: string,
  identity: string,
  expiry: Date,
) {
  if (
    !process.env.BACKUP_RECOVERY_VAULT ||
    process.env.BACKUP_RECOVERY_VAULT === process.env.BACKUP_VAULT
  )
    throw Error("Separate recovery vault required");
  const value = access.parse({ id, password, recipient });
  await vaultRequest(
    process.env.BACKUP_RECOVERY_VAULT,
    "key-" + sha(recipient),
    identity,
  );
  await vaultRequest(
    process.env.BACKUP_VAULT,
    "access-" + binding,
    JSON.stringify(value),
    expiry,
  );
}
export async function readAccess(binding: string, id: string) {
  const value = await vaultRequest(
    process.env.BACKUP_VAULT,
    "access-" + binding,
  );
  const record = access.parse(JSON.parse(value || "{}"));
  if (record.id !== id) throw Error("Stale backup credential");
  return record;
}
