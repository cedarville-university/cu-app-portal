# Add an existing app database through MCP

**Goal:** Let an authorized CU Launch plugin user add managed PostgreSQL to an existing app without a new portal UI.

**Design:** Reuse the existing publishing setup repair path, including its atomic per-app claim and provider authorization checks. Save the database selection with that claim so a concurrent publish cannot observe half of the transition. Preserve all other configuration, including imported feature choices. Provision using existing deterministic resource names and Key Vault handling; never return credentials. Keep enabled configuration after a partial provider failure so repair can resume without deleting resources. A ready existing database is a no-op.

**Scope:** Owners, collaborators, and current portal administrators use existing access rules. Only ready managed repositories and committed imports with a supported database runtime qualify. No code deployment, schema migration, repository overwrite, UI, or database removal. Return explicit guidance for server-side database code, versioned migrations, deployment manifest updates, and subsequent authorized publishing. Live settings changes can restart the app.

**Implementation plan:**

- [x] Add failing service tests for configuration preservation, permissions, busy/stale claims, static imports, ready no-op, and partial failure/retry. Implement the database addition using the shared setup claim and provisioning service.
- [x] Add failing MCP adapter/registration tests for strict input, replay authorization, rate limiting, and safe errors. Register `add_app_database` with a dedicated three-per-hour limit and seven-day idempotency.
- [x] Update the source plugin skill/package and operator documentation. Verify targeted suites, the existing publishing service tests, TypeScript, and the production build. Preserve unrelated working-tree changes.

**Review focus:** Permission removal before replay or provider writes; concurrent publish/repair/configuration changes; pre-publish READY setup; imported manifest drift; partial Azure success without rollback. A tool result reports infrastructure readiness only, never application functionality or deployment.

**Verification:** Targeted MCP, setup, rate-limit, idempotency, Azure runtime, and imported-readiness suites pass (406 tests). Production build passes with network access for the existing Google Fonts dependency. Standalone `tsc --noEmit` reports existing test-file typing errors; the new database tool and addition service have no reported errors. No deployment or plugin sync was performed.

**Review:** Independent review identified legacy imports losing their new selection during later preparation and prior READY status leaking through an unconfirmed status read. Both were reproduced with failing tests and fixed. Database cleanup targets are now persisted immediately after provisioning even if later setup fails.
