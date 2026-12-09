# Managed app directory lookup implementation

The user approved central CU Launch lookup and requested implementation after the architecture discussion. This plan fills implementation details within that scope.

1. Establish baseline (portal: 2,491 passed, 26 skipped); review design trust boundary independently before implementing.
2. Add tests first for JWT workload validation, live ARM app binding, bounded lookup requests, failure responses and persistent per-app rate/audit behavior. Implement the portal endpoint, configuration and database migration. No provider mutations from lookup.
3. Add tested server-only JS/Python broker clients with managed-identity token acquisition and strict response validation. Add managed publishing settings and reserve their names; verify runtime and repair paths.
4. Extend shared Access UI and UI tests for exact-email and group searches, selection, labels, draft preservation, errors and lifecycle races. Work in parallel only across disjoint owned files with the agreed API contract.
5. Update the skill reference/asset contract with lookup API/client/adapter instructions, account switching and required checks. Validate package assets and run an independent consumer scenario against the updated skill.
6. Integrate the separate demo: trusted directory result storage, lookup adapter, optional availability, label migration, authorization/CSRF and actual integration/browser checks. Preserve the live original policy and avoid automatic deployment while implementing.
7. Run focused and full checks, production builds, schema/migration checks and independent code review; fix demonstrated issues. Provide the concrete branch/diff and remaining deployment/tenant configuration requirements for approval.

## Completed verification

- Portal baseline: 2,491 passed, 26 skipped. Final full suite with explicit disposable ledger database: **2,666 passed, 26 skipped** (273 passed files, five skipped).
- Ledger integration tested real PostgreSQL serialization, 65 simultaneous claims yielding exactly 60 allowed, shared actor quota, rolling windows/retention and failed audit completion rollback.
- Portal production build, publishing-worker build and repository-import-worker build passed.
- Reusable UI/client tests include explicit candidate selection, duplicate names, retained draft edits, stale/disposed requests, malformed/foreign replies, managed identity acquisition, redirects, deadlines and safe errors.
- Independent skill consumer identified ambiguous 404/401 handling; regression tests reproduced it and the shared UI/adapter contract were corrected. Independent code review found no remaining actionable issues.
- Skill quick validation passed. New package version is the unreleased `1.0.13+codex.20261209` candidate.
- Separate demo branch: **31 tests**, typecheck, production build and **six browser fixture checks** passed. Desktop/mobile screenshots and exact local-vs-live limits are saved in its publishing docs.
- No provider resources, consent, live service settings, live app policy or deployment were changed. A dedicated Entra v2 resource audience, coordinated portal/worker release, plugin publication and demo setup/deployment remain rollout work.
