# CU Launch lifecycle rollout

This change covers the December 16 engineering review. The listed plugin carries updated instructions. The portal and worker changes require a coordinated rollout.

## Release order

1. Inspect existing repository bindings and unresolved collaborator removals using [repository lifecycle operations](repository-lifecycle.md). Check the Azure inventory below. Confirm ambiguous ownership manually before cleanup. No historical resources are automatically reassigned.
2. Drain old publishing, repair and import writers. Apply migration `20261216193000_app_lifecycle_integrity` and regenerate Prisma Client. Existing app rows keep their saved targets and legacy fallback names. New rows receive an immutable, unique 14-character suffix.
3. Run the worker preflight before pushing the affected images. Roll out the repository import worker and publishing worker before allowing the new portal to create work. Keep old and new writers from overlapping. The separate enrollment service does not gain new privileges.
4. Verify the deployed catalog and the listed plugin independently using [plugin operations](codex-workspace-plugin.md). In a fresh session check owner callback registration, read-only administrator access, disabled self-service and a harmless authenticated tool call. Check an authorized disposable app through both the portal and plugin.
5. For rollback, pause new submissions, settle in-flight operations and preserve the additive columns and original bindings. An older worker cannot safely interpret all new import or dispatch states. Do not drop the migration or replay an uncertain provider write to resolve an interrupted deployment.

## Read-only Azure inventory

Run against the intended environment before cleanup. Investigate duplicate names, missing scope and conflicting provider identifiers or tags. A unique local row alone cannot prove ownership.

```sql
WITH bindings AS (
  SELECT a.id, b.kind, lower(b.scope) AS scope, lower(b.name) AS name
  FROM "AppRequest" a CROSS JOIN LATERAL (VALUES
    ('web', 'global', a."azureWebAppName"),
    ('vault', 'global', a."azureKeyVaultName"),
    ('identity', a."azureResourceGroup", a."azureManagedIdentityName"),
    ('database', a."azurePostgresServer", a."azureDatabaseName")
  ) b(kind, scope, name)
  WHERE b.name IS NOT NULL
)
SELECT kind, scope, name, array_agg(id ORDER BY id) AS apps
FROM bindings GROUP BY kind, scope, name
HAVING count(*) > 1 OR scope IS NULL;
```

## Regression coverage

Paths in this table are relative to `src/features` unless indicated. For live exceptions see [technical operations](technical-operations.md) and [publishing recovery](publishing-worker.md).

| Review item | Behavior to verify | Regression files |
|---|---|---|
| 1 | Both import routes reuse authorized bindings and deny unrelated or ambiguous requests. A first adoption in a managed organization requires an admin. | repository-imports/actions.test.ts, adoption.test.ts |
| 2 | Azure names avoid common-prefix collisions. Unconfirmed resources remain untouched. | publishing/azure/naming.test.ts, arm-client.test.ts, ownership.integration.test.ts |
| 3 | Two publishes and a repair retain all shared redirects. Only confirmed default-host callbacks are retired. | publishing/azure/graph-client.test.ts, ownership.integration.test.ts, app-deletion/external.test.ts |
| 4 | Revocation failures remain visible, a retry finishes cleanup and prior audits cannot override a revoked grant. | repositories/grant-removal.integration.test.ts, collaboration-invites/remove-collaborator.test.ts |
| 5 | Ordinary edits preserve repair ownership. Reset expires a stopped token and rejects late work. | publishing/app-health.integration.test.ts, publishing/setup/service.test.ts, repair-publishing-setup.test.ts |
| 6 | Recovery persists a matching MCP probe and publication time together and rejects superseded evidence. | publishing/app-health.integration.test.ts, refresh-app-status.test.ts |
| 7 | Concurrent saves, replacements and deletions survive publish and repair. | publishing/azure/provision.test.ts, arm-client.test.ts |
| 8 | Partial targets remain available to cleanup. Portal deletion and stale confirmations cannot lose tracked resources. | publishing/azure/provision.test.ts, app-deletion/actions.test.ts |
| 9 | Owner callback instructions, read-only admin guidance and published file checks stay aligned. | portal-mcp/plugin-package.test.ts, scripts/plugins/verify-portal-release.test.ts |
| 10 | The panel, digest and plugin agree on reviewed findings and verified fixes. | security-review/panel.test.tsx, notifications/security-review-digest.test.ts, portal-mcp/tools/get-app-security-review.test.ts |
| 11 | Matching code survives line movement. Changed or recurring code gets a new decision. | security-review/occurrence.test.ts, scripts/hosted-apps/test_nightly_scan.py |
| 12 | Dependabot settings have independent recorded outcomes. | repositories/github-app.test.ts |
| 13 | An unverified import cannot advertise a live address or premature publish action. | app-requests/get-app-summary.test.ts, src/app/apps/page.test.tsx |
| 14 | A missing health route may fall back to a working homepage with a warning. A timeout or failing route cannot. | publishing/azure/verify-deployment.test.ts, publishing/refresh-app-status.test.ts |
| 15 | Rejections, uncertain dispatch, unrelated pushes and recovery use correlated workflow evidence. | publishing/run-publish-attempt.test.ts, recovery.test.ts |
| 16 | Local upload resumes the same marked repository and app after interruption. | repository-imports/adoption.test.ts, actions.test.ts |
| 17 | Database verification uses the actual reviewed or default checkout. | app-operations/probe-capability.test.ts |
| 18 | Removed deployments keep their alias reservation, lose the directory entry and expose management options. | app-deletion/actions.test.ts, confirm-delete-form.test.tsx, public-apps/queries.test.ts, src/app/apps/page.test.tsx |
| 19 | Invalid import fields retain the draft and public apps require acknowledgement. | repository-imports/add-existing-app-form.test.tsx, actions.test.ts |
| 20 | Rename completes without invalid React nesting. | e2e/launch-links.spec.ts |
| 21 | Replayed mutations expose historical receipts. Create and publish recover known object IDs without repeating writes. | portal-api/idempotency.test.ts, portal-mcp/server.test.ts |

## Operational limits

- Legacy saved source decisions retain their old keys until fresh evidence arrives. The first fingerprinted scan may restart a reminder. New receipts without a fingerprint are deliberately scoped to the observation. A complete clean interval ends continuity.
- Uncertain legacy GitHub dispatches can require operator review. Notification decisions are recorded before best-effort delivery. A crash in between can still prevent an email.
- Azure and PostgreSQL do not share a transaction. After an interrupted external write, verify the recorded target and provider state before retrying. Custom-domain redirects and missing sites require manual review.
