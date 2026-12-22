# CU Launch PostgreSQL backup pilot

App owners open **App details → Advanced → Backups**. On-demand requests enter a durable queue. The scheduler checks every minute, including for interrupted work, even when daily backups are off. The pilot permits three manual requests per hour and one active backup per app. Daily backups use UTC. A missed schedule produces one current backup. Cloud copies expire after 30 days. Azure lifecycle deletion runs asynchronously.

## Enroll an app

1. Apply migration `20261222221500_database_backups` to the portal. Deploy `infra/database-backup-worker/main.bicep` with the portal runtime principal and the existing environment, Service Bus, registry and pull identity names. The default deployment provisions storage with anonymous and shared-key access disabled, a queue, identity and a credential vault. It starts no jobs. The portal has blob reader access and the worker has blob contributor access on the backups container. Both use managed identity over HTTPS.
2. Operations creates a dedicated portal database login and assigns the group from [portal-grants.sql](../../workers/database-backup/portal-grants.sql). Store its TLS connection string as `backup-portal-url` in the dedicated credential vault. Only place worker-readable secrets in this vault. If portal admission uses groups, configure the worker's existing directory client settings through the secret mapping so revocation can be checked. Missing admission evidence blocks export.
3. In the selected application's managed database provision a unique `backup_...` login with no role memberships or administrative attributes. Grant CONNECT, USAGE on application schemas and SELECT on all required tables, sequences and large objects. Include future objects in the schema owner's default privileges. Check effective PUBLIC grants, column grants and security-definer functions. Run [check-other-database.sql](../../workers/database-backup/check-other-database.sql) with `psql -X -v ON_ERROR_STOP=1 -v export_login=backup_example` in every other app database from the existing authorized Azure administration environment. Require every result to be true. Repeat after privilege changes. The pilot rejects row security, foreign tables, broad role membership and unsupported PostgreSQL versions. Keep the publisher admin credential out of both jobs. Store the dedicated export password in the backup credential vault.
4. Operations designates a recovery custodian. Generate an age X25519 recipient using `age-keygen -pq=false -o key.txt` with age 1.4 on an approved recovery system. Escrow the identity separately from the worker, portal, logs and archives. Retain old keys through the lifetime of all downloaded copies. Use only the public recipient from `age-keygen -y key.txt` in deployment settings.
5. Configure the same approved mapping in the jobs' `sources` parameter and the portal's `BACKUP_SOURCES` JSON setting. Use the actual immutable app ID and recorded group, server and database. The portal also needs `BACKUP_STORAGE_ACCOUNT` from the deployment output. Keep schedules disabled for Badgeboard pending CTL agreement. Configure only disposable apps with schedules enabled for the initial drill.

```json
{
  "exampleAppId": {
    "server": "example-server",
    "group": "example-group",
    "database": "example_database",
    "login": "backup_example",
    "recipient": "<approved age1 public recipient>",
    "schedules": false
  }
}
```

6. Run `npm run preflight:workers -- database-backup`. Build the reviewed image in the private registry and pin its sha256 digest as `imageDigest`. Set `exportSecretNames` to a mapping such as `{"BACKUP_PASSWORD_backup_example":"backup-example-password"}`. Use secret names only. Configure the worker Log Analytics workspace and Operations action group IDs. Set `deployJobs=true` and redeploy. Verify role propagation, scheduler heartbeat, job success, and alert routing. Any failed export, missing heartbeat or scheduled backup older than 26 hours warrants investigation. Inspect sanitized failure categories and the operation ID. Disable intake by removing enrollment from both surfaces and jobs, then drain outstanding work before removing privileges.
7. Validate on a disposable app first. Check owner access on both surfaces, denial for another user, repeated UUID handling, one manual and one scheduled result, and refusal of a corrupt archive. Verify the [plugin release](codex-workspace-plugin.md) and fresh-chat visibility. An enrolled owner must run the production pilot. An administrator cannot download on the owner's behalf.

## Isolated recovery

The PostgreSQL 16 job holds a read-only snapshot during export, encrypts the custom dump with age and verifies uploaded bytes before marking it ready. The pilot limits encrypted output to 128 MiB and export time to ten minutes. The portal checks the recorded ETag before streaming a file. Expected extensions, column schema digest and SHA-256 for the encrypted file are in the backup history. Preserve these together with the app revision and the key reference in the recovery record. External files, server roles, app secrets and integrations need separate recovery arrangements.

Download the same archive from the portal or the authenticated Codex link on an approved isolated host. Check the encrypted file against the recorded digest. Provision a fresh, empty PostgreSQL 16 database with the listed extensions and an unprivileged test owner. Disable all production integrations, outbound actions and automatic migrations. Confirm the test server and database name before running the commands.

```sh
shasum -a 256 FILE.dump.age
age -d -i key.txt -o backup.dump FILE.dump.age
pg_restore --exit-on-error --no-owner --no-acl -h localhost -d empty_test backup.dump
```

Recreate test-only grants. Verify Badgeboard review history, checklist findings, badge decisions, revision notes, reviewer work and their relationships. Record counts and timing without copying sensitive records. Remove temporary plaintext and the isolated instance. Obtain CTL confirmation of recovery, authorized handoff, retention, cadence and future drills before closing [ticket 31335802](https://cedarville.teamdynamix.com/TDNext/Apps/634/Tickets/TicketDet?TicketID=31335802).

## Repeatable synthetic test

Use a disposable, socket-only PostgreSQL 16 cluster with a private directory matching `/private/tmp/launch-db.XXXXXXXX`, bootstrap user `backup_test`, and a migrated database named `backup_drill`. Put the PostgreSQL 16 binaries and age 1.4 on PATH. Set `BACKUP_TEST_SOCKET` to that directory and `DATABASE_URL` to `postgresql://backup_test@localhost/backup_drill?host=` followed by that directory. Set `BADGEBOARD_MIGRATIONS` to a reviewed checkout's `db/migrations` directory to exercise the real schema. Otherwise the test uses a reduced fixture. Run `npm test -- src/features/database-backups`. The test creates synthetic roles and databases, substitutes in-memory blob storage, and checks a downloaded file using real age and PostgreSQL tools. Destroy that temporary cluster after the test.

## Synthetic drill record · December 22, 2026

The isolated test used the 14 migration files from Badgeboard revision `694eca6d0804db2ddc18c36655e14295ce5a8288`, skipping the initial course seed. It exercised both daily and manual requests on synthetic records. All four Codex handlers used the same owner and schedule as the portal. A test login opened the returned portal route. The encrypted bytes matched the recorded SHA-256. Decryption and restoration into a new PostgreSQL 16 database as its non-admin owner took 48 ms on this small fixture. The joined history, checklist, decision, revision, reviewer task and event assertion passed. Use `--disableConsoleIntercept` with Vitest to capture timing. Production recovery time remains unknown.

A separate temporary Azure job exercised a synthetic encrypted dump with managed identity, private blob upload and download, byte comparison, restore, row validation, blob cleanup and queue delivery. The job was removed. [Worker preflight results](https://github.com/cedarville-university/cu-app-portal/actions/runs/51190207590) cover the backup, publishing and import images.

Neither drill used production records. Before ticket acceptance, record the live source binding check, approved recipient and destination, archive ID and digest, actual download and recovery results, and CTL sign-off. Leave Badgeboard scheduling off until CTL agrees to the schedule and retention.
