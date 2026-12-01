# Connect an existing app to managed PostgreSQL

Read `get_app.integrationFramework` and `add_app_database.integrationGuidance`, then inspect the actual repository. Recorded framework metadata can lag the code. Retain a working PostgreSQL client/ORM, package manager, authentication and custom instructions. Provisioning does not add tables or migrate data.

For **Next.js** and the **MCP server**, the current starter fallback is matching Prisma CLI/client versions. Generate the client before build, check in non-destructive migrations, and retain the CLI and migration assets in the production package if startup runs `prisma migrate deploy && next start`. Keep database access server-only. Preserve MCP transport, per-server Entra bearer validation and per-tool data authorization; diagnostics are not public MCP tools.

For **Express**, retain its existing driver/ORM and compiled server layout. Add `pg` and a versioned migration runner only if necessary. Package compiled migration assets and declare migration-before-server startup with locking, timeout and nonzero failure exit. Preserve OIDC/session/CSRF behavior.

For **FastAPI**, retain its existing ORM/driver; the generated baseline uses `psycopg`. Add Alembic, the existing migration tool, or a versioned SQL runner when needed. Ship migrations with the production package and run them before the existing gunicorn/uvicorn command. Do not create application tables implicitly on request startup.

Every supported stack must update `app-portal/deployment-manifest.json`: set `defaults.azure.database.provider` to `postgresql`, set `environments.production.databaseUrlAppSetting` to `DATABASE_URL`, and add `DATABASE_URL` to `applicationSettings`. Preserve runtime and authentication choices. Update README, localhost-only `.env.example`, and stale no-database instructions without replacing custom content.

Test against a clean disposable local database: install locked dependencies, generate any client, apply all migrations with multi-instance locking, run the exact production startup command from the declared working directory, and exercise authorized and denied application reads/writes. Never reset a production schema, use production `db push`, or copy production data.

An optional fixed `/api/cu-launch/diagnostics/database` route uses the reviewed versioned machine-authentication protocol and a separate diagnostics table migration. It must reject unauthorized requests before SQL. Connectivity and committed synthetic write/read/cleanup are separate from verification of business workflows. Keep `GET /api/health` public and independent of SQL.

Review/test application changes before a separately authorized publish or a default-branch push that auto-deploys. Refresh imported readiness and required sign-in review for the new commit. Static or unknown runtimes need an explicitly approved architecture migration; do not silently convert them.
