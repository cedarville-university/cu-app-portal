# App display names and stable infrastructure

The **CU Launch name** form in App Details → Overview changes only the label shown in CU Launch. It is available to the owner and administrators wherever full app management is already available. Existing onboarding routing remains in place. Collaborators can still manage their existing app capabilities but cannot rename it.

The form explains that renaming does not update branding or text inside the deployed app. Those changes require editing the app's code separately. There is no automatic repository edit, commit, publish, app restart, provider rename, data copy, identity registration, or new resource allocation when the label is saved.

## Identities and naming

- `AppRequest.id` remains the permanent portal identity.
- `appName` is the mutable display label. Input is trimmed, limited to 1–100 characters, must contain a Unicode letter or number, and cannot contain control characters. Infrastructure creation retains its existing stricter name validation.
- `infrastructureName` is an immutable snapshot of the original name used by naming fallbacks. Migration `20261202160000_stable_app_infrastructure_name` backfills it from current names without touching saved resource targets. The database initializes new values on insert, including inserts from older clients, and rejects attempts to change them.
- The existing `appNameKey` claims display labels case-insensitively. The naming trigger checks legacy rows with no key and serializes concurrent rename/keyed claims. Existing duplicate labels are not renamed or rekeyed in bulk; a rename must choose an available label. Existing import creation paths retain their unkeyed, duplicate-label behavior, avoiding new failures after repository creation. Global uniqueness across future unkeyed imports is not introduced by this change.
- The launch alias is an independent share-link identifier. Renaming the display label does not change or retire the alias. Owners/admins can explicitly replace it through **Share link → Change share link**, after acknowledging that the old link will break. Replaced aliases are removed rather than retained. See [share links](launch-links.md#changing-a-link).

The rename action authorizes the current owner/admin in a database transaction. It excludes the current app from name availability checks, translates uniqueness races into a useful conflict error, and uses an optimistic old-name condition to prevent stale audit values if two renames race. The same transaction writes `APP_DISPLAY_NAME_CHANGED` with `requestId`, `actorUserId`, `oldName`, `newName`, and the new `appName`. Failure to write the audit entry rolls back the rename. An unchanged name is a successful no-op.

Only the display name, collision key, and normal `updatedAt` timestamp change. App IDs, aliases, collaborators, invitations, submitted configuration, publishing history, repository targets, environment variables, authentication configuration, database targets/data, and published addresses remain attached to the same app.

## Publishing and secret stores

Publishing and repair share `resolvePublishTargetNames`. Saved Web App, database, managed identity, Key Vault, hostname, and primary published URL take precedence over derived names. Missing names derive from `infrastructureName` and the unchanged app ID. Saved resource group, App Service plan, and PostgreSQL server also take precedence over shared defaults. Human-readable resource tags may reflect the new display label during a later requested publish/repair; ownership tags continue using the same app ID.

The managed secret-store and user-secret paths use the frozen identity for a missing Key Vault name. A saved vault name is retained even when its URI must be recovered. Both the portal UI and MCP environment-settings paths load the frozen identity and saved resource group. Existing app settings continue targeting the persisted Web App. Rename itself does not invoke any of these provider operations.

## Coordinated rollout

1. Apply migration `20261202160000_stable_app_infrastructure_name` using the normal migration procedure. It is additive and does not rewrite resource targets. Existing code can continue inserting and updating records while this migration is present.
2. Generate Prisma Client and build/deploy all updated publishing jobs and repository-import workers. Confirm each running Azure job uses the new image before exposing the rename form. Publishing/repair must not be handled by an older worker after display names change.
3. Deploy the updated portal. Its deployment workflow does not automatically apply database migrations. No new setting, app registration, DNS record, or Fastly change is required for renaming.
4. For a pilot app, record the ID, alias, repository, Web App, database, managed identity, Key Vault, and published URL. Rename it through App Details, verify the old/new audit values, and confirm those identities are unchanged. After explicitly requesting publish/repair or an environment-variable update, confirm they still target the original resources.

After any app has been renamed, keep the updated worker/portal naming logic in service. Rolling back to code that derives names from the mutable label can target different resources. Do not drop the identity column or trigger as a routine rollback. Reverting a display label through the authorized form is independent of rolling back code and preserves the audit trail.

## Verification

Targeted tests exercise publish, repository deployment secrets/OIDC, repair, Key Vault fallback, and live environment settings using a changed display label plus original infrastructure identity and persisted targets. Rename-action tests cover owner/admin access, validation, case-insensitive conflicts, uniqueness races, unchanged labels, stale concurrent writes, and old/new audit data. The local browser test checks the real action and database trigger, compares app/resources/relations before and after, follows the unchanged alias, and verifies legacy and concurrent database name claims.

```bash
npm run prisma:generate
npm run prisma:migrate:deploy
npm test -- src/features/publishing/azure/naming.test.ts src/features/publishing/azure/runtime.test.ts src/features/publishing/setup/service.test.ts src/features/env-vars src/features/app-details/rename-action.test.ts
PORTAL_APP_URL=http://127.0.0.1:3000 LAUNCH_SHARE_BASE_URL= npm run test:e2e -- e2e/launch-links.spec.ts
npm run build
npm run build:publish-worker
npm run build:repository-import-worker
```
