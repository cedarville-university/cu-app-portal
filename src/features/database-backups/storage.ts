import { createHash } from "node:crypto";
import { ManagedIdentityCredential } from "@azure/identity";

export async function blobRequest(
  name: string,
  method: "GET" | "PUT" | "DELETE",
  data?: Buffer,
  signal?: AbortSignal,
  etag?: string,
) {
  const account = process.env.BACKUP_STORAGE_ACCOUNT || "";
  if (
    !/^[a-z0-9]{3,24}$/.test(account) ||
    !/^[a-z0-9-]+\.dump\.age$/.test(name)
  )
    throw new Error("Invalid archive location");
  const identity = new ManagedIdentityCredential({
    clientId: process.env.BACKUP_CLIENT_ID,
  });
  const token = await identity.getToken("https://storage.azure.com/.default");
  const response = await fetch(
    `https://${account}.blob.core.windows.net/backups/${name}`,
    {
      method,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(120000),
        ...(signal ? [signal] : []),
      ]),
      headers: {
        Authorization: "Bearer " + token.token,
        "x-ms-version": "2023-11-03",
        "x-ms-date": new Date().toUTCString(),
        ...(etag ? { "If-Match": etag } : {}),
        ...(data
          ? { "x-ms-blob-type": "BlockBlob", "If-None-Match": "*" }
          : {}),
      },
      body: data ? new Uint8Array(data) : undefined,
    },
  );
  if (!response.ok) throw new Error("Storage request failed");
  return response;
}

export function sha(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}

export async function verifyBytes(
  response: Response,
  bytes: number,
  digest: string,
) {
  if (
    response.headers.get("content-length") &&
    Number(response.headers.get("content-length")) !== bytes
  )
    throw new Error("Archive size mismatch");
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length !== bytes || sha(data) !== digest)
    throw new Error("Archive integrity mismatch");
  return data;
}
