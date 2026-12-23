import { createHash, createPublicKey, randomBytes } from "node:crypto";
import type { BackupKeyRelease } from "@prisma/client";
import type { Session } from "next-auth";
import { prisma } from "@/lib/db";
import { downloadRecord, lockApp, sourceFor } from "./service";

export const releaseCookie = "__Host-cu-backup-release";
export const lifetimeSeconds = 300;
type Owner = Session["user"] & { id: string };
type Target = { appId: string; backupId: string };
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const invalid = () => new Error("Backup key unavailable");
const details = ({ id, actorId, appId, backupId }: BackupKeyRelease) => ({
  releaseId: id,
  actorId,
  appId,
  backupId,
});

export function freshLogin(
  owner: Owner,
  row: BackupKeyRelease,
  now = Date.now(),
) {
  const time = owner.entraAuthTime;
  return !!(
    owner.entraOid &&
    owner.id === row.actorId &&
    owner.entraLoginId &&
    owner.entraLoginId !== row.priorLogin &&
    typeof time === "number" &&
    Number.isSafeInteger(time) &&
    time > Math.floor(row.createdAt.getTime() / 1000) &&
    time <= Math.floor(now / 1000) + 5 &&
    time * 1000 > now - lifetimeSeconds * 1000 &&
    row.expiresAt.getTime() > now
  );
}

export async function beginRelease(owner: Owner, target: Target) {
  const archive = await downloadRecord(owner.id, target);
  if (sourceFor(target.appId) || !/^age1[a-z0-9]{58}$/.test(archive.recipient))
    throw invalid();
  const secret = randomBytes(32).toString("hex");
  const now = Date.now();
  await prisma.$transaction(async (tx) => {
    await lockApp(tx, target.appId);
    if (
      (await tx.backupKeyRelease.count({
        where: { actorId: owner.id, createdAt: { gt: new Date(now - 600000) } },
      })) >= 10
    )
      throw invalid();
    const row = await tx.backupKeyRelease.create({
      data: {
        ...target,
        actorId: owner.id,
        browserHash: hash(secret),
        priorLogin: owner.entraLoginId ?? null,
        expiresAt: new Date(
          Math.min(archive.expiresAt.getTime(), now + lifetimeSeconds * 1000),
        ),
        digest: archive.digest,
        recipient: archive.recipient,
      },
    });
    await tx.auditLog.create({
      data: { event: "BACKUP_KEY_SIGN_IN_REQUESTED", details: details(row) },
    });
  });
  return secret;
}

export async function browserRelease(
  owner: Owner,
  target: Target,
  secret?: string,
) {
  if (!secret || !/^[0-9a-f]{64}$/.test(secret)) return null;
  return prisma.backupKeyRelease.findFirst({
    where: {
      ...target,
      actorId: owner.id,
      browserHash: hash(secret),
      expiresAt: { gt: new Date() },
    },
  });
}

async function recheck(row: BackupKeyRelease) {
  const { actorId, appId, backupId } = row;
  const archive = await downloadRecord(actorId, { appId, backupId });
  if (
    archive.digest !== row.digest ||
    archive.recipient !== row.recipient ||
    sourceFor(appId) ||
    (await prisma.databaseArchive.count({
      where: { recipient: row.recipient },
    })) !== 1
  )
    throw invalid();
}

// The audit entry and each state transition commit together. Concurrent
// submissions can neither double-read the vault nor replay a delivery.
async function move(
  row: BackupKeyRelease,
  status: string,
  event: string,
  fields: Partial<
    Pick<BackupKeyRelease, "loginId" | "publicKey" | "wrapped">
  > = {},
) {
  await prisma.$transaction(async (tx) => {
    const moved = await tx.backupKeyRelease.updateMany({
      where: { id: row.id, status: row.status, expiresAt: { gt: new Date() } },
      data: { ...fields, status },
    });
    if (moved.count !== 1) throw invalid();
    await tx.auditLog.create({ data: { event, details: details(row) } });
  });
}

export async function confirmRelease(
  row: BackupKeyRelease,
  owner: Owner,
  publicKey: string,
) {
  if (
    row.status !== "PENDING" ||
    !freshLogin(owner, row) ||
    !publicKey.match(/^[A-Za-z0-9+/]{390,590}={0,2}$/)
  )
    throw invalid();
  const key = createPublicKey({
    key: Buffer.from(publicKey, "base64"),
    format: "der",
    type: "spki",
  });
  if (
    key.asymmetricKeyType !== "rsa" ||
    key.asymmetricKeyDetails?.modulusLength !== 3072 ||
    key.asymmetricKeyDetails?.publicExponent !== 65537n
  )
    throw invalid();
  await recheck(row);
  await move(row, "APPROVED", "BACKUP_KEY_CONFIRMED", {
    loginId: owner.entraLoginId,
    publicKey,
  });
}

export async function claimRelease() {
  const now = new Date();
  // Discard expired ciphertext immediately, retain request metadata for rate limiting.
  await prisma.backupKeyRelease.updateMany({
    where: { expiresAt: { lte: now }, wrapped: { not: null } },
    data: { wrapped: null, publicKey: null },
  });
  await prisma.backupKeyRelease.deleteMany({
    where: { createdAt: { lte: new Date(now.getTime() - 600000) } },
  });
  const row = await prisma.backupKeyRelease.findFirst({
    where: { status: "APPROVED", expiresAt: { gt: now } },
    orderBy: { createdAt: "asc" },
  });
  if (!row) return null;
  try {
    await recheck(row);
  } catch {
    await move(row, "FAILED", "BACKUP_KEY_DENIED");
    return null;
  }
  await move(row, "CLAIMED", "BACKUP_KEY_VAULT_READ_REQUESTED");
  return { id: row.id, recipient: row.recipient, publicKey: row.publicKey };
}

export async function completeRelease(id: string, wrapped: string | null) {
  const row = await prisma.backupKeyRelease.findFirstOrThrow({
    where: { id, status: "CLAIMED" },
  });
  if (!wrapped || !/^[A-Za-z0-9+/]{512}$/.test(wrapped)) {
    await move(row, "FAILED", "BACKUP_KEY_VAULT_READ_FAILED");
    return;
  }
  await move(row, "READY", "BACKUP_KEY_VAULT_READ", { wrapped });
}

export async function collectRelease(row: BackupKeyRelease, owner: Owner) {
  if (!freshLogin(owner, row) || row.loginId !== owner.entraLoginId)
    throw invalid();
  if (row.status === "APPROVED" || row.status === "CLAIMED") return null;
  if (row.status !== "READY" || !row.wrapped) throw invalid();
  await recheck(row);
  await move(row, "DELIVERED", "BACKUP_KEY_RELEASED", {
    wrapped: null,
    publicKey: null,
  });
  return row.wrapped;
}
