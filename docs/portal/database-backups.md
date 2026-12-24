# CU Launch PostgreSQL backup pilot

App owners open **App details → Advanced → Backups**. On-demand requests enter a durable queue. The scheduler checks every minute, including for interrupted work, even when daily backups are off. The pilot permits three manual requests per hour and one active backup per app. Daily backups use UTC. A missed schedule produces one current backup. Cloud copies expire after 30 days. Azure lifecycle deletion runs asynchronously.

## Administrator maintenance backup

For an app owned by someone else, open **Admin → Apps → select app → Database backup**. Confirm the target and authorize one backup. Refresh status until the exact request shows READY. In Codex use the same request and list tools under an authenticated portal administrator account. Record the ID, UTC snapshot, encrypted length, digest and expiry. READY means the worker downloaded the uploaded ciphertext and verified its length and SHA-256. A separate restore drill is needed to prove recoverability.

The owner’s backup history labels the copy **Administrator backup**. The job retains the owner in `DatabaseBackup.actorId` for owner authorization and custody. The server records the actual requester in the admin request key and a transactional `ADMIN_DATABASE_BACKUP_REQUESTED` audit event. Worker admission rechecks both identities while the request is active. Admins only see their own maintenance receipts. Owner downloads, key access and schedules stay unchanged. The existing one-active-job and three-per-hour app limits include maintenance requests. A backup does not freeze writes or authorize a cutover.

## Automatic provisioning

Managed PostgreSQL owners see Backups under Advanced. A new app has no schedule. Only an explicit owner change enables daily runs. The Badgeboard schedule remains on hold. A missing server, ambiguous binding or denied identity blocks export. Neither user interface accepts database locations, role names or keys.

1. Apply the portal migrations, including `20261223144500_automatic_backup_access`. Deploy the base resources in `infra/database-backup-worker/main.bicep` with jobs off, then `provisioning.bicep` for the recovery vault and vault-scoped write-only secret grants.
2. For a new environment only, deploy and run `bootstrap.bicep` with the reviewed private image digest. The job uses the existing publishing identity and portal connection reference to apply `portal-grants.sql` and store the dedicated worker connection as `backup-portal-url`. Verify success, then remove the bootstrap job. Do not rerun to rotate an existing login.
3. Configure the portal's `BACKUP_SERVER`, `BACKUP_GROUP`, `BACKUP_STORAGE_ACCOUNT`, and `BACKUP_SCHEDULE_HOLD` (comma-separated app IDs) to match the jobs. Set `BACKUP_JOB_IDENTITIES` to the comma-separated object ID/client ID pairs of the backup and provisioning identities. The managed directory API must be enabled. Only those identities can request an owner admission check. Set the same server, group, audience and hold in the worker template. Keep the hold for Badgeboard pending CTL approval.
4. Run `npm run preflight:workers -- database-backup`, build the image in the private registry, scan it, and deploy `main.bicep` with the immutable digest, `deployJobs=true`, the logs workspace and approved Operations action group IDs. Monitor scheduler and provisioner heartbeats, failures and stale schedules. If no action group is configured, monitor Azure Monitor alerts directly.
5. Verify an owner request, readback and download. The separate publisher job refreshes read grants on each request, checks other databases and issues a 30-minute login scoped to the recorded binding. The export worker receives no publisher credential. The scheduler sends only prepared operations to Service Bus. Jobs poll every minute even with all daily schedules off. A new grant or object in a different database that permits cross-app reads blocks the next export. Investigate failed isolation checks before retrying.
6. Each automatic backup uses a fresh age X25519 key. The private identity is held in the separate recovery vault under `key-` plus the SHA-256 hex digest of the public recipient string (without newline). For manual recovery, scope custodian access to that exact key. Keep keys through the lifetime of retained copies. The worker vault contains only the portal login and temporary export credentials with public recipients. Never place private keys or plaintext in logs or support tickets.

The optional legacy `BACKUP_SOURCES` map continues to override automatic provisioning for explicitly configured entries. Leave it empty for new deployments. Disable automatic access by removing the server setting from the portal and jobs. Drain in-flight requests first.

## Owner key download

For automatically provisioned archives, choose **Get decryption key** beside a ready backup, or open the Codex `recoveryUrl` in a trusted browser. Check the date and backup ID. Sign in again with Microsoft, acknowledge the data exposure and confirm within five minutes. Leave this tab open while the job runs. Store the downloaded `<backup ID>.key.txt` securely, separate from the encrypted file. Only the browser that confirmed can decrypt the response. The delivery is single use. A downloaded key can open its archive repeatedly, including after cloud expiry. If you lose the file, repeat verification before the archive expires. Legacy recipients require Operations assistance.

Deploy migration `20261223211500_owner_key_release` and the portal first. Run the **Deploy backup key release** workflow from main or deploy `infra/database-backup-worker/key-release.bicep` to the backup resource group, using the managed directory audience and scanned runtime digest. Set the portal's `BACKUP_KEY_JOB_IDENTITY` to its `expectedIdentity` output. The dedicated job has get-only permission on the recovery vault and no database or archive credentials. Only its application token can claim an approved release. To suspend self-service, clear that portal setting, stop the job and revoke its vault role. Clean up expired release rows after suspension. Backup schedules are independent.

The portal checks the Entra authentication time, owner, current app binding, archive digest, expiration and browser cookie. A fresh sign-in can approve one release. The job verifies that the private identity matches the recipient and wraps it for the browser’s temporary public key. Audit events record sign-in requests, confirmations, vault reads, deliveries and failures by ID. A delivery event means the encrypted response was issued. It cannot establish that the browser saved a file. Never paste keys into chat or logs. If Entra omits the authentication time, recovery fails closed.

## Isolated recovery

The PostgreSQL 16 job holds a read-only snapshot during export, encrypts the custom dump with age and verifies uploaded bytes before marking it ready. The pilot limits encrypted output to 128 MiB and export time to ten minutes. The portal checks the recorded ETag before streaming a file. Expected extensions, column schema digest and SHA-256 for the encrypted file are in the backup history. Preserve these together with the app revision and the key reference in the recovery record. External files, server roles, app secrets and integrations need separate recovery arrangements.

Open **Restore locally** in backup history or **Decrypt and restore locally** on the key page. In Codex use the download tool’s `localRestore` commands. Download the encrypted archive and matching key into a new private folder outside cloud sync on an approved isolated machine. Open a terminal in that folder. The portal fills in the actual filenames. Adjust them for any browser renames.

| Platform | Install [age](https://github.com/FiloSottile/age#installation) | Check the encrypted file |
| --- | --- | --- |
| Windows PowerShell | `winget install --id FiloSottile.age` then reopen PowerShell | `(Get-FileHash -Algorithm SHA256 -LiteralPath "FILE.dump.age").Hash` |
| macOS Terminal with Homebrew | `brew install age` | `shasum -a 256 "FILE.dump.age"` |
| Ubuntu 22.04+ or Debian 12+ | `sudo apt update && sudo apt install age` | `sha256sum "FILE.dump.age"` |
| Fedora | `sudo dnf install age` | `sha256sum "FILE.dump.age"` |

Check `age --version`. Compare the SHA-256 value with the backup digest, ignoring case. Stop on a mismatch. Decrypt with `age --decrypt -i "BACKUP_ID.key.txt" -o "BACKUP_ID.dump" "FILE.dump.age"` after replacing filenames and checking that the output file does not exist.

Install the matching [PostgreSQL](https://www.postgresql.org/download/) version with command-line tools and the listed extensions. Disable integrations, external actions and automatic migrations. Verify that 127.0.0.1 port 5432 reaches the isolated instance with no forwarding. Replace `local_user` with a non-admin local role allowed to create databases. Run each command separately. Stop on any error, including an existing database. Only restore to the database just created.

```sh
createdb -h 127.0.0.1 -p 5432 -U local_user -T template0 empty_test
pg_restore -h 127.0.0.1 -p 5432 -U local_user --exit-on-error --single-transaction --no-owner --no-acl --no-tablespaces -d empty_test "BACKUP_ID.dump"
psql -h 127.0.0.1 -p 5432 -U local_user -X -d empty_test -c "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_type = 'BASE TABLE' ORDER BY 1, 2;"
```

Store the key separately from the encrypted file after use. Recreate test-only grants. Verify Badgeboard review history, checklist findings, badge decisions, revision notes, reviewer work and their relationships. Record counts and timing without copying sensitive records. Remove temporary plaintext and the isolated instance. Obtain CTL confirmation of recovery, authorized handoff, retention, cadence and future drills before closing [ticket 31335802](https://cedarville.teamdynamix.com/TDNext/Apps/634/Tickets/TicketDet?TicketID=31335802).

## Repeatable synthetic test

Use a disposable, socket-only PostgreSQL 16 cluster with a private directory matching `/private/tmp/launch-db.XXXXXXXX`, bootstrap user `backup_test`, and a migrated database named `backup_drill`. Put the PostgreSQL 16 binaries and age 1.4 on PATH. Set `BACKUP_TEST_SOCKET` to that directory and `DATABASE_URL` to `postgresql://backup_test@localhost/backup_drill?host=` followed by that directory. Set `BADGEBOARD_MIGRATIONS` to a reviewed checkout's `db/migrations` directory to exercise the real schema. Otherwise the test uses a reduced fixture. Run `npm test -- src/features/database-backups`. The test creates synthetic roles and databases, substitutes in-memory blob storage, and checks a downloaded file using real age and PostgreSQL tools. Destroy that temporary cluster after the test.

## Synthetic drill record · December 22, 2026

The isolated test used the 14 migration files from Badgeboard revision `694eca6d0804db2ddc18c36655e14295ce5a8288`, skipping the initial course seed. It exercised both daily and manual requests on synthetic records. All four Codex handlers used the same owner and schedule as the portal. A test login opened the returned portal route. The encrypted bytes matched the recorded SHA-256. Decryption and restoration into a new PostgreSQL 16 database as its non-admin owner took 48 ms on this small fixture. The joined history, checklist, decision, revision, reviewer task and event assertion passed. Use `--disableConsoleIntercept` with Vitest to capture timing. Production recovery time remains unknown.

A separate temporary Azure job exercised a synthetic encrypted dump with managed identity, private blob upload and download, byte comparison, restore, row validation, blob cleanup and queue delivery. The job was removed. [Worker preflight results](https://github.com/cedarville-university/cu-app-portal/actions/runs/51190207590) cover the backup, publishing and import images.

Neither drill used production records. Before ticket acceptance, record the live source binding check, approved recipient and destination, archive ID and digest, actual download and recovery results, and CTL sign-off. Leave Badgeboard scheduling off until CTL agrees to the schedule and retention.
