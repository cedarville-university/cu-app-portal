import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import Link from "next/link";
import { requireAdminUserId } from "@/features/admin/roles";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import { PortalApiError } from "@/features/portal-api/errors";
import { listBackupReceipts, requestDatabaseBackup } from "./service";

async function submit(appId: string, idempotencyKey: string, form: FormData) {
  "use server";
  const adminId = await requireAdminUserId();
  let result = "queued";
  try {
    if (form.get("confirm") !== "yes")
      throw new PortalApiError("INVALID_INPUT", "Confirmation required.");
    await requestDatabaseBackup(adminId, { appId, idempotencyKey }, true);
  } catch (e) {
    result = e instanceof PortalApiError ? e.code : "FAILED";
  }
  redirect(
    `/admin/apps/${encodeURIComponent(appId)}?backupResult=${result}#database-backup`,
  );
}

const messages = new Map([
  [
    "queued",
    "Request recorded. Refresh status and wait for READY before starting maintenance.",
  ],
  [
    "CONFLICT",
    "A backup is already in progress. Refresh status before trying again.",
  ],
  [
    "RATE_LIMITED",
    "The app has reached its hourly limit of three on-demand backups.",
  ],
  ["INVALID_INPUT", "Confirm the backup request first."],
]);

export async function AdminBackupPanel({
  appId,
  adminId,
  ownerId,
  result,
  cursor,
}: {
  appId: string;
  adminId: string;
  ownerId: string;
  result?: string;
  cursor?: string;
}) {
  if (ownerId === adminId)
    return (
      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Database backup</h2>
        <Link href={"/download/" + appId + "?section=backups"}>
          Manage your backups
        </Link>
      </section>
    );
  const history = await listBackupReceipts(adminId, { appId, cursor }).catch(
    () => null,
  );
  return (
    <section
      className="card"
      id="database-backup"
      style={{ marginTop: "1rem" }}
    >
      <h2>Database backup</h2>
      {!history ? (
        <p role="status">
          A maintenance backup is unavailable. Check the database configuration
          and portal access.
        </p>
      ) : (
        <>
          <p>
            Request one encrypted backup before maintenance. CU Launch records
            your administrator identity. Only the app owner can download the
            archive, obtain the key or change the schedule.
          </p>
          {result && (
            <p role="status">
              {messages.get(result) ??
                "Unable to confirm the request. Check status before retrying."}
            </p>
          )}
          <form action={submit.bind(null, appId, randomUUID())}>
            <label>
              <input type="checkbox" required name="confirm" value="yes" /> I
              authorize a maintenance backup for this app.
            </label>
            <p>
              <PendingSubmitButton
                idleLabel="Back up now"
                pendingLabel="Requesting backup…"
                statusText="Submitting backup request"
              />
            </p>
          </form>
          <h3>Your maintenance backups</h3>
          <a
            className="btn btn--ghost"
            href={`?refresh=${randomUUID()}#database-backup`}
          >
            Refresh status
          </a>
          {!history.backups.length && (
            <p>No maintenance backups requested by you.</p>
          )}
          {history.backups.map(
            ({ id, status, createdAt, archive, failure }) => (
              <article key={id}>
                <p>
                  <strong>{status}</strong> ·{" "}
                  {(archive?.snapshotAt ?? createdAt).toUTCString()} ·{" "}
                  <code>{id}</code>
                </p>
                {failure && <p>Failure code {failure}</p>}
                {archive && (
                  <p>
                    {archive.bytes.toLocaleString()} bytes · Expires{" "}
                    {archive.expiresAt.toUTCString()} · SHA-256{" "}
                    <code style={{ overflowWrap: "anywhere" }}>
                      {archive.digest}
                    </code>
                  </p>
                )}
              </article>
            ),
          )}
          {history.nextCursor && (
            <a
              href={
                "?backupCursor=" +
                encodeURIComponent(history.nextCursor) +
                "#database-backup"
              }
            >
              Older requests
            </a>
          )}
        </>
      )}
    </section>
  );
}
