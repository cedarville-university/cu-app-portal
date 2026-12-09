# Managed app directory lookup

CU Launch can resolve exact Cedarville email addresses and Entra group names for an app's Access page. The feature is disabled by default. Its server API is separate from the Codex MCP API and browser authentication. Installing a plugin or changing an app's UI does not enable or deploy it.

## Authorization boundary

`POST /api/managed-apps/[appId]/directory` accepts a signed Entra v2 **application** access token for a dedicated directory API audience. It validates RS256 signature, issuer, audience, tenant, token dates, app-only claims and UUID principal IDs. It rejects delegated tokens, Graph tokens, browser cookies and MCP tokens. It then reads the named app's persisted Web App target and compares the caller's principal to the Web App's current **system-assigned runtime identity** through a read-only Azure ARM GET. The GitHub deployment identity is user-assigned and is not accepted. No naming fallback or ARM write occurs during authorization.

The authoritative subscription is `AZURE_PUBLISH_SUBSCRIPTION_ID`; target resource group and Web App must already be recorded for an eligible published Entra-enabled managed app. Missing, foreign, removed or replaced identities deny access. A foreign workload receives the same quiet 404 as an inaccessible app. Provider/configuration failures return 503.

Enabling this feature explicitly trusts eligible managed app servers. Those servers enforce their current **app-local Access administrator** and CSRF protections before calling. Actor IDs are derived from the app's verified Entra session and audited as **app-reported**; CU Launch does not independently inspect each app's policy database or treat portal ownership as runtime administrator authority. Managed workload tokens stay on the server. URL/audience settings are not authorization credentials.

## Operator setup

1. Apply migration `20261209160000_app_directory_lookup` before enabling the endpoint.
2. Provision a dedicated single-tenant Entra API registration/service principal. Use application ID URI `api://<client-id>` and configure `api.requestedAccessTokenVersion=2`. No browser redirect, application secret in consuming apps, or directory Graph permission for managed apps is needed. This service uses an explicit workload ACL, including role-less app-only tokens; an assignment-required enterprise application needs separately administered app assignments. Verify the actual token version/audience from a permitted runtime identity before enabling. Do not reuse Graph, managed-browser-login or MCP audiences.
3. Verify the existing central directory registration's read consent. Its authoritative email resolver uses `User.Read.All` (UPN/mail/SMTP aliases and member eligibility); group name lookup can use the already-approved `GroupMember.Read.All` or an appropriate basic group-read permission. No Graph writes are performed. `ENTRA_DIRECTORY_TENANT_ID` must match `AZURE_PUBLISH_TENANT_ID`.
4. Configure `PORTAL_APP_URL` as the canonical HTTPS origin, `PORTAL_DIRECTORY_LOOKUP_AUDIENCE=<dedicated API client UUID>`, and `PORTAL_DIRECTORY_LOOKUP_ENABLED=true`. Existing publishing tenant/subscription/resource-group settings and central directory credentials remain required. Apply the same settings to portal and setup/publishing worker processes; otherwise those workers cannot supply app settings consistently.
5. Deploy the portal and workers under normal release approval. Publishing, or separately authorized Repair Publishing Setup for an existing Entra app, supplies `CU_LAUNCH_DIRECTORY_URL` and `CU_LAUNCH_DIRECTORY_AUDIENCE`. These names are reserved by the `CU_LAUNCH_` prefix. Setup does not install an app's Access route or data migrations. Existing apps require the [utility integration](../../plugins/cedarville-app-portal/skills/cu-launch-utilities/references/directory-lookup.md).
6. Verify live lookup with an approved app administrator and its runtime identity. A healthy app, saved setting, local fixture or successful build does not establish tenant consent or live lookup.

The response and app-adapter contract lives in the installed [utility reference](../../plugins/cedarville-app-portal/skills/cu-launch-utilities/references/directory-lookup.md). User lookup returns zero/one immutable identity; ambiguous accounts fail with HTTP 409. Group prefixes return at most 25 candidates, with `hasMore` prompting a narrower search. No result grants access: selection goes through the app's existing reviewed, revision-checked policy save.

## Quota, audit and failures

The broker locks the app row and claims a durable `DirectoryLookupEvent` before Graph. All kinds and app-reported actors share a rolling 60-request/minute quota, so changing actor IDs does not evade the limit. Failed Graph requests consume quota. Audit rows include authenticated workload ID, app-reported actor IDs, lookup kind/outcome, result count and timestamps; they contain no query, email, password or token. A failed final audit write withholds results. Cleanup removes at most 500 expired rows for that app per claim after 30 days; idle app rows can remain longer until a subsequent claim or explicit maintenance.

429 includes Retry-After. Clients preserve policy/drafts and do not retry automatically. In app-facing adapters, broker 401/403/404 become 503 setup/unavailable errors so the valid app administrator is not asked to reauthenticate. Local missing/expired user sessions retain 401; ordinary users retain 403. A missing local adapter 404 means feature unavailable; empty matches are 200 with empty arrays. Health and existing app access remain independent of directory lookup availability.

ARM, JWT key retrieval, Graph, database operations and total requests have bounded deadlines. Every provider request rejects redirects and uses a fixed destination. No recovery operation, provider permission grant, app restart, publish or setup repair is performed by lookup.

## Verification

The broker suite signs real JWT fixtures and tests routing/auth/ARM binding, field/size limits, provider failures, ambiguity and audit failure. Real PostgreSQL ledger tests deliberately race 65 requests and require exactly 60 successful claims. Run only against a disposable local database named `directory_lookup_test`:

```bash
DATABASE_URL=postgresql://lookup:local_fixture_only@127.0.0.1:55440/directory_lookup_test npm run prisma:migrate:deploy
DIRECTORY_LOOKUP_TEST_DATABASE_URL=postgresql://lookup:local_fixture_only@127.0.0.1:55440/directory_lookup_test npm test -- src/features/app-directory
```

The tests reject non-loopback targets and other database names. Normal `npm test` skips these database cases unless the explicit test URL is supplied. No tests contact Azure/Entra/Graph. Live runtime identity, API registration/consent and pre-first-sign-in lookup remain separate deployment checks.
