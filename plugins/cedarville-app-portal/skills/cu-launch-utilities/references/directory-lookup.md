# CU Launch managed-app directory lookup

Use this reference when an app's Access administrator needs to add a person by Cedarville email before first sign-in, or find an additional Entra group by name. Keep policy authorization in the app using immutable IDs. This service only resolves candidates and does not grant app access.

## Prerequisites and trust boundary

Read the [Access contract](../assets/access-control/README.md) and preserve the user's approved initial administrators/audience. The portal service must be deployed and explicitly enabled with its dedicated Entra API audience. An Entra-enabled, successfully published managed app needs its existing system-assigned **runtime** managed identity. GitHub's user-assigned deployment identity is a different identity.

Publishing or separately authorized Repair Publishing Setup supplies `CU_LAUNCH_APP_ID`, `CU_LAUNCH_DIRECTORY_URL` and `CU_LAUNCH_DIRECTORY_AUDIENCE`. These are managed settings; their presence is configuration, not proof of a working lookup. If missing or denied, explain the setup/deployment requirement and preserve observed-user filtering. Follow existing publish/repair authorization; do not silently repair, invent an API, copy credentials or broaden Graph permissions. Initial administrator bootstrap still requires an independently verified immutable identity; this UI cannot bootstrap its first administrator.

The app server verifies its **current app-local Access administrator** before every lookup. The broker authenticates the app workload and compares its signed principal with the current system-assigned identity of that app's recorded Azure Web App. The app asserts the acting administrator IDs for audit; CU Launch does not independently read the app's policy database. Neither an app ID nor browser/Graph/MCP tokens authenticate this service. Portal ownership does not grant app-local administrator rights.

## Broker API

Call server-to-server only. The URL comes from `CU_LAUNCH_DIRECTORY_URL` and has the exact form `https://<canonical-cu-launch-origin>/api/managed-apps/<CU_LAUNCH_APP_ID>/directory`. Obtain a runtime managed-identity token for `api://<CU_LAUNCH_DIRECTORY_AUDIENCE>/.default`. Keep it out of HTML, browser fetches, logs and persistent app storage.

POST JSON (at most 2 KiB) with `Authorization: Bearer <runtime-token>` and `Content-Type: application/json`:

```json
{
  "kind": "user",
  "query": "person@cedarville.edu",
  "actorTenantId": "81c32413-015d-4ba8-a93b-e1c28e355738",
  "actorObjectId": "<object ID from the verified administrator session>"
}
```

Derive both actor fields on the server; the browser supplies only `kind` and `query`. A user query resolves an exact authoritative Cedarville email, UPN or SMTP alias. It returns zero or one eligible directory member; ambiguous matches are rejected. A `group` query searches name prefixes of 2–100 characters and returns at most 25 candidates. When `hasMore` is true, ask the administrator to refine the group name. Display duplicate group names with IDs so selection is explicit.

Every successful response has exactly these envelope fields:

```json
{
  "schemaVersion": 1,
  "appId": "<managed app ID>",
  "tenantId": "81c32413-015d-4ba8-a93b-e1c28e355738",
  "kind": "user",
  "users": [{"objectId": "<immutable UUID>", "name": "Directory name", "email": "person@cedarville.edu"}],
  "groups": [],
  "hasMore": false
}
```

Group queries return `users: []` and `groups: [{objectId, name}]`. Validate expected app/tenant/kind, UUIDs, bounds and labels before storing or rendering results. Typed text is never an authorization key. Failures are safe HTTP 400 invalid input, 401 invalid workload token, quiet 404 inaccessible target, 409 ambiguous user, 429 throttling with Retry-After, or 503 unavailable. No-match users return HTTP 200 with an empty array. The broker serializes a persistent 60-per-minute limit per app; failed provider calls consume quota and audit failure returns no result. Do not automatically replay lookups after throttling or uncertain writes.

## App adapter and reusable clients

Copy [directory-client.mjs](../assets/access-control/directory-client.mjs) and [its TypeScript declarations](../assets/access-control/directory-client.d.mts) into a server-only feature folder; install `@azure/identity`. Preserve the app's current framework and authentication. Example Next.js/Express service, after the existing administrator guard:

```js
const client = createDirectoryLookupClient({
  url: process.env.CU_LAUNCH_DIRECTORY_URL,
  audience: process.env.CU_LAUNCH_DIRECTORY_AUDIENCE,
  appId: process.env.CU_LAUNCH_APP_ID,
});
const result = await client.lookup({
  kind, query,
  actorTenantId: verifiedAdministrator.tenantId,
  actorObjectId: verifiedAdministrator.objectId,
});
```

For FastAPI copy [directory_client.py](../assets/access-control/directory_client.py), install `azure-identity`, create `create_directory_lookup_client(url=..., audience=..., app_id=...)`, and run the synchronous `client.lookup(payload)` through `await asyncio.to_thread(...)`. The clients enforce fixed HTTPS destinations, response shape, deadlines and safe errors; production identity acquisition uses only ManagedIdentityCredential. Injected transports/tokens are local test seams, not production bypasses.

Implement administrator-only `POST /api/access-control/lookup` with the same session/Origin/CSRF protections as policy saves. Accept exactly `{kind, query}`; bound its body and reject forged actor fields. Recheck current administrator authority immediately before calling CU Launch and derive the actor from that verified session. Keep local user-session 401/403 responses distinct from upstream workload failures: translate broker 401/403/404 into local 503 with its safe `DIRECTORY_*` code, so a configured-identity failure does not sign out a valid administrator. Forward other safe statuses and Retry-After; keep no-store responses. HTTP 404 from a missing local lookup adapter means configuration is unavailable, not an empty search result. A denied ordinary user must cause no broker request.

Store validated returned users in the app identity-label table and group labels in `cu_launch_access_group`, without changing the access policy. For an existing installation, add a new non-destructive migration; never edit an already-applied migration. Return these labels and optional `directoryLookupEnabled` in the management GET. The supplied UI adds explicit selection to the existing review/save workflow. Search, lookup and selection must preserve pending edits, custom groups, selected IDs absent from results and the current administrator safeguard.

Keep the four built-in CU audiences, `User.Read` current-user membership checks and all page/API/action guards. Extra directory-read Graph credentials stay in CU Launch; managed apps receive no directory-wide Graph permission. Add the optional managed lookup settings to this app's publishing manifest/documentation when integrating.

## Verify and report

Test real route guards/CSRF, a person absent from prior sign-ins, duplicate groups, ambiguous emails, forged actors, malformed/foreign responses, expired identity, 429/503, retained drafts and stale/disposed UI requests. Lookup alone must leave policy and audit revisions unchanged; a reviewed save uses the normal transaction/audit contract. Test real account switching as described in [Access control](access-control.md).

Distinguish local provider fixtures from deployed lookup and actual Entra consent. Record the app's source/deployment, configured identity, actual lookup and final policy in publishing lessons. A working local mock or portal configuration does not establish live Azure lookup. Stop on access/provider failures under normal recovery rules; preserve existing grants and administrator access.
