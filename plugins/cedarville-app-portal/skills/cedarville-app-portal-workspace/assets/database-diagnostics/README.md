# Reviewed runtime database diagnostics (protocol v1)

These packaged sources are available in the installed CU Launch skill. No portal repository checkout, Azure shell or credentials are needed. Review them in the intended app and adapt its existing database layer; code, migrations and later publish still need the ordinary application approvals. Do not overwrite custom files.

For Next.js and MCP apps, place `database-probe.mjs`, `database-probe.d.mts`, `prisma-adapter.mjs`, and `prisma-adapter.d.mts` in a server-side source folder. Reuse the app's ORM if it differs from Prisma. Add the fixed POST route. Pass the **bundled artifact's** manifest capability, so newer code can disable diagnostics even when CU Launch remembers an older opt-in:

```ts
import manifest from "../../../../../../app-portal/deployment-manifest.json";
import { createDatabaseProbeHandler } from "@/lib/cu-launch-diagnostics/database-probe.mjs";
import { connect } from "@/lib/cu-launch-diagnostics/prisma-adapter.mjs";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = createDatabaseProbeHandler({ connect, capability: manifest.diagnostics?.database });
```

The relative manifest path above assumes `src/app/api/cu-launch/diagnostics/database/route.ts`. Adjust imports to the existing layout. Exclude only that exact path from browser-session redirects; it authenticates itself before SQL. Preserve neighbouring routes, public health and the MCP bearer boundary.

For Express, keep `express-adapter.mjs` beside `database-probe.mjs` and call `registerDatabaseProbe(app, connect)` before browser-session middleware. It reads only the local `app-portal/deployment-manifest.json` at startup. The supplied Prisma adapter is optional. A different adapter must implement fixed `PING`, `INSERT`, `READ`, `DELETE`, `EXPIRED` commands and `close()`. Commit INSERT before returning and open a distinct connection for READ. Use parameterized SQL, bounded connection/statement timeouts, and release each connection.

For FastAPI, copy `cu_launch_diagnostics.py` to the app root and call `register_database_diagnostics(app)`. It reads the adjacent `app-portal/deployment-manifest.json`, consumes the portal capability and only then uses Psycopg. Review the exact browser-middleware path exception. Declare the app's compatible Psycopg and HTTPX dependencies. Preserve the existing ORM and migration history when adapting it.

The optional manifest entry is:

```json
{"diagnostics":{"database":{"protocol":"v1","path":"/api/cu-launch/diagnostics/database","syntheticPersistence":false}}}
```

Copy `migration.sql` into the app's versioned migration system before setting the flag true. Do not execute DDL in the route. Existing Prisma apps run it through `prisma migrate deploy`; Python/Express apps retain their migration runner. Never reset a schema or touch business rows. The expired-row cleanup helpers remove at most 100 expired diagnostic rows per call and run only as deliberate maintenance. Connectivity never cleans or writes target data.

CU Launch setup supplies reserved nonsecret `CU_LAUNCH_APP_ID`. No diagnostics key or database credentials belong in chat. Missing/invalid/replayed machine capabilities reject before SQL. A synthetic request requires explicit user intent; write, independent read and cleanup are distinct results, and application workflows stay unverified. Test with a disposable localhost database, apply migrations and compile/start the actual app package before a separately approved push/publish. Older deployed artifacts remain unsupported until upgraded.
