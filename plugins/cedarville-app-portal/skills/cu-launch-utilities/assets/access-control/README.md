# Access Control Assets

These reusable assets require integration in the target app, not an unattended repository installer. Connect verified identity, current-user groups, transactional storage and guarded routes, then test the real entry points. Copy files into the app; runtime imports must never point into a Codex plugin cache.

## Assets and deployment

| Files | Purpose |
| --- | --- |
| `access-control.mjs`, `access-control.d.mts` | Node/TypeScript server policy service; no dependencies |
| `access_control.py` | Equivalent async Python service; standard library only |
| `audiences.mjs` | Four verified CU group IDs and labels; required by Node service and browser module |
| `access-page.html`, `access-page.mjs`, `access-page.d.mts`, `access-page.css` | Framework-neutral Access UI, structural styles and types; inherits app styling |
| `migration.sql` | PostgreSQL storage contract; adapt to existing ORM/migrations |

Copy server files into a server-only source directory. In Next.js use an `import "server-only"` wrapper. Publish only the browser module, structural CSS and audience catalog as static assets; never expose the entire asset directory, server service or DB code. Serve the HTML section inside an admin-guarded app layout and mount it from an external module script. Link/import `access-page.css` and retain the app's fonts, colors, navigation and content-security policy. Include these assets in the actual deployment package.

For React render a section with a ref. In its client effect call `const page = mountAccessPage(ref.current)` and return `() => page.destroy()` for cleanup; `page.ready` resolves after the initial load. Remounts cancel superseded requests, and older GETs cannot overwrite a later save. Do not import the server service into that client component. A standalone module-script integration calls the same function and destroys its controller on navigation/unmount.

## Verified identity boundary

Pass `{tenantId, objectId}` only from library-validated Entra `tid`/`oid` claims. Retain signature, issuer, audience, expiry, state/nonce and PKCE validation. Require tenant `81c32413-015d-4ba8-a93b-e1c28e355738`. Never trust identity from a body, query, arbitrary header, decoded-but-unverified JWT, email or preferred username. The service checks shape and tenant; it cannot validate an application session for you.

Starters may retain only profile labels: extend existing JWT/session callbacks to retain `tid` and `oid` after OIDC validation. FastAPI can retain these nonsecret IDs in the integrity-protected profile session; Graph tokens still need encryption. Do not expose Graph credentials in browser DTOs. Implement and test a `verifiedEntraIdentity()` adapter (Python equivalent as appropriate).

After verified sign-in, upsert the identity directory by `(tenant_id, object_id)` with current name/email labels, even when audience access is denied. A validated CU Launch directory response may also populate this table before first sign-in. Record resolved group labels in `cu_launch_access_group`. These label records grant nothing. An admin must select an identity and save the policy. Without configured lookup, retain “Ask this person to sign in once, then reload.” Never activate a grant by matching an email claim. An authorized one-time setup lookup may supply an immutable account ID without increasing deployed-app directory permissions.

## Policy and service

The snapshot is `{revision, policy}`, with a positive safe-integer revision. Policy has exactly:

```json
{
  "schemaVersion": 1,
  "tenantId": "81c32413-015d-4ba8-a93b-e1c28e355738",
  "allowedUsers": [],
  "allowedGroups": [],
  "administrators": ["11111111-1111-1111-1111-111111111111"]
}
```

The all-ones ID is an example, never a bootstrap default. Arrays contain immutable object IDs in this tenant. Validation normalizes case/deduplicates, rejects unknown fields, limits each array to 1,000 IDs and requires at least one administrator. Use audience groups for large populations. Existing stronger/row-level/action-specific permissions still apply after this baseline guard.

Node exports `requireAccess(store, identity, loadGroupIds)`, `readAccessPolicy(store, identity)` and `updateAccessPolicy(store, identity, expectedRevision, candidate)`. Python exports `require_access`, `read_access_policy`, `update_access_policy`. Administrators and explicitly allowed users have independent grants and skip Graph. Other users must match any allowed group. Empty audience denies ordinary users. Audience groups never confer administration.

Map `AccessError.status/code/message` to safe responses: 401 sign-in required, 403 denied, 400 invalid policy/acting-admin lockout, 409 stale revision, 503 policy/DB/group verification unavailable. Never return raw Graph/DB exceptions. The group adapter maps recognized expired-session errors to `AccessError(401, "SIGN_IN_REQUIRED", "Sign in again.")`; unknown failures become 503. Do not share/cache policy or authorization results across requests. For sensitive writes, authorize close to the protected data operation in the app transaction as appropriate.

## Durable storage adapter

Reuse the existing PostgreSQL driver/ORM and non-destructive versioned migrations corresponding to `migration.sql`. No existing tables are dropped. Apps lacking a database need CU Launch's existing add-database flow, under its normal authorization rules, followed by application integration. No JSON-file, session-policy, browser-storage or in-memory fallback.

`store.read()` performs a fresh committed read of the singleton row and returns a snapshot or `null`. Convert driver bigint revisions into safe integers. Node `store.transaction(work)` calls `work(tx)` on ONE real DB transaction; Python `store.transaction()` is an async context manager yielding that transaction. Success commits and every exception rolls back. Never swallow transaction errors.

| Transaction method (Node / Python) | Required behavior |
| --- | --- |
| `readForUpdate()` / `read_for_update()` | `SELECT revision, policy FROM cu_launch_access_policy WHERE singleton = true FOR UPDATE` |
| `write(next, expectedRevision)` | Parameterized `UPDATE cu_launch_access_policy SET revision = $1, policy = $2, updated_at = now() WHERE singleton = true AND revision = $3`; return whether exactly one row changed |
| `audit(event)` | Parameterized INSERT of event/revision, actor tenant/object IDs, before/after policy and timestamp into audit on the SAME transaction |

The service rechecks the acting administrator under the lock and rejects stale edits, last-admin removal and self-removal. Keep the lock through authorization, compare-and-swap, audit and commit. Prisma: use `$transaction(async tx => ...)` and that `tx` for every statement. `pg`: acquire ONE pool client, BEGIN/COMMIT/ROLLBACK on it, then release it. psycopg: use one connection's transaction context. Independent autocommit queries violate this contract. Transaction aborts require a fresh review; do not replay a stale candidate automatically.

Bootstrap is a deliberate setup operation outside public HTTP routes: resolve explicitly approved initial administrators to verified immutable IDs, validate the policy, then INSERT revision 1 and a bootstrap audit atomically. Fail if a policy already exists; no UPSERT/reset. Verify the proposed IDs belong to the intended accounts/tenant. Initial audience is only what the owner requested. No first-visitor administrator, implicit portal-owner bypass, bootstrap URL or reset-on-start. Deploy migration and explicit seed through the app's controlled setup path before declaring readiness.

## In-app HTTP/UI contract

The supplied UI calls same-origin `/api/access-control`:

- **GET:** Authenticate and call `readAccessPolicy` FIRST, then return `{revision, policy, currentUser: {objectId}, users: [{objectId, name, email}], csrfToken}`. When lookup is installed, also return `appId`, `directoryLookupEnabled` and `groups: [{objectId, name}]`. Labels come from verified sign-in or validated CU Launch directory results in the same tenant. The directory is administrator-only. Set `Cache-Control: private, no-store` for policy/directory/error responses. Never embed this data in public HTML or shared caches. Selected IDs missing from the picker remain visible/removable. For a large directory extend the picker with bounded server search/pagination, retaining selected IDs; never silently truncate grants.
- **PUT:** Validate current administrator, CSRF, same-origin expectations, JSON content type, bounded body (e.g. 256 KiB), and exactly `{expectedRevision, policy}`. Derive actor exclusively from the validated session. Call `updateAccessPolicy`, returning only saved `{revision, policy}`. Issue a cryptographically random, session-bound CSRF token on GET and validate `X-CSRF-Token` with constant-time comparison on PUT. Reject missing/invalid token and foreign Origin, retain SameSite cookies, and prohibit wildcard credentialed CORS. Native server-action protection is appropriate when adapting the API, but each direct mutation entry point still needs protection. GET never mutates policy.

The page contains Allowed people, Allowed groups and Access administrators; filtering; four named audiences; review-before-save; and explicit conflict reload. Optional directory controls use [the lookup API contract](../../references/directory-lookup.md) through the app's own `POST /api/access-control/lookup`. Explicit candidate selection changes the draft only. Preserve every pending checkbox across searches; stale/aborted replies must not replace newer results or saved settings. UI disables the current admin checkbox; the server independently rejects self-removal. Forged client fields cannot grant authority. A 409 must not auto-merge/retry. Subsequent protected requests use the saved policy. Provide a minimal access-denied page and required auth routes outside audience checks to avoid redirect loops; expose no protected data there.

For **Use another account**, clear only the app session and request Entra `prompt=select_account` on the subsequent server-side authorization flow. Preserve the library's OAuth callback/state/PKCE and the existing scopes. A provider-wide picker is supported; a switch-only picker preserves ordinary SSO behavior. Next.js can pass authorization parameters through the third argument of server-side `signIn`, Express through its existing OIDC authorization options, and FastAPI/Authlib through `authorize_redirect`. Test the real authorization redirect and two cached accounts; no additional Graph permissions or global Microsoft logout are needed.

## Framework wiring

| Framework | Required integration |
| --- | --- |
| Next.js | Read installed `node_modules/next/dist/docs/app/guides/authentication.md` and `data-security.md`. Guard server data functions, every route handler and server action. Proxy/middleware/layout alone is insufficient. `/access` is an admin-guarded server page hosting client UI; the management API independently checks authority. Use request-scoped session helpers and no shared policy/result cache. |
| Express | Retain existing OIDC/session stack. Guard protected routers/data reads plus separately guard `/access` and management API for admins. Verify route order, method/path aliases and downloads. Reuse safe session/CSRF mechanisms. |
| FastAPI | Retain Authlib/OIDC validated sessions. Use async dependencies/service calls on protected routers/data functions plus separate management-admin checks. Middleware alone is insufficient. Map service errors to HTTP; use async DB transactions or a proper thread boundary for existing synchronous drivers. |

Reuse existing current-user Graph helpers. When absent implement equivalent delegated `User.Read` `/me/transitiveMemberOf`: full pagination, group IDs only, strict Graph HTTPS pagination destinations, no bearer forwarding on redirects, bounded timeouts and fail-closed errors. Do not forward incoming MCP tokens to Graph. This browser-session utility is not an MCP authorization replacement; MCP-only servers need their own validated-principal integration and an explicitly designed administration sign-in.

## Verification and recovery

Test actual page/API/action entry points: anonymous, wrong tenant, nonmember, allowed individual, member of each enabled group, admin, group failure, empty audience, malformed/missing policy and DB outage. Assert ordinary users cannot read policy/directory or mutate access. Exercise missing/foreign CSRF, forged actor/email, stale revision, simultaneous admin removals and audit rollback against the REAL adapter. Verify hostile labels render as text; restart/redeploy retains policy/audit; exact public `GET /api/health` still returns 200 independently of Graph/database.

Asset unit tests use transaction-contract fixtures and a simulated management API. They do not prove a target app's session validation, database adapter, CSRF, route coverage, migrations or live deployment. Record app-specific evidence in publishing lessons. Use approved accounts for live allowed/denied checks; do not spoof authentication to claim production proof.

If installation fails, preserve data and keep protected operations denying access. Recovery uses an existing admin or separately authorized offline DB operation verifying replacement immutable IDs, locking the singleton row, incrementing revision and auditing `access-policy.recovered` atomically. Never expose an emergency bypass, disable authentication, reset at startup or erase audit history. A code rollback must preserve policy tables and previously enforced restrictions.
