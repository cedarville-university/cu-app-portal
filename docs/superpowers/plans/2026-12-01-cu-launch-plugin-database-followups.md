# CU Launch Plugin Database Follow-ups Implementation Plan

> **For agentic workers:** Use `superpowers:executing-plans` to implement this plan task by task unless the user selects another execution method. Steps use checkboxes for tracking. This document is a proposed plan; it does not authorize implementation, deployment, restarts, or deletion.

**Goal:** Make adding PostgreSQL to an existing CU Launch app observable, verifiable, recoverable, and clear about the application changes still required.

**Architecture:** Extend the existing setup, summary, recovery, log, and deletion services. Keep recorded state separate from fresh provider observations and application runtime evidence. Add a limited, authenticated application probe for database verification and a preview-bound operation for destructive cleanup.

**Tech Stack:** Existing Next.js/TypeScript portal, Prisma/PostgreSQL, Azure App Service/Key Vault, GitHub Actions, delegated Entra MCP authentication, Vitest, generated Next.js/MCP/FastAPI applications, and imported Express applications.

**Spec:** The eight suggestions supplied in this chat on December 1, 2026, evaluated below against repository HEAD `2586efa`. The interface choices in this document are recommendations, not previously approved product decisions.

## Evaluation and evidence

All eight suggestions are useful. Several need extensions to existing behavior rather than new infrastructure from scratch.

| Suggestion | Current evidence | Decision and priority |
| --- | --- | --- |
| Database state in `get_app` | `app-requests/portal-summary.ts` returns overall setup/publish state but no database summary or `add_app_database` next action. Effective selection includes template and legacy import defaults. | Accept, P0. Share selection and eligibility logic with the mutation; report recorded evidence and its age. |
| Safe database verification | Setup configures Key Vault-backed `DATABASE_URL`; preflight checks configuration, not an SQL connection from the deployed application. Generated FastAPI has a limited `/api/data-status` check, but there is no common authenticated MCP verification contract. | Accept, P1. Verify from the app runtime. Connectivity, synthetic persistence, and the application's actual workflows are separate claims. |
| Publish reconciliation | `publishing/recovery.ts` already reconciles recorded GitHub runs under worker leases. `checkAppHealth` handles FAILED/SUCCEEDED apps and skips active publishing. `get_publish_status` reads recorded state. Recovery can also requeue work. | Accept, P0. Expose a scoped inspection/reconciliation path that cannot requeue or dispatch. Preserve worker fencing. |
| Owner startup diagnostics and recovery | `admin_debug_app` and `admin_get_app_logs` require ADMIN in adapters and services. Scoped health checking exists in the portal UI. No restart MCP tool is registered. | Accept, P1. Add owner/admin diagnostics and a separately requested, scoped restart. Do not weaken administrator discovery tools. |
| Explicit addition outcomes | `addAppDatabaseForActor` preserves an already-ready database but returns only `{ status }`. `executeIdempotentMutation` returns the stored value without replay metadata. The adapter emits the same response shape for all successful paths. | Accept, P0. Return the database transition separately from fresh execution versus cached replay. |
| Stack-specific integration handoffs | `applicationGuidance` already covers server-only access, migrations, manifest updates, local testing, and separate publishing. Generators already implement stack-specific database variants. | Accept as an enhancement, P1. Reuse those variants and inspect actual repository dependencies; do not overwrite customized code. |
| Disposable-app cleanup through MCP | Portal UI deletion already supports portal/GitHub/Azure scopes and app-specific database, vault, identity, and MCP identity cleanup. MCP has no preview/delete tools. Some provider DELETE helpers accept HTTP 202 as success. | Accept, P2. Extract a shared service, bind deletion to an exact preview, and distinguish accepted deletion from verified removal. |
| Releases and tool-catalog refresh | Source package is `1.0.7+codex.20261130`; MCP serverInfo is `1.4.0`. Different version domains are legitimate but lack a shared release mapping. The skill lists 23 tools; the operations guide lists 22. This chat exposes `add_app_database`. | Accept, P0 release requirement. Validate deployed schema, plugin package, and actual host visibility separately. This chat is evidence for this connection only. |

Owning source paths are under `src/features/` unless otherwise stated. The previous implementation plan is `docs/superpowers/plans/2026-11-30-add-app-database-mcp.md`.

The reported baseline startup failure cannot be diagnosed from these suggestions alone: no disposable app ID, failed run, or runtime logs were supplied. Capture those during the pilot; do not assume restart fixes the underlying cause.

## Approach and delivery order

Recommended: extend the existing services with additive contracts, then introduce the opt-in runtime probe. This preserves current authorization and recovery mechanisms and gives older applications an honest `UNSUPPORTED` verification result until their code is upgraded.

Alternatives considered:

- Documentation and plugin-prompt changes alone are cheap but cannot resolve stale publishing records, verify runtime SQL, or enforce deletion boundaries.
- Exposing administrator diagnostics or arbitrary Azure/SQL execution to owners would provide more flexibility but grants unnecessary power and makes secret handling and resource scope difficult to enforce.

Deliver in independently reviewable increments:

1. **State and outcomes:** Tasks 1–2, with Task 8's release contract introduced before the first rollout.
2. **Status recovery:** Task 3.
3. **Application readiness and operations:** Task 4 handoffs, Task 5 owner diagnostics/restart, then Task 6 runtime verification. The probe depends on the handoffs; basic diagnostics can ship earlier.
4. **Cleanup:** Task 7 after maintenance exclusion and operation tracking are proven. Apply Task 8 to every increment, not only the last release.

No elapsed-time estimates are assigned before the runtime-probe and durable-maintenance designs are validated. These are the two largest pieces; the P0 contract changes are substantially smaller.

## Global constraints

- Keep `add_app_database` provisioning-only: no code deployment, application schema creation, data migration, replacement app, or re-import.
- Preserve owner/collaborator/admin access for existing database addition. New startup diagnostics, restart, and deletion are owner/admin only initially; collaborators retain their existing tools.
- Recheck current access before returning cached mutation results and immediately before provider mutations. Tool annotations supplement server authorization.
- `get_app` and `get_publish_status` remain recorded reads. A separate explicit refresh may update observations, never dispatch/requeue/repair/restart.
- A ready existing database remains a provider-write-free no-op. Partial setup resources remain tracked for deliberate repair.
- Never return credentials, connection URLs, Key Vault secret values, bearer tokens, raw SQL errors, or complete environment dumps. Public setting names and bounded safe status are sufficient.
- Verification accepts fixed modes, not SQL, shell commands, URLs, table names, resource IDs, or credentials. Probe only the recorded, validated managed app hostname; reject redirects.
- Preserve normal public `/api/health` behavior. Database diagnostics must not make sign-in or ordinary health checks depend on SQL availability.
- Keep later publishing separately authorized and explain existing default-branch auto-deploy before application code is pushed.
- Update the workspace skill, generated/imported app-local handoffs, README, and operator docs with each affected release. User-visible implementation commits need `Release-note:` entries; do not commit `.generated/release-notes.json`.
- Preserve unrelated `.impeccable/` changes. This planning change makes no production calls or resource mutations.

## Review focus

1. Missing or malformed legacy configuration must produce an explicit unknown/action-required state, never a guessed database-ready state. Task 1 owns these tests.
2. Access revoked after initial execution must deny replay; a cached success is historical evidence, not a fresh health check. Task 2 owns these tests.
3. A newer publish, live worker lease, or changed target must prevent stale observations from overwriting state. Tasks 3 and 5 own these tests.
4. An older app, browser sign-in redirect, missing probe migration, or connection failure must not be reported as verified persistence. Task 6 owns these tests.
5. Resource drift, Azure HTTP 202, and partial deletion must not widen an approved target set or erase the remaining cleanup evidence. Task 7 owns these tests.

## Task 1: Expose database state and exact addition eligibility

**Modify:**

- `src/features/publishing/setup/database-addition.ts`
- `src/features/publishing/setup/repair-publishing-setup.ts`
- `src/features/publishing/setup/service.ts`
- `src/features/app-requests/portal-summary.ts`
- `src/features/app-requests/get-app-summary.ts`
- `src/features/app-requests/list-owned-apps.ts`
- `src/features/app-requests/get-app-summary.test.ts`
- `src/features/publishing/setup/repair-publishing-setup.test.ts`

**Create:** `src/features/publishing/setup/database-state.ts` and its tests.

**Interfaces:** Add `resolveAppDatabaseState(record)` and `getAddAppDatabaseEligibility(record)` as pure functions shared by the summary and mutation. Keep credential-bearing provider configuration out of both.

Proposed additive `PortalAppSummary.database` contract:

```ts
{
  provider: "none" | "postgresql" | "unknown";
  provisioningStatus: "NOT_SELECTED" | "NOT_PROVISIONED" | "PROVISIONING"
    | "READY" | "NEEDS_REPAIR" | "UNKNOWN";
  evidenceSource: "recorded_setup" | "provider_check" | "unknown";
  checkedAt: string | null;
  addDatabase: {
    allowed: boolean;
    operation: "PROVISION" | "NO_OP" | "RESUME" | null;
    reason: string | null;
    nextAction: string | null;
  };
}
```

`READY` means recorded infrastructure setup, not application connectivity. Existing consistent database metadata plus successful setup can be shown as `recorded_setup`; missing/conflicting evidence is `UNKNOWN`. Resolve defaults exactly as publishing currently does, including legacy imports, and extract that resolver so future changes cannot diverge. Return stable eligibility reasons for unsupported runtime, repository/preparation state, active publishing, setup conflict, malformed config, and deleted resources. An eligible ready database permits `NO_OP`; it does not advertise creation of a second database.

- [ ] Write failing tests for generated defaults, explicit `none`, legacy imports, malformed config, partial provisioning, pre-first-publish READY setup, active publish, committed versus uncommitted imports, and already-ready no-op. Assert no provider calls during `get_app`.
- [ ] Implement the shared resolver and eligibility policy. Keep atomic claim and current access checks authoritative: summary eligibility is advisory if state changes after the read.
- [ ] Include `add_app_database` in `allowedNextActions` only when allowed. Include an actionable reason when blocked; Task 3 adds `refresh_app_status` as the next action for a potentially stale publish.
- [ ] Extend the recorded projection using existing setup checks/timestamps. Where adding a database-specific provider check, use a server-side Azure database existence/status GET; never an SQL connection from the portal and never overall setup status alone as fresh verification.
- [ ] Run `npm test -- src/features/app-requests/get-app-summary.test.ts src/features/publishing/setup/repair-publishing-setup.test.ts src/features/publishing/setup/database-state.test.ts src/features/publishing/setup/service.test.ts` and the owned-app summary tests affected by the new projection.
- [ ] Commit with a user-facing release note describing visible database state and next steps.

## Task 2: Distinguish provisioning, no-op, repair, and replay

**Modify:** `src/features/portal-api/idempotency.ts`, `src/features/portal-api/idempotency.test.ts`, `src/features/publishing/setup/repair-publishing-setup.ts`, `src/features/portal-mcp/tools/add-app-database.ts`, their existing tests, and `src/features/portal-mcp/server.ts`.

**Interfaces:** Introduce `executeIdempotentMutationWithMetadata(options)` returning `{ value, operation: { id, execution: "EXECUTED" | "REPLAYED", completedAt } }`. Keep `executeIdempotentMutation(options)` as the existing value-only wrapper so other tools do not change behavior.

Return `additionOutcome: "PROVISIONED" | "ALREADY_ENABLED" | "REPAIRED" | "INCOMPLETE"` from the addition service and preserve existing `publishingSetupStatus`, `deploymentDispatched: false`, and guidance fields. `PROVISIONED` means this operation newly enabled managed PostgreSQL setup; it must not claim Azure physically created a new resource unless provider evidence establishes that. `REPAIRED` covers completing already-selected but incomplete setup. Execution/replay is a separate field because a replay can contain any original outcome.

- [ ] Write failing tests for each outcome, replay of each successful/incomplete result, identical-key/different-input conflict, concurrent identical requests, revoked access before replay, and old cached `{ status }` results.
- [ ] Implement metadata around the existing stored safe value. Calculate `REPLAYED` at retrieval time; never persist it as the original outcome. Preserve safe error behavior and the existing seven-day retention and three-per-hour addition limit.
- [ ] Handle older cache records conservatively: return `additionOutcome: null` plus legacy-result guidance rather than inventing a transition. `completedAt` is the stored operation completion time, not the replay time. Direct callers still receive their old value shape.
- [ ] Return the original outcome/time on replay and direct callers to `get_app` or explicit refresh for current state. Keep the pre-replay app authorization check.
- [ ] Run `npm test -- src/features/portal-api/idempotency.test.ts src/features/portal-mcp/tools/add-app-database.test.ts src/features/publishing/setup/repair-publishing-setup.test.ts src/features/portal-mcp/server.test.ts`.
- [ ] Commit with a release note describing clear database-addition results.

## Task 3: Add scoped publish observation and reconciliation

**Create:** `src/features/publishing/refresh-app-status.ts`, `src/features/portal-mcp/tools/refresh-app-status.ts`, and corresponding tests.

**Modify:** `src/features/publishing/recovery.ts`, `src/features/publishing/worker-lease.ts`, `src/features/publishing/app-health.ts`, `src/features/publishing/health-workflow.ts` where needed, `src/features/portal-mcp/server.ts`, and summary actions.

**Interfaces:** `refresh_app_status({ appId, attemptId?, idempotencyKey })` returns `{ outcome, observedAt, attemptId, workflow, health, app, deploymentDispatched: false }`. Outcomes: `RECONCILED`, `OBSERVED`, `BUSY`, `WAITING`, `ACTION_REQUIRED`, `SUPERSEDED`, `UNAVAILABLE`. Use Task 2 metadata; a new deliberate observation gets a new UUID. Existing recorded reads remain unchanged.

- [ ] Add failing tests for a completed successful run with healthy app and stranded DEPLOYING state, terminal-attempt/app mismatch, active worker lease, running workflow, failed workflow, missing run, provider outage, healthy old deployment, and a newer publish winning during observation.
- [ ] Extract the evidence and fenced settlement parts of recovery into an observation-only path. Do not expose `markFailed`, queue creation, retry, or requeue. Missing/ambiguous evidence returns `ACTION_REQUIRED`; it cannot trigger deployment.
- [ ] Limit the operation to the app's latest attempt. Verify recorded repository/workflow/run identity and available commit/deployment evidence; a healthy homepage by itself cannot settle an active attempt. If historical correlation is insufficient, return that limitation.
- [ ] Preserve live worker leases. An expired claim can be acquired using existing recovery fencing. A completed GitHub run with a still-live lease can be reported immediately, but settlement waits for the worker or lease expiry. Return `retryAfterSeconds` instead of overriding ownership.
- [ ] Apply the same current-state comparison and latest-attempt fencing to terminal mismatch settlement. Require run success plus fresh health before success; update the app and attempt atomically and recompute database eligibility.
- [ ] Audit observations/settlements and rate-limit provider refreshes per actor and app. Start with one fresh refresh per app per 30 seconds; return observation time on any throttled/cached result.
- [ ] Run `npm test -- src/features/publishing/refresh-app-status.test.ts src/features/publishing/recovery.test.ts src/features/publishing/app-health.test.ts src/features/publishing/worker-lease.test.ts src/features/portal-mcp/server.test.ts` plus the new adapter tests.
- [ ] Commit with a release note explaining that users can refresh finished publishing without redeploying.

## Task 4: Supply stack-specific database integration handoffs

**Create:** `src/features/publishing/setup/database-integration-guidance.ts`, its tests, and stack reference files under `plugins/cedarville-app-portal/skills/cedarville-app-portal-workspace/references/`.

**Modify:** `src/features/portal-mcp/tools/add-app-database.ts`, `src/features/generation/portal-skill.ts`, the workspace `SKILL.md`, `docs/portal/codex-workspace-plugin.md`, and generation/import guidance tests. Reuse `build-source-snapshot.ts`, `python-fastapi-source.ts`, and `mcp-server-source.ts` as the existing implementation references.

**Interfaces:** `buildDatabaseIntegrationGuidance({ framework, sourceOfTruth })` returns versioned structured guidance with `framework`, `inspectFirst`, `dependencies`, `migrations`, `startup`, `manifestChanges`, `localVerification`, `runtimeVerification`, and `publishPrerequisites`. Retain the existing `applicationGuidance` array for compatibility.

| Stack | Required handoff |
| --- | --- |
| Next.js | Reuse an existing PostgreSQL-capable data layer. For the current starter, add matching Prisma client/CLI, schema and checked-in migrations, build-time client generation, runtime migration command, and server-only database access. Keep migration tooling in the deployed package if startup invokes it. |
| MCP server | Apply the Next.js database steps while preserving Streamable HTTP and Entra validation. Keep SQL access and diagnostics outside public MCP tool capabilities unless separately designed. |
| Express import | Inspect its existing client/ORM, build output and package manager. Add a compatible PostgreSQL driver and versioned migration runner only if absent; include compiled migration assets and an explicit production migration/start sequence. Preserve sessions and OIDC behavior. |
| FastAPI | Reuse the existing driver/ORM; the generated baseline uses psycopg. Add versioned SQL migrations or the project's existing migration tool, package them, and define migration-before-server behavior with nonzero failure exit. Do not assume selecting PostgreSQL already created application tables. |
| Static/unknown | Return migration/action-required guidance. No automatic runtime/framework conversion. |

- [ ] Write failing guidance tests for all rows and for an existing database integration. Assert dependencies are inspection-led recommendations, not instructions to replace a working ORM.
- [ ] Include exact manifest changes: `defaults.azure.database.provider = "postgresql"`, `environments.production.databaseUrlAppSetting = "DATABASE_URL"`, and `DATABASE_URL` in `applicationSettings`. Preserve runtime/auth choices and set a localhost-only development example.
- [ ] Specify non-destructive versioned migrations, multi-instance migration locking, timeout/failure behavior, startup working directory, and a local clean-database-to-startup check. Avoid schema reset, production `db push`, and production-data copying.
- [ ] Update app-local documentation and instructions that still say no database; preserve custom instructions. Explain how to add Task 6's optional diagnostic route and migration when available.
- [ ] Run guidance tests plus `npm test -- src/features/generation/build-archive.test.ts src/features/generation/deployment-manifest.test.ts src/features/generation/mcp-server-source.test.ts src/features/generation/python-fastapi-source.test.ts src/features/repository-imports/publishing-bundle.test.ts src/features/repository-imports/publish-readiness.test.ts src/features/portal-mcp/plugin-package.test.ts`.
- [ ] Commit with a release note describing application-specific database setup guidance.

## Task 5: Provide owner diagnostics and a bounded restart

**Create:** `src/features/app-operations/authorization.ts`, `src/features/app-operations/diagnostics.ts`, `src/features/app-operations/restart.ts`, `src/features/app-operations/lease.ts`, MCP tools `get-app-diagnostics.ts` and `restart-app.ts`, and their tests.

**Modify:** Existing admin log provider/redaction modules for reuse, `src/features/publishing/azure/arm-client.ts`, `src/features/portal-mcp/server.ts`, `src/features/portal-api/rate-limit.ts`, `prisma/schema.prisma`, and a new migration. Queue/setup/environment/deletion entry points must participate in the shared maintenance exclusion before restart is exposed.

**Interfaces:**

- `get_app_diagnostics({ appId })`: owner/admin-only, bounded safe startup summary with collected time, App Service state, health, selected attempt, migration/startup failure categories, source availability, safe log excerpts and next actions. No global discovery or arbitrary provider target.
- `restart_app({ appId, idempotencyKey })`: owner/admin-only; returns operation metadata, `restartStatus: "ACCEPTED" | "RECOVERED" | "UNHEALTHY" | "UNKNOWN"`, health evidence/time, and `deploymentDispatched: false`.
- `AppMaintenanceOperation`: durable actor/app/target identity, operation kind, idempotency identity, lease token/expiry, phase, safe progress/result, and timestamps. Records must survive portal-record deletion. Task 7 reuses this operation record.

- [ ] Write failing owner/admin/collaborator/foreign-app tests, cursor/target drift and redaction tests, and a startup failure fixture. Use shared provider readers without bypassing the admin guard on existing tools; extract authorized target loading from provider access.
- [ ] Implement diagnostics with existing bounded log budgets and redaction plus allowlisted metadata. Show unavailable logging explicitly; do not silently enable logging or promise exhaustive secret redaction. Treat all excerpts as untrusted data.
- [ ] Implement durable maintenance exclusion: claim and publish/setup/environment eligibility must serialize through the same per-app gate. A maintenance claim blocks later conflicting work; live work blocks restart. The portal UI must respect the same gate.
- [ ] Implement only the app-scoped Azure restart action. Use validated saved targets, an expiring fenced claim, current owner/admin authorization before mutation, an audit event, and a dedicated initial limit of three restarts per app per hour plus an actor limit.
- [ ] If a response is uncertain after dispatch, replay returns the recorded operation or `UNKNOWN`; never dispatch another restart automatically. Probe health afterward with bounded retries and return accepted separately from recovered. A provider HTTP 200 alone is not health evidence.
- [ ] Run new operation/adapter tests, existing admin log/redaction/access tests, relevant queue/setup/environment race tests, and `npm run build`. Verify deployment identities have scoped restart/read permissions during rollout; grant no rights to users themselves.
- [ ] Pilot a reproducible startup failure, inspect owner-visible evidence, request one restart explicitly, and confirm whether the underlying application issue remains. Commit with a release note for owner troubleshooting/restart.

## Task 6: Verify database access from the deployed runtime

**Create:** `src/features/app-operations/database-verification.ts`, `src/features/app-operations/probe-auth.ts`, `src/features/portal-mcp/tools/verify-app-database.ts`, and corresponding tests. Add versioned diagnostic helpers/routes and optional probe-table migrations to generated stack assets; import handoffs provide reviewed adaptations for Express/FastAPI.

**Modify:** Shared generation helpers, `deployment-manifest.ts`, publishing setup/managed-secret handling, `key-vault-client.ts`, environment reserved-setting safety, `prisma/schema.prisma` and a migration for safe verification observations, workspace skill/reference docs, and `src/features/portal-mcp/server.ts`.

**Interfaces:** `verify_app_database({ appId, mode: "CONNECTIVITY" | "SYNTHETIC_PERSISTENCE", idempotencyKey })`. Default to `CONNECTIVITY` when omitted. Return separate connectivity, write, independent-read, cleanup and application-workflow statuses, checked time, observed deployment identity when available, and operation metadata. Never report the application's workflows verified by this tool.

Recommended probe contract, subject to focused design/security review before this task starts:

- Fixed POST path `/api/cu-launch/diagnostics/database`, protocol `v1`; strictly allowlisted request/response schema and bounded body sizes. It uses the application's existing server-side database adapter and `DATABASE_URL`, not a portal-side SQL connection.
- A per-app random diagnostics key lives in the app's Key Vault and is referenced by reserved `CU_LAUNCH_DIAGNOSTICS_SECRET`; the portal accesses only this named key internally. Setup creates it once for apps opting into the versioned probe; repair preserves it unless a rotation is deliberately requested. Never reuse `AUTH_SECRET` or the database password.
- HMAC-authenticate method, path, app ID, mode, operation UUID, nonce, timestamp and body digest. Validate in constant time, accept at most 60 seconds of clock skew, enforce replay/idempotency for writes, and use HTTPS with no redirects. All authorization material stays between portal and app. Keys, signatures and URLs containing credentials must not enter tool results or audit/log text.
- Missing/invalid machine authentication returns 401/403 before SQL. The route bypasses browser-session redirects only after machine authentication succeeds. It provides neither application data nor general diagnostics execution.
- Manifest capability `diagnostics.database = { protocol: "v1", path: "/api/cu-launch/diagnostics/database", syntheticPersistence: boolean }` is optional and server-validated; the path is fixed rather than caller-selectable. Older apps return `UNSUPPORTED` with a handoff, not a false failure or silent code deployment.

- [ ] First complete the focused protocol review and prove that the portal identity can access only the intended diagnostics-key capability. If this is unsuitable for current Key Vault permissions, revise the authentication design before building the route; do not fall back to an unauthenticated endpoint or shell.
- [ ] Write failing tests for unauthorized/replayed/cross-app requests, unsupported apps, browser redirects, hostname drift/redirects, timeout, missing settings, unresolved Key Vault reference, connection failure, missing migration, write-denied role, and cleanup failure. Assert errors/logs never contain secrets or raw database responses.
- [ ] Implement connectivity using a bounded `SELECT 1` through the runtime adapter, closing/releasing the connection. Public health remains independent. Return stable failure categories and `UNKNOWN` for unclassifiable errors rather than exposing raw exception strings.
- [ ] Implement optional persistence using a pre-migrated, dedicated diagnostics table and a server-generated synthetic value. Commit the insert, release that connection, read and compare using a separate connection/transaction, then delete only that operation's row. A temporary table or rolled-back transaction is not persistence proof.
- [ ] Require explicit synthetic-write intent; a connectivity request does not authorize a write. Never create tables in the probe or touch business records. Missing table means `MIGRATION_REQUIRED`. Record `cleanup: FAILED/UNKNOWN` separately and use a bounded cleanup routine restricted to expired diagnostics rows if interrupted.
- [ ] Bind persisted observations to app target and available deployment identity; a later deployment invalidates any claim that the current code was verified. `get_app` may show the last observation and its date, never promote it into current proof automatically.
- [ ] Upgrade one Next.js app, one MCP app, one Express import, and one FastAPI app deliberately; implement framework adapters against the same contract. Test local PostgreSQL integration and a live disposable pilot, including rejected access and independent read after commit. Confirm no Azure shell or credentials in chat are required.
- [ ] Run new protocol/runtime tests, generation/archive/manifest/import-readiness tests, managed-secret/environment-safety tests, and `npm run build`. Commit with a release note distinguishing connectivity from optional synthetic persistence.

## Task 7: Preview and explicitly approve disposable-app cleanup

**Create:** `src/features/app-deletion/service.ts`, `src/features/app-deletion/preview.ts`, their tests, MCP tools `preview-app-deletion.ts`, `delete-app.ts`, `get-app-operation.ts`, and adapters/tests.

**Modify:** `src/features/app-deletion/actions.ts`, `external.ts`, deletion form tests, `src/features/app-operations/lease.ts`, `prisma/schema.prisma` and a migration for preview records, the ARM client for observed deletion completion, MCP registration/skill/docs, and durable maintenance recovery scheduling.

**Interfaces:**

- `preview_app_deletion({ appId, targets: { portal, github, azure } })` is owner/admin-only and non-destructive. It returns a 15-minute actor/app-bound preview ID, expiry, exact normalized resource identities, consequences, retained/shared resources, blocked reasons, and confirmation text. At least one explicit target is required.
- `delete_app({ appId, previewId, confirmationText, idempotencyKey })` accepts no additional resource IDs or widened targets. The plugin shows the exact preview and obtains explicit deletion approval before calling it.
- `get_app_operation({ operationId })` returns owner/admin-authorized durable progress even after the app record is gone. Snapshot owner identity and recheck current admin role; do not authorize by operation ID alone.

- [ ] Extract common owner/admin deletion authorization, external deletion, notifications, and audit logic from UI actions into a service. Preserve existing UI behavior and make it use the maintenance gate too.
- [ ] Build exact previews for portal record, managed GitHub repository, Web App, app database, Key Vault, user-assigned deployment identity, and app-owned MCP Entra objects when applicable. Include custom-domain/callback effects and anything retained. Shared App Service Plan, resource group, PostgreSQL server, shared Entra registration, and source repository are always retained. Key Vault soft deletion is not permanent purge.
- [ ] Validate recorded ownership markers/tags and managed repository identity before provider deletion; ambiguous resources require support review. Do not infer ownership merely from a similar resource name. Ensure selected targets cover dependent app-owned identities before removing their tracking record.
- [ ] Persist the normalized preview and fingerprint of all relevant target/owner/operation state. At execution, reauthorize, check expiry/fingerprint, revalidate provider ownership, and atomically claim maintenance exclusion. Changed resources or conflicting work require a fresh preview. Preview possession and typed confirmation do not themselves establish user approval; the skill enforces that conversation step.
- [ ] Execute only approved targets and persist per-resource states `PENDING`, `ACCEPTED`, `DELETED`, `ALREADY_ABSENT`, `FAILED`, `UNKNOWN`. Resume observation from durable operation state after interruption. Never describe an HTTP 202 as verified deletion; poll the provider operation/resource using bounded calls and resumable recovery.
- [ ] Delete the portal record last, after all approved external deletions are verified complete; retain operation/audit evidence outside cascading app relations. An explicitly portal-only request must enumerate retained resources and follow dependency rules. Partial failure preserves target metadata and completed steps; no automatic widening, purge, or replacement resources.
- [ ] Write and run tests for no approval/no valid preview, collaborator/foreign access, owner change, expired preview, target drift, active publishing/setup/environment work, shared-resource rejection, accepted-not-finished deletion, partial failure, duplicate UUID, recovery after process loss, and post-deletion authorized result lookup. Include the existing deletion/MCP identity suites and `npm run build`.
- [ ] In a disposable pilot, show the preview, obtain explicit approval, delete the approved scopes, and verify shared resources and the source repository remain. Commit with a release note for previewed cleanup through the plugin.

## Task 8: Make catalog visibility part of every release

**Create:** `src/features/portal-mcp/tool-catalog.ts`, `scripts/plugins/verify-portal-release.mjs`, their tests, and a safe release-evidence template under `docs/portal/`.

**Modify:** `src/features/portal-mcp/server.ts`, `server.test.ts`, `plugin-package.test.ts`, `docs.test.ts`, `plugins/cedarville-app-portal/.codex-plugin/plugin.json`, `.agents/plugins/marketplace.json` only when package metadata requires it, `docs/portal/codex-workspace-plugin.md`, and `.github/workflows/deploy-azure-app-service.yml` for a post-deploy release check where authenticated access is available.

**Interfaces:** A release record maps backend commit, migration version, MCP server version, tool-catalog revision/digest, plugin package version, workspace sync time, and host verification time. No tokens or user data. A normalized catalog digest covers tool names, descriptions, input/output schemas, and annotations, excluding incidental ordering.

- [ ] Create one source for registered-tool inventory and a test comparing actual `tools/list` output with that inventory and the package/docs. Replace hand-maintained numeric counts; correct the existing 22-versus-23 mismatch.
- [ ] Add protocol-level tests for tools/list pagination and each new schema/annotation. Preserve current plugin/App identity and sharing. Backend and package versions may differ; record their relationship rather than forcing identical numbers.
- [ ] Build a read-only release verifier that compares the reviewed catalog with deployed authenticated MCP discovery. Authentication uses an approved environment/session; never place bearer tokens in command arguments, committed files, or evidence. If CI has no legitimate delegated session, leave this as an explicit operator gate rather than inventing an app-only bypass.
- [ ] Use supported MCP tool-list-change notification capability only when the deployed transport and host support it. Notifications are an aid, not proof that an installed plugin refreshed; do not promise active chats can hot-reload new tools.
- [ ] For each rollout: apply required migrations, deploy backend/affected workers, verify normal portal health, compare deployed catalog, sync the reviewed plugin package, perform the host's supported refresh/reconnect, then open a fresh pilot chat. Verify each new tool is visible and invoke a harmless authorized read or expected validation denial. Exercise consequential behavior only on the approved disposable pilot.
- [ ] Record two separate gates: backend capability deployed and user-visible plugin capability verified. If discovery or host visibility differs, stop expanding that release and report exactly which gate is incomplete. Preserve backward-compatible old tool behavior during package-refresh lag.
- [ ] Run `npm test -- src/features/portal-mcp/server.test.ts src/features/portal-mcp/plugin-package.test.ts src/features/portal-mcp/docs.test.ts scripts/plugins/finalize-portal-plugin.test.ts` plus new catalog/verifier tests and `npm run build`. Complete the relevant publish-worker build/tests if recovery paths changed.

The deployed MCP protocol may differ from the reference version. Validate discovery and notification behavior against the actual negotiated protocol; do not introduce a protocol upgrade solely for catalog refresh. The [MCP tools reference](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) documents discovery and list-change notification semantics. The scoped restart uses the [Azure Web Apps restart action](https://learn.microsoft.com/en-us/rest/api/appservice/web-apps/restart?view=rest-appservice-2025-03-01).

## Integrated acceptance scenario

Use disposable apps with explicit pilot creation/publish authorization. For each supported runtime:

1. Create/import and publish a baseline without a database. Capture the exact deployed commit and confirm health. If it cannot start, use diagnostics and address the cause before attributing anything to database addition.
2. Reproduce a stranded publishing record in an isolated test fixture; refresh reconciles it only with sufficient run/health evidence. A genuine active deployment remains blocked.
3. Read `get_app`, request database addition once, and verify explicit provider/status/eligibility plus `PROVISIONED`. Repeat with a new deliberate operation to verify `ALREADY_ENABLED`; replay the first UUID to verify `REPLAYED` with its original result/time and no provider writes.
4. Apply the stack-specific code, migrations, manifest, and optional probe handoff in the existing repository; test locally. Obtain the required subsequent publish authorization, then deploy the intended commit.
5. Verify runtime connectivity. On explicit request, commit/read/clean a synthetic row and report each phase. Exercise an actual application workflow separately before claiming the app uses PostgreSQL successfully.
6. Demonstrate owner diagnostics and one explicitly requested restart; report accepted, health, and root-cause evidence separately.
7. Preview exact cleanup resources, obtain explicit deletion approval, delete them, and verify completion and shared-resource retention.
8. In a fresh host chat, confirm tool visibility, current output fields, authorization denials, and matching release evidence. Deployed backend code alone does not satisfy this step.

## Baseline verification and limits of this evaluation

### P1 implementation record

P1 source (Tasks 4–6) is implemented on `codex/plugin-database-p1`, preserving P0. It includes structured runtime handoffs, owner/admin startup diagnostics, fenced durable restart operations, shared maintenance exclusion for UI/MCP mutation paths, and versioned opt-in runtime database verification. Package `1.0.9+codex.20261201`, MCP `1.6.0`, catalog `2026-12-01.database-p1`. Apply migrations `20261201180000_app_maintenance` and `20261201190000_database_verification` before backend/worker rollout. P2 previewed MCP deletion is still pending; UI deletion only gained maintenance coordination.

Protocol ruling: replace the recommended HMAC/Key Vault key with a 60-second random one-use capability, stored only as a digest, consumed over pinned HTTPS before SQL. The existing publishing identity has broader secret permissions; this design needs no new Azure rights or secret reads. The extra portal-availability dependency fails closed. Details and trust boundaries are in `docs/portal/runtime-database-verification.md`.

FastAPI ruling: generated connectivity is enabled but synthetic persistence stays disabled until the supplied dedicated SQL migration is deliberately applied and the manifest flag enabled. Next.js/MCP use existing Prisma startup migrations. This preserves independent public health and costs FastAPI one explicit migration/manifest step. The FastAPI Psycopg pin changed from 3.2.3 to 3.2.13 because the old pin failed installation on the advertised Python 3.14 runtime; the compatible patch was tested against local PostgreSQL.

Work reused the registered isolated worktree on a new P1 branch. Main-checkout changes were preserved. The source increment does not restart/deploy production apps, modify roles, run pilots or sync the workspace plugin. Those remain separate rollout gates requiring concrete app/resource authorization and live evidence. Generated example compilation uses isolated copies of workspace dependencies; it does not establish fresh registry installation of every starter package.

P1 verification: full Vitest suite **2,241 passed, six optional tests skipped**. The four new optional PostgreSQL tests were also run explicitly against a disposable local database, as were six Python adapter tests. Both portal migrations applied in an isolated local schema. Portal, publish worker, generated PostgreSQL Next.js and generated PostgreSQL MCP production builds passed. Local generated apps returned health 200, anonymous diagnostics 403 and anonymous MCP 401; no production app was contacted. Standalone TypeScript checks retain the pre-existing test-fixture diagnostics, with no additional file/error-code counts.

The fresh whole-P1 review reported eight Important issues plus a capability-header redaction issue regraded Important. One fix pass reproduced them before correction: independent source ownership/target checks; artifact-local opt-in and workflow identity checks; atomic capability expiry/access/target consumption; consumed and consistent evidence; live worker/auto-deploy maintenance coordination; token-boundary and local deletion fences; early provider-read limits; packaged adapter sources; and credential-header redaction. The green suite above includes those regressions. Real PostgreSQL also verified expiry during a lock wait, concurrent target drift, one-use consume races and stale deletion finalization. No second reviewer was used.

The real concurrency regression also reproduced maintenance incorrectly claiming after a worker renewed while it waited on the app row. Shared row/advisory locks now serialize claims, worker acquisition/renewal/progress and relevant UI work; maintenance uses ReadCommitted so reads after waiting observe the committed worker lease. Concurrent owner transfer before capability consumption is denied. Deletion fingerprints include repository and remaining cleanup identities as well as the Web App.

Deferred minor: the workspace skill's duplicate prose “supported tools” enumeration omits the P1 names, although discovery, catalog, tool descriptions, package/operator coverage and release checks include them. Remove that duplicate inventory in later documentation cleanup. P2 resource previews, exact approved deletion sets and Azure HTTP 202 completion tracking remain deferred; only the existing UI's P1 maintenance fences changed. Production role effectiveness and host-visible availability still require live release evidence.

### P0 implementation record

The P0 source increment (Tasks 1–3 and Task 8's release tooling/package preparation) is implemented on `codex/plugin-database-p0`. The portal package is `1.0.8+codex.20261201`, MCP server version `1.5.0`, and catalog revision `2026-12-01.database-p0`. No schema migration is required. Local verification includes the full Vitest suite (2,148 passing, two skipped), production portal build, publishing-worker build, actual local protocol catalog snapshot, and secret-safe verifier failure cases. A fresh independent review identified issues in timestamp caching, setup/public-URL preservation, configuration evidence, credential destination, health fallback and cooldown replay. Each was reproduced before fixing; all regression tests and the full suite pass afterward.

Task 8's deployed-discovery, workspace sync, disposable pilot and fresh-chat visibility gates remain pending; local source verification does not satisfy them. Tasks 4–7 remain for the later P1/P2 increments. Standalone `tsc` has pre-existing test-file diagnostics, separately compared with the primary checkout; the production build succeeds.

Implementation decisions: recorded summaries make no live ARM calls and keep check times nullable. A no-op requires a consistent selection plus recorded database name, server and resource group. Only genuinely absent legacy configuration retains the existing publishing-repair fallback; malformed records and conflicting imported choices require action. Refresh settles an expired worker generation atomically using token/lease/heartbeat and latest-attempt/app-target comparisons rather than claiming a background worker lease, and preserves independent setup evidence. Exact recorded run metadata is required, while deployed artifact identity remains explicitly unverified.

Refresh observations retain five-minute replay; actor and shared-app cooldown checks occur before the idempotency claim, so an unexecuted cooldown denial is dated and can be retried with the same UUID. Such denied requests still consume an actor allowance. Strict refresh health permits warned root fallback only for absent 404/410 routes; redirects, failures and network errors do not count as healthy, while ordinary publishing retains its prior warning behavior. Release verification uses the existing installed MCP protocol, pins bearer credentials to `https://launch.cedarville.edu/api/mcp`, and leaves authenticated CI/host checks as operator gates. Other credential destinations require a reviewed source change. Work was isolated in a native worktree with existing dependencies reused and unrelated primary-checkout changes preserved.

On December 1, 2026, the six targeted suites below passed: **96 tests**.

```bash
npm test -- src/features/publishing/setup/repair-publishing-setup.test.ts src/features/portal-mcp/tools/add-app-database.test.ts src/features/app-requests/get-app-summary.test.ts src/features/publishing/recovery.test.ts src/features/publishing/app-health.test.ts src/features/portal-api/idempotency.test.ts
```

This evaluation inspected source and available tool metadata. It did not provision a database, inspect a particular production app, verify runtime SQL, restart anything, delete resources, deploy code, or sync a workspace plugin. Only this plan file was added; no product implementation changed. A production build is not needed to validate this documentation-only change; the implementation tasks specify their own checks.
