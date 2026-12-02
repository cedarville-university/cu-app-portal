# CU Launch share links implementation plan

**Goal:** Implement the CU Launch side of the agreed Fastly `/launch/{alias}` redirect flow.

**Architecture:** A public Next.js route resolves a persisted alias to the app's managed Azure hostname. Owners/admins claim an immutable alias in App Details; collaborators can copy it. A separate alias table retains retired names after portal deletion. Existing apps opt in using the same form, so no bulk rename or migration backfill is necessary.

**Scope:** Local implementation and verification. Fastly configuration, ticket updates, production deployment, and enabling the www.cedarville.edu share-link base are separate actions.

**Decisions:**
- One alias per app, 1–63 lowercase ASCII letters/numbers with single separating hyphens. Normalize case/whitespace on claim; reject other input. Unique constraints settle concurrent claims.
- Persist aliases independently of display names. Deleting an app sets its alias's app reference to null, retaining the reservation.
- Only managed browser apps with a successful publish can claim/resolve. Existing aliases continue through redeployments or failed later publishes; deleted deployments do not resolve. MCP endpoints are excluded.
- Targets come only from validated managed Azure hostnames, never request-supplied destinations. Preserve safe deep paths and the query string; GET and HEAD return 302. Errors are generic HTML, uncached, and omit app metadata.
- Successful redirects allow 60 seconds of shared caching and require browser revalidation. No portal session is needed.
- `LAUNCH_SHARE_BASE_URL` optionally sets the share-link prefix (eventually `https://www.cedarville.edu/launch`). Until then, use the configured portal origin plus `/launch`, with browser-origin fallback for local development.
- Add the panel to Overview, using existing form/card/button styles. No automatic alias creation on reads or unrelated create/import workflow changes.

## Tasks

- [x] Add the alias schema/migration and domain validation. Test managed-host checks, eligibility, invalid aliases, and share-link configuration.
- [x] Add the public resolver and route tests for lookup, deep links/query strings, unsafe paths/hosts, retired/deleted/unpublished/MCP apps, database errors, and HEAD.
- [x] Add the owner/admin claim action and panel; test authorization, collisions/idempotence, unavailable apps, stable copied URLs, and App Details integration.
- [x] Document the migration, Fastly handoff, rollout setting, and curl verification. Run focused tests, full Vitest suite, Prisma validation, and production build. Review the final diff.

## Progress

- User authorized implementation after the redirect architecture discussion and Fastly ticket submission. Implement in this checkout on a feature branch; preserve unrelated untracked files. No additional approval gate for routine implementation choices.
- Baseline: 2,066 Vitest tests passed; two existing integration tests skipped.
- Final full suite: 2,089 tests passed; the same two tests skipped. Focused reviewer run: 80 passed.
- Prisma Client generation, schema validation, local migration deployment, and the production build passed.
- Playwright passed the real claim/anonymous redirect/rename/failed-republish/deletion/reserved-name workflow against local PostgreSQL. Its initial assertion matched Next.js's route announcer as well as the panel alert; scoping the assertion resolved that test-only issue.
- Independent code review found no actionable issues. No production deployment, Fastly configuration, external message, or ticket update was performed.
