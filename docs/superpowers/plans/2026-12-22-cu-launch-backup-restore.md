# CU Launch PostgreSQL Backup and Restore Implementation Plan

> Execute the tasks in order using the superpowers:executing-plans skill. Each phase has its own rollout gate.

**Goal**  Give CU Launch app owners a portable, tested PostgreSQL recovery copy through the web and Codex, then add a controlled way to restore production.

**Architecture**  CU Launch records backup requests and schedules in the portal database. A dedicated Azure Container Apps Job consumes requests through Service Bus, exports the recorded app database, and stores encrypted archives in private Azure Blob Storage. A separate restore worker and approval workflow arrive in phase two.

**Stack**  Next.js, Prisma, CU Launch MCP, Azure Container Apps Jobs, Service Bus, Blob Storage, Key Vault, `pg_dump`, and `pg_restore`.

**Requirements**  [Ticket 31335802](https://cedarville.teamdynamix.com/TDNext/Apps/634/Tickets/TicketDet?TicketID=31335802), [CU Launch publishing-worker pattern](../../portal/publishing-worker.md), and [web and Codex plugin operations](../../portal/codex-workspace-plugin.md).

## Constraints and pilot policy

- Keep existing PostgreSQL network controls. Verify the worker can use the existing Azure route without a database firewall change. Users get an archive through CU Launch and require neither a production database login nor Azure resource access.
- Use the recorded app-to-database binding and verify it at execution. Use dedicated PostgreSQL read privileges for the source app and separate Azure identities for storage and key operations. The backup worker never uses the shared publisher database admin credential. If a binding is ambiguous or effective permissions allow reading another app's data, fail the pilot gate.
- Assign backup initiation, schedule management, and download to current app owners for the pilot. CU Launch Operations owns monitoring, credential provisioning, key recovery, and the restore drill. Confirm who at CTL may retain a copy and what approved device, transfer method, and key-recovery path they will use. CTL validates the recovered data.
- Propose nightly UTC backups and 30-day cloud retention for the pilot. Confirm the acceptable data-loss window, retention, and local-copy policy with CTL before enabling the schedule. Design schedules as one daily UTC time per app with pause and resume.
- Keep dumps, credentials, sensitive row values, and bearer download links out of logs, chat, GitHub, and tickets. A downloaded copy must remain encrypted and recoverable outside the storage account. Preserve the decryption material and format documentation needed for retained backups.

## Phase one · Backup, download, and isolated restore

### 1. Backup records, authorization, and scheduling

**Files**  Add Prisma models and migration under `prisma/`, and place shared request, schedule, and authorization logic under `src/features/database-backups/`. Use `src/features/publishing/worker-lease.ts` and the publishing runbook as references for durable claims and recovery.

- [ ] Persist an app-scoped schedule, backup operation, and archive record. Record the actor or schedule trigger, UTC request and snapshot times, source binding, status, failure category, and expiry. Associate completed artifacts with the operation and keep storage locators out of public responses.
- [ ] Implement shared entry points `requestDatabaseBackup(actor, { appId, idempotencyKey })`, `setDatabaseBackupSchedule(actor, { appId, enabled, utcTime, idempotencyKey })`, and `listDatabaseBackups(actor, { appId, cursor })`. Return safe status and archive metadata. Recheck current ownership for reads, writes and replays. Resolve the source from the portal record.
- [ ] Use the committed backup operation as an outbox record. Send only its ID to Service Bus. Use a fenced worker lease, a unique schedule occurrence per app and UTC due time, and one running backup per app. Reconcile missed delivery and expired claims. Coalesce missed scheduled runs into one current backup. Pause scheduling if the app loses eligibility or the schedule's owner loses access.
- [ ] Test foreign-app denial, revoked-owner replay, duplicate requests, simultaneous manual and scheduled work, missed scheduler ticks, and a late worker that has lost its lease.

### 2. Export and retain a single-app archive

**Files**  Add the worker entry point under `src/features/database-backups/`, image under `workers/database-backup/`, and Bicep under `infra/database-backup-worker/`. Add worker build and preflight support to the existing package scripts and extend the worker preflight selector with `database-backup`.

- [ ] Provision a dedicated job, queue, private storage, managed identities and narrowly scoped secret/key access. Give the backup process access to the app-specific export login through Key Vault. Verify effective PostgreSQL privileges, including access through `PUBLIC` grants, sequence and large-object access as applicable, and complete row coverage where RLS is in use.
- [ ] Create a consistent custom-format dump of the whole app database with PostgreSQL tools compatible with the source major version. Bound concurrency, lock waits, execution time, temporary storage and archive size. Record the actual snapshot UTC time, PostgreSQL major version, known app revision or schema version, and required extensions. Document target ownership and grants separately from source cluster roles and credentials.
- [ ] Encrypt the archive before upload using an approved portable envelope and include integrity and provenance metadata. Use a separate operation-specific object per worker claim. Publish READY only after the uploaded object has been verified and the active claim still owns the operation. Clean up partial uploads and expire archives under policy while retaining audit metadata. Alert Operations when scheduled backups fail or become stale.
- [ ] Verify on disposable PostgreSQL that an active app remains readable and writable during export, the archive includes only the selected app data, and it restores with the documented tooling. Exercise corrupt objects, failed uploads, key denial, oversized dumps, lease expiry during upload, and expiry or deletion during download. Gate pilot rollout on evidence that extraction works with the read-only login and carries acceptable load on the shared server.

### 3. Web and Codex downloads and controls

**Files**  Extend `src/app/download/[requestId]/page.tsx` with a Backups section and add an authenticated download route under that app. Use `src/features/portal-mcp/tools/`, `src/features/portal-mcp/tool-catalog.ts`, the workspace plugin package, and `docs/portal/codex-workspace-plugin.md` for the Codex entry point and release contract.

- [ ] Add **Back up now**, schedule and pause controls, status/history with snapshot and expiry times, and download for ready archives. Use the shared service for every action. A download request checks the current owner, the app and archive association, and retention state at download time, then streams the encrypted artifact as an attachment from the authenticated portal route. Prevent shared caching and audit authorization decisions without logging artifact contents.
- [ ] Register `request_app_database_backup`, `set_app_database_backup_schedule`, `list_app_database_backups`, and `get_app_database_backup_download`. Codex returns an ordinary CU Launch URL that requires sign-in and authorization when opened. The portal route delivers the file. Provide version-matched local restore and decryption instructions through the Backups page and workspace plugin.
- [ ] Verify from both entry points that an authorized owner can request a backup, manage the same schedule, see the same state, and obtain the same archive. Verify that collaborator/foreign users, revoked owners, unauthenticated link recipients, and anyone using an expired archive cannot download it. Check deployed MCP discovery, package sync, and a fresh Codex chat.

### 4. Badgeboard pilot and ticket acceptance

- [ ] Roll out to an allowlisted disposable app first, then to Badgeboard. Run one on-demand backup and observe one scheduled run. Exercise the actual web and Codex download paths and match the downloaded archive to its recorded integrity metadata.
- [ ] Decrypt and restore the **exact downloaded archive** to a fresh, isolated PostgreSQL target with the documented tools and required extensions. Run with stop-on-error behavior. Use separate test credentials and disable production integrations and outbound actions. Verify schema and relationships along with review history, checklist findings, badge decisions, revision notes, and reviewer tasks. Record restore duration and any external files or services the dump cannot recover.
- [ ] Transfer the dated encrypted copy to the approved CTL custodians through the authorized channel. Verify a custodian can use the documented decryption and recovery procedure without contacting production PostgreSQL. Record the artifact identifier, validation evidence, owners, agreed cadence, and restore-drill schedule. The pilot is complete when CTL confirms the recovered app data and can retain a usable recovery copy. Dispose of temporary recovery resources and decrypted files under the agreed policy.

**Release gate**  Pass targeted authorization, job and PostgreSQL integration tests, `npm run build`, and `npm run preflight:workers -- database-backup` after adding that selector. Verify both live surfaces, the scheduled run, the isolated restore, and CTL delivery. Add a user-facing `Release-note:` to the phase-one release commit and update the plugin operations guide and operator runbook. Phase one ships without production restore or archive upload endpoints.

## Phase two · Production restore

### 5. Prepare a restore with explicit approval

**Files**  Add an independently deployable restore worker under `workers/database-restore/` and `infra/database-restore-worker/`. Extend `src/features/database-backups/` with restore state and provenance verification. Wire owner controls and operator approval into App details, admin recovery, and the Codex catalog.

- [ ] Add `prepare_app_database_restore` and status readback. Accept an eligible cloud archive or a locally re-uploaded CU Launch archive with verified integrity, app provenance and decryption. Send uploads through an authenticated portal route to private staging. Restrict uploads to CU Launch-generated artifacts for the same app. Keep user-created dumps in isolated testing environments. [PostgreSQL restore trust model](https://www.postgresql.org/docs/16/app-pgrestore.html)
- [ ] Restore into an isolated replacement database with separate credentials and validate it against the currently deployed app version, schema and required extensions. Keep the active app on the original database during preparation. Record the source backup time, target, validation results, projected data loss, and expected cutover interruption.
- [ ] Require owner reauthentication and explicit confirmation, then independent CU Launch operator approval. Bind both decisions to the exact app, current database binding, archive digest and prepared replacement, with expiry. Recheck permissions and state at cutover. Codex can initiate preparation and link to the authenticated approval experience.
- [ ] Test cross-app archives, tampering, expired or repeated approvals, actor access revoked mid-flight, incompatible schema and a changed production binding after approval.

### 6. Cut over, verify, and exercise rollback

- [ ] Acquire the per-app lifecycle lock and coordinate with publishing, repair, environment updates, and deletion. Pause writes and background jobs, wait for active writers to drain, and take a fresh encrypted dump of the original live database. Block cutover unless the recovery artifact is durable and validated. Confirm the pre-restore copy has its own retention window.
- [ ] Switch the app's managed database binding and its Key Vault-backed runtime connection as a resumable, audited operation. Verify the app is connected to the replacement before resuming writes, and reconcile partial provider failures before allowing retries. Ensure publish, repair, future backups, and scoped deletion resolve the new active binding. Keep the original database through the rollback window with restricted access.
- [ ] Verify app health and representative application reads and writes. Exercise rollback before writes resume and rehearse the operator decision for reconciling new writes if rollback is needed later. Cover failure after backup, partial configuration switch, crash before verification, concurrent lifecycle operations, and safe cleanup of the retired database.
- [ ] Run a disposable-app end-to-end drill for cloud restore, verified re-upload, accidental double submission, failed validation, and cutover rollback. Record downtime and recovery time. Enable production restore only after the drill, access review, worker preflight, and web/Codex verification pass.
