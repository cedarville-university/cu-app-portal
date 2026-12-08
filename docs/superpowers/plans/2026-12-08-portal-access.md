# CU Launch Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Enforce administrator-managed allowed users or groups across CU Launch and its Codex plugin, preserving existing users on first activation.

**Architecture:** One database policy and server access service sit behind both authentication paths. Entra object IDs identify users and groups; bounded directory reads supply transitive memberships. Serialized policy/admission/admin-role transactions prevent activation and last-admin races.

**Tech Stack:** Next.js 16, TypeScript, Auth.js, Prisma/PostgreSQL, Microsoft Graph, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-08-portal-access-design.md`

## Global Constraints

- Restrictions start disabled and require an administrator's explicit activation.
- First activation preserves every existing User exactly once.
- Admins use the same access policy; at least one admin stays explicitly allowed.
- Membership cache lives at most four minutes; no stale evidence on provider failure.
- Preserve current Cedarville identity verification and production prohibition of E2E bypass.
- Work stays on codex/launch-access-policy; no deployment or production changes.

## Review Focus

- Concurrent activation and sign-in must order admission and preservation without an unlisted successful newcomer.
- Concurrent access removal and role removal must preserve one explicitly allowed administrator.
- Group-only access must never turn into a permanent individual grant.
- Duplicate group names, renamed emails and malicious pagination cannot change grant identity or expose tokens.
- Failed directory verification cannot block explicitly allowed users or admit group-only users using expired evidence.

### Task 1: Shared policy, directory reads and persistence

**Files:** Create `src/features/portal-access/{policy,service,transactions}.ts` and tests; `src/features/directory/groups.ts`, `src/features/directory/runtime.ts` and tests; modify `prisma/schema.prisma`; add `prisma/migrations/20261208120000_portal_access/migration.sql`.

**Interfaces:** `decidePortalAccess(identity, {enabled, allowedUserIds, allowedGroupIds}, getGroupIds): Promise<AccessDecision>`; `checkPortalAccess(identity, store?): Promise<AccessDecision>`; `withPortalAdmission(identity, callback): Promise<T>`; `lockPortalAccessPolicy(tx)`; `assertAccessibleAdminRemains(tx)`; `createEntraGroupClient({tokenProvider,fetchImpl?})` supplies `searchGroups`, `getGroup`, `getUserGroupIds`.

- [x] Write failing policy and Graph tests asserting Cedarville domain, OR matching, nested groups, fixed-origin pagination, safe errors and four-minute cache expiry.
- [x] Run these tests and confirm missing modules fail.
- [x] Add schema, disabled singleton migration, directory implementation, policy service and transaction protocol.
- [x] Run Prisma generate/validate and policy/directory tests; expect all pass.
- [x] Verify real migration, first activation preservation/idempotency and concurrency against disposable PostgreSQL in Task 4.

### Task 2: Website and plugin integration

**Files:** Modify `src/auth/{config,session}.ts`, `src/features/portal-api/principal.ts`, `src/app/api/mcp/route.ts`; create `src/app/access-denied/page.tsx`; update related tests and create `src/auth/session.test.ts`.

**Interfaces:** consume Task 1 admission and decision functions. `PortalAccessError` retains safe denied versus unavailable reasons; browser session boundary rejects revoked sessions; plugin returns 403 for forbidden principals before actor upsert/tool execution.

- [x] Write failing website sign-in, existing session revocation and plugin tests; verify access denied before user upsert and no new individual grant for group-only access.
- [x] Run targeted tests and verify failures expose absent enforcement.
- [x] Enforce shared policy in sign-in admission, current server sessions and plugin authentication, preserving E2E behavior. Add clear denied/unavailable browser messages.
- [x] Run auth, portal-api principal and MCP route tests; expect all pass.

### Task 3: Administrator access management

**Files:** Create `src/features/portal-access/actions.ts`, `src/app/admin/access/page.tsx` and tests. Modify `src/features/admin/{actions,admin-nav}.tsx/ts` and tests, `src/lib/audit.ts`.

**Interfaces:** consume Task 1 transactions and directory lookup; all actions require current ADMIN identity, reauthorized inside serialized mutations. User addition resolves a Cedarville email to immutable Entra ID; group save re-resolves selected ID. Activation preserves existing users once; pause retains lists and activation history.

- [x] Write failing tests for protected reads/actions, add/remove feedback, group identity revalidation, activation confirmation, pause, last accessible admin and serialized role edits.
- [x] Run tests; verify intended failures.
- [x] Implement Access navigation/page, pending/error/success feedback, paginated lists and group name search; implement atomic actions and audit events; extend role removal to shared lock/invariant.
- [x] Run admin and access suites; expect all pass.

### Task 4: Integration verification and operational documentation

**Files:** Create disposable PostgreSQL integration tests and focused Playwright access-page coverage; update `README.md`, `docs/portal/setup.md`, create `docs/portal/portal-access.md`.

**Interfaces:** exercise real migration and transaction code from Tasks 1–3 with isolated data and providers. Tests never reset an existing database or call live Graph.

- [x] Add/run disposable database cases for activation preserving all existing identities, repeated enable not regranting, admission/activation race, concurrent user/role removal, group-only non-grandfathering and unauthenticated admin protection.
- [x] Run targeted auth/directory/access/admin/plugin suites, Prisma validation, production build and relevant browser checks; inspect all outputs.
- [x] Document migrations, Graph read prerequisites, activation/pause, revocation timing and propagation limits; mark design implemented only after verification.
- [x] Run fresh whole-branch reviewer, address important findings with failing regression tests, and verify final targeted suite/build as affected.
- [x] Commit implementation with plain-language Release-note entries and report verification and live-verification limits.

## Final verification — December 8, 2026

- Full Vitest suite: 2,455 passed, 26 skipped. The 12 opt-in database cases were run separately and all passed; the remaining skips belong to existing optional suites.
- Disposable PostgreSQL: migrations applied successfully and 12 integration cases passed, including activation/admission ordering, concurrent admin safeguards, no permanent grant for group-only users, nonblocking stalled directory evidence and audit rollback.
- Playwright: complete admin lifecycle passed with auth bypass disabled and a locally signed Auth.js session. The same valid cookie was denied on protected pages after its allowance was revoked. Inline role-removal feedback and directory-credential isolation were exercised.
- Prisma validation, TypeScript checking, production build and git whitespace checks passed.
- Independent review findings were addressed with regression coverage: page-level guards, network-free policy transactions, unique authoritative user resolution, atomic audits, isolated browser directory settings and inline admin-role safeguards. No findings remain deferred.
- Work stays on the feature branch. Production deployment, live Entra consent/sign-in and production activation were not performed.
