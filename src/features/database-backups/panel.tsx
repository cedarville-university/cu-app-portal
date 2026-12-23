import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { resolveCurrentUserId } from "@/features/app-requests/current-user";
import { PortalApiError } from "@/features/portal-api/errors";
import {
  downloadPath,
  listDatabaseBackups,
  requestDatabaseBackup,
  setDatabaseBackupSchedule,
} from "./service";

async function submit(
  appId: string,
  idempotencyKey: string,
  action: "backup" | "schedule",
  data: FormData,
) {
  "use server";
  const actor = await resolveCurrentUserId();
  let result: string = action;
  try {
    if (action === "schedule") {
      await setDatabaseBackupSchedule(actor, {
        appId,
        idempotencyKey,
        enabled: data.has("enabled"),
        utcTime: String(data.get("time")),
      });
    } else await requestDatabaseBackup(actor, { appId, idempotencyKey });
  } catch (error) {
    result = error instanceof PortalApiError ? error.code : "FAILED";
  }
  redirect(
    `/download/${encodeURIComponent(appId)}?section=backups&backupResult=${result}`,
  );
}

export async function BackupPanel({
  appId,
  userId,
  cursor,
  result,
}: {
  appId: string;
  userId: string;
  cursor?: string;
  result?: string;
}) {
  const history = await listDatabaseBackups(userId, { appId, cursor }).catch(
    () => null,
  );
  if (!history)
    return (
      <section className="card">
        <p role="status">
          Backups are unavailable for this database. Contact CU Launch
          Operations if this persists.
        </p>
      </section>
    );
  const { backups, schedule, nextCursor, schedulesAllowed } = history;
  const busy = backups.some((b) => ["QUEUED", "RUNNING"].includes(b.status));
  const messages = new Map([
    [
      "backup",
      "Backup queued. CU Launch will prepare read-only access and encrypt your backup. Refresh for status.",
    ],
    ["schedule", "Schedule saved."],
    ["CONFLICT", "A backup is already in progress."],
    ["RATE_LIMITED", "The hourly backup limit has been reached."],
  ]);
  return (
    <section className="card">
      {result && (
        <p role="status">
          {messages.get(result) ??
            "Could not save this request. Refresh and try again."}
        </p>
      )}
      <form action={submit.bind(null, appId, randomUUID(), "backup")}>
        <button className="btn btn--primary" disabled={busy}>
          Back up now
        </button>{" "}
        <a className="btn btn--ghost" href="?section=backups">
          Refresh status
        </a>
      </form>
      <h3>Daily schedule</h3>
      {schedulesAllowed && (
        <form action={submit.bind(null, appId, randomUUID(), "schedule")}>
          <label>
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={schedule?.enabled ?? false}
            />{" "}
            Run daily
          </label>{" "}
          <label>
            Time (UTC){" "}
            <input
              type="time"
              name="time"
              required
              defaultValue={schedule?.utcTime ?? "03:00"}
            />
          </label>{" "}
          <button className="btn btn--ghost">Save schedule</button>
        </form>
      )}
      <p>
        {schedulesAllowed && schedule?.enabled
          ? "Next run " + schedule.nextAt.toUTCString()
          : "Scheduling is off."}
      </p>
      <h3>Backup history</h3>
      <p>
        Cloud copies expire after 30 days. Download your recovery key separately
        and keep it in a secure location.
      </p>
      {!backups.length && <p>No backups yet.</p>}
      {backups.map(({ id, createdAt, status, trigger, archive, failure }) => (
        <article key={id}>
          <strong>{(archive?.snapshotAt ?? createdAt).toUTCString()}</strong> ·{" "}
          {trigger === "MANUAL" ? "On demand" : "Scheduled"} · {status}
          {failure && (
            <p>
              Contact support with reference {id} ({failure}).
            </p>
          )}
          {archive && (
            <>
              <p>
                <a href={downloadPath(appId, id)} download>
                  Download encrypted backup
                </a>
                {" · "}
                <a href={downloadPath(appId, id) + "/key"}>
                  Get decryption key
                </a>{" "}
                · {archive.bytes.toLocaleString()} bytes · Expires{" "}
                {archive.expiresAt.toUTCString()}
              </p>
              <details>
                <summary>Restore locally</summary>
                <p>
                  Verify the file with SHA-256{" "}
                  <code style={{ overflowWrap: "anywhere" }}>
                    {archive.digest}
                  </code>
                  . Use an approved isolated PostgreSQL{" "}
                  {archive.postgresVersion} instance with{" "}
                  {archive.extensions.join(", ")}. Disable external
                  integrations.
                </p>
                <p>
                  With the recovery key, run{" "}
                  <code>
                    age -d -i {id}.key.txt -o backup.dump FILE.dump.age
                  </code>
                  . Restore to a fresh empty local database with{" "}
                  <code>
                    pg_restore --exit-on-error --no-owner --no-acl -h localhost
                    -d empty_test backup.dump
                  </code>
                  . Remove the decrypted file after testing.
                </p>
              </details>
            </>
          )}
        </article>
      ))}
      {nextCursor && (
        <a href={`?section=backups&cursor=${nextCursor}`}>Older backups</a>
      )}
    </section>
  );
}
