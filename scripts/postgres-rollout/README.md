# Migrate one existing PostgreSQL app

One login runs the app and Prisma Migrate. The publisher keeps database ownership.
The app owns its tables and enums. This is an operator procedure for a standard
Prisma app with an existing Key Vault reference. No step here deploys portal code.

## Start on a new machine

Use a POSIX shell with Node 24.5+ (including npm), Python 3.9+ and PostgreSQL 16
server and client tools on PATH. Run as an ordinary user. From the repository root:

```sh
npm ci
npm run build:publish-worker
python3 -B scripts/postgres-rollout/rehearse.py
```

This runs all five phases on a disposable local Unix socket with synthetic tables,
a fake vault and simulated TLS flags. It exercises the built worker's login code.
Live TLS, Azure, backup integrity and any app-specific startup behavior still need
separate checks. Review [provisioning](../../src/features/publishing/azure/postgres.ts)
and [backups](../../docs/portal/database-backups.md) if behavior has changed.

For live work verify Azure CLI subscription, GitHub CLI read access to the app repo,
the CU Launch admin connection, network access and the operator's authorization.
Use a private directory **outside Git** per app. Never copy a token, password, raw
app settings, job dump, backup, sign-in cache or customer data into this repository.

## Before downtime

1. Match the CU Launch app ID to the live site, identity, vault and database.
   Record site health, resolved secret name and successful deployment SHA.
   Verify the site alone uses this vault and the old database URL. Review any
   secondary database settings, slots, active publishes, background jobs and
   startup scripts. Check capacity, public grants and open sessions. Investigate
   mismatches before stopping anything.
2. Compare the deployed Prisma schema, migration files and startup command to
   live metadata. This worker expects plain public tables, the standard AppSetting
   write shape and Prisma ledger, optionally enums. Treat sequences, custom
   grants, extra schemas, unusual types, triggers, seed scripts and custom apps
   individually. Rehearse relevant differences on synthetic data first.
3. Copy [example.json](example.json) to `plan.json` in the private directory.
   Replace **all** examples. Use the database OID, publisher role, job's managed
   identity client ID, vault name, server short name, actual connection limit and
   sorted exact identifiers. Include the ledger table and all its columns in
   the totals. Each ledger pair is the directory name and SHA-256 of the exact
   deployed migration.sql bytes. Count other connectable, non-template databases
   including postgres and excluding the Azure service databases. Use trusted
   operator inputs only. The plan must stay identical for all phases.
4. Request a fresh CU Launch admin maintenance backup with a new idempotency key.
   Reuse the key if the request outcome is unclear. Verify that exact archive
   is READY, has a valid digest and positive byte count. Record only `appId`,
   `id`, `status`, `bytes` and `snapshotAt` (ISO UTC) in private `backup.json`.
   The cut preparation checks a 20-minute window. Refresh if needed.
   Leave archive and recovery material in CU Launch.

## Prepare and verify each execution

The helpers **do not start jobs or change App Service**. Each request is for a
single execution of a previously approved job. Review the installed worker image
and command first. The publisher uses the bundled module at `/app/dist/main.js`
and its named functions. Rehearse the matching revision if it has changed.

Create private `publisher.json` and `observer.json`. For each job supply only
`name` (container name), `image` (reviewed registry image pinned by
`@sha256:…`) and `secretRef` (existing job reference to the publisher password).
The observer needs Node and pg plus read access to session metadata. It receives
only a password reference. Confirm the publisher job uses the expected database
server, admin role and identity. Never modify a persistent job definition.

For each phase in order, set `work` to the absolute private directory, `phase`
to the phase name and `job_id` to the intended job's full ARM ID. Use the observer
job only for `observe`. From the repository root:

```sh
umask 077
python3 -B scripts/postgres-rollout/prepare.py "$work" "$phase"
```

Review the generated file, target, unique tag and printed SHA-256. Record the
digest privately and check it again before use. The next command starts the
execution. Run it once, only at the corresponding point in the sequence below.

```sh
az rest --method post \
  --url "https://management.azure.com${job_id}/start?api-version=2025-07-01" \
  --body "@$work/$phase-request.json" --headers Content-Type=application/json \
  --query id -o tsv > "$work/$phase-execution.txt"
```

Use the returned execution ID and Log Analytics workspace GUID to collect
results. Keep the matching request file. Collection can be retried on the same
execution if logs arrive late. Check the phase receipt before proceeding.

```sh
python3 -B scripts/postgres-rollout/collect.py "$work" "$phase" \
  "$(cat "$work/$phase-execution.txt")" "$workspace"
```

| Phase | Operator action and required evidence |
| --- | --- |
| `inspect` | Keep the app online. Verify legacy binding, backup reader, schema, ledger, secret versions and peer grants. Investigate any unexpected client. |
| `cut` | Recheck backup, site identity, deployment, resolved old reference and health. Stop only this site, verify Stopped and drain sessions. Run once. Require committed ownership, rolled-back write/read and DDL, own TLS login, no other CONNECT rights and direct postgres denial with 42501. |
| `observe` | Start the observer first. Wait for its tagged monitor event. While it runs, recheck the stopped site and old binding. Switch only DATABASE_URL to the versionless CU-LAUNCH-DATABASE-URL reference in that app's vault and start it. Check resolution, warm health and the dedicated TLS session. Avoid other test connections during observation. |
| `retire` | Only after verified startup, confirm no other client depends on the old secret. Disable the inspected DATABASE-URL versions only in this vault. Retain them for recovery. |
| `confirm` | Require successful credential reuse, zero enabled old versions, one active new version, unchanged peer grants and backup read access. Recheck app health and the resolved reference afterward. |

Keep a private record of the backup, deployment, execution IDs, stop and health
times, checks and any exceptions. A static HTTP 200 alone cannot prove database
access. If a session is missed, leave the old versions enabled and inspect the
startup timing. Preserve earlier receipts and use a new tag for a fresh read-only
observation. Do not repeat a committed cut.

## If something fails

Reconcile actual database markers, role, owners, vault versions, site state and
execution logs first. PostgreSQL and Key Vault have separate commit boundaries.
If the transaction rolled back and the original reference is unchanged, restore
the site's prior running state. If the cut committed, verify the new login and
binding before continuing. Preserve the old versions until recovery is clear.
Do not blindly replay a mutation, delete data, restore a backup or rotate a shared
credential. Log app-specific blockers privately. Proceed to another app only
when the current app is safe and shared prerequisites are healthy.
