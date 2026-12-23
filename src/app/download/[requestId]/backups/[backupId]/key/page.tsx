import { prisma } from "@/lib/db";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { getServerSession, signIn } from "@/auth/session";
import { getPortalApiOrigin } from "@/features/portal-api/config";
import {
  downloadInput,
  downloadPath,
  downloadRecord,
  sourceFor,
} from "@/features/database-backups/service";
import {
  beginRelease,
  browserRelease,
  freshLogin,
  releaseCookie,
  lifetimeSeconds,
} from "@/features/database-backups/key-release";
import { KeyDownload } from "@/features/database-backups/key-download";

export const metadata = {
  title: "Get backup key",
  referrer: "same-origin" as const,
  robots: { index: false, follow: false },
};
async function start(appId: string, backupId: string) {
  "use server";
  const owner = (await getServerSession())?.user;
  if (
    !owner?.id ||
    !owner.entraOid ||
    !process.env.BACKUP_KEY_JOB_IDENTITY ||
    (await headers()).get("origin") !== getPortalApiOrigin()
  )
    notFound();
  const target = downloadInput.parse({ appId, backupId });
  const path = downloadPath(appId, backupId) + "/key";
  const secret = await beginRelease({ ...owner, id: owner.id }, target).catch(
    () => null,
  );
  if (!secret) redirect(path + "?retry=1");
  (await cookies()).set(releaseCookie, secret, {
    httpOnly: true,
    secure: true,
    path: "/",
    sameSite: "lax",
    maxAge: lifetimeSeconds,
  });
  await signIn(
    "microsoft-entra-id",
    { redirectTo: getPortalApiOrigin() + path + "?confirm=1" },
    { prompt: "login", max_age: "0" },
  );
}

export default async function KeyPage({
  params,
  searchParams,
}: {
  params: Promise<{ requestId: string; backupId: string }>;
  searchParams: Promise<{ confirm?: string; retry?: string }>;
}) {
  const { requestId: appId, backupId } = await params;
  const query = await searchParams;
  const user = (await getServerSession())?.user;
  if (
    !user?.id ||
    !user.entraOid ||
    !downloadInput.safeParse({ appId, backupId }).success
  )
    notFound();
  const owner = { ...user, id: user.id };
  const archive = await downloadRecord(user.id, { appId, backupId }).catch(
    () => null,
  );
  if (!archive) notFound();
  const app = await prisma.appRequest.findFirst({
    where: { id: appId, userId: user.id },
    select: { appName: true },
  });
  if (!app) notFound();
  const path = downloadPath(appId, backupId);
  const available = !!process.env.BACKUP_KEY_JOB_IDENTITY && !sourceFor(appId);
  const row =
    query.confirm === "1"
      ? await browserRelease(
          owner,
          { appId, backupId },
          (await cookies()).get(releaseCookie)?.value,
        )
      : null;
  const verified =
    row?.status === "PENDING" &&
    freshLogin(owner, row) &&
    row.digest === archive.digest;
  return (
    <main>
      <section className="card">
        <Link href={"/download/" + appId + "?section=backups"}>← Backups</Link>
        <h1>Get the decryption key for {app.appName}</h1>
        <p>
          Backup from <strong>{archive.snapshotAt.toUTCString()}</strong>
        </p>
        <p>
          Backup ID <code>{backupId}</code>
        </p>
        <p>
          This key unlocks the entire database in this backup. Use a trusted
          device and keep the key separate from the encrypted file. Never paste
          it into chat, source code or a ticket.
        </p>
        {!available ? (
          <p role="status">
            Self-service recovery is unavailable for this backup. Contact CU
            Launch Operations.
          </p>
        ) : verified ? (
          <KeyDownload path={path} backupId={backupId} />
        ) : (
          <>
            {query.confirm === "1" && (
              <p role="alert">
                A fresh sign-in could not be verified or this request expired.
                Start again with your owner account.
              </p>
            )}
            {query.retry === "1" && (
              <p role="alert">
                Could not start verification. Wait a few minutes and try again.
              </p>
            )}
            <p>
              Sign in again with Microsoft, then confirm the download within
              five minutes. CU Launch records each key request and download.
            </p>
            <form action={start.bind(null, appId, backupId)}>
              <button className="btn btn--primary">
                Verify with Microsoft
              </button>
            </form>
          </>
        )}
        <h2>Decrypt locally</h2>
        <p>
          Place the files in a private working directory. Run this command with
          the downloaded filenames.
        </p>
        <code style={{ overflowWrap: "anywhere" }}>
          age -d -i {backupId}.key.txt -o backup.dump{" "}
          {archive.snapshotAt.toISOString().slice(0, 10)}-{backupId}.dump.age
        </code>
        <p>
          Restore only to a new isolated PostgreSQL {archive.postgresVersion}{" "}
          database. Remove the plaintext file when finished.
        </p>
      </section>
    </main>
  );
}
