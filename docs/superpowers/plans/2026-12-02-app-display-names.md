# Editable CU Launch display names

**Goal:** Add owner/admin renaming without changing application identity or infrastructure.

**Design:** `appName` remains the display label consumed by existing lists and details. A new database-initialized `infrastructureName` snapshots each current name and cannot be updated. A shared target resolver derives fallbacks from that snapshot and prefers persisted resource names and URLs. The rename form changes only `appName`/its collision key, audits old/new values in the same transaction, and explains that in-app branding is independent.

**Scope:** Continue the local `codex/launch-redirects` feature branch. Do not deploy, push, change Fastly, or mutate hosted apps. Preserve unrelated files.

**Decisions:**
- Backfill infrastructure identity from current names without changing any existing target fields. An insert trigger fills it for old/new portal and worker versions, including all import paths; an update trigger rejects identity changes.
- Persisted Web App, database, managed identity, Key Vault, hostname, URL, resource group, plan, and PostgreSQL server take precedence. Stable identity supplies only missing names.
- Display names trim surrounding whitespace, accept 1–100 characters with at least one Unicode letter/number, and reject control characters. New infrastructure creation keeps its existing validation.
- Compare names case-insensitively; exclude the current app in availability checks. Keep the existing unique name key and serialize database rename/keyed claims, checking existing legacy unkeyed labels. Preserve unkeyed import creation semantics to avoid new failures after repository provisioning; do not introduce global uniqueness across those future imports. Unchanged legacy duplicate names remain usable.
- Owner/admin authorization is checked inside the rename transaction. Write a dedicated audit entry containing old/new names and actor. Preserve ID, aliases, submitted configuration, collaborators, history, repository, data, auth, and addresses. Refresh portal list/detail surfaces only; no provider calls.
- Offer renaming in App Details Overview wherever full app management is already available. Preserve existing onboarding routing. Collaborators see the display label but no rename form.
- Deploy the migration and updated workers before the updated portal UI; older workers still derive names from the display name.

## Tasks

- [x] Add stable identity migration and target resolution; prove frozen and persisted targets override renamed display labels.
- [x] Update publishing, repair, managed secrets, and env-var consumers. Add behavioral regression tests for real resource-call boundaries after renaming.
- [x] Add transactional rename action, validation, collisions, audit, and accessible UI with branding explanation. Add unit and browser coverage for identity/resource preservation.
- [x] Document rollout, run focused/full tests, Prisma checks, local migration/browser checks, and production/worker builds. Obtain independent review and commit with a release note.

## Verification ledger

- User supplied detailed requirements and explicitly authorized implementation. Follow the existing skill-guided test-first workflow without another design approval round.
- Full Vitest: 2,102 passed, two existing tests skipped. Production build, both worker builds, Prisma validation, and local migration passed.
- Playwright: two tests passed, covering real UI rename/audit/resource-and-relation preservation, immutable identity rejection, stable alias/deletion, legacy collisions, concurrent claims, and unkeyed import compatibility.
- Independent review: 208 focused tests passed; three findings. Global insert uniqueness could break adoption retries and cause provider-first local imports to leave repositories behind. Narrowed the trigger to renamed/keyed claims, preserving existing import semantics; the unkeyed-import regression test failed against the broader trigger and passed after refinement. Broadened control validation to Unicode controls and line separators, with RED→GREEN tests. Also retained the owner predicate at the update boundary.
- Preserved a legacy saved `publishUrl` when `primaryPublishUrl` is absent, with a failing-then-passing fallback test.
- The unreleased migration's function was refined in place on local PostgreSQL; its local receipt checksum was synchronized with the exact installed final DDL while preserving existing data. Production was not touched.
- Extra standalone `tsc` includes existing test-fixture diagnostics; comparison with an archived HEAD using the same compiler/dependencies found no production diagnostics. The normal Next.js production type check/build passes. This is not reported as a clean standalone type check.
