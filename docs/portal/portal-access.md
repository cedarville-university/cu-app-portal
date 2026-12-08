# CU Launch access by allowed users or groups

CU Launch can limit its website and Codex plugin to individually approved Cedarville accounts or members of allowed Entra groups. A user needs either match. Admins follow the same rules. Removing an individual entry does not revoke access the user still receives through an allowed group.

## Rollout and first activation

1. Apply migration `20261208120000_portal_access` with `npm run prisma:migrate:deploy` before running the updated portal. It creates the policy in unrestricted review mode. A missing policy or database failure denies protected access.
2. Deploy the updated portal, keeping restrictions paused while all old portal processes drain. Both website and plugin must run the updated admission checks before activation.
3. Verify the directory registration permissions below if group access or user preapproval will be used.
4. Open **Admin → Access**. Review the existing Users page, the first-activation user count, individual allowances and groups. Group names are searched by their beginning; refine searches that return 25 results. Duplicate names are distinguished by their immutable object IDs.
5. Confirm **Activate restrictions**. One transaction adds every existing local user to Allowed Users, verifies an explicitly allowed admin and enables restrictions. This includes users seen only through the plugin and users with no recorded last sign-in. An admission racing activation either finishes before the preservation snapshot or sees the enabled policy.
6. Verify existing users on both surfaces, an explicitly approved new account, a group-only account, and an ineligible account. Local automated tests do not establish live tenant permission or sign-in success.

First activation runs only once. Later activation requests retain the lists. Newly admitted group members are not automatically added as individual users. An admin may pause restrictions to restore Cedarville-wide access; users arriving during a pause are not automatically preserved on reactivation.

At least one portal ADMIN must remain explicitly listed in Allowed Users after activation, even while paused. Group-only admin eligibility is insufficient for this safeguard. Admin-role and allowed-user removal share one database lock and recheck the acting admin inside the transaction, so simultaneous edits cannot bypass it. To remove the protected allowance, first explicitly allow another admin.

## Managing users and groups

- **Allow a user** resolves a unique authoritative Cedarville email (UPN, primary mail or SMTP alias) through Entra and saves the immutable user object ID. Alternate contact addresses do not grant access, and ambiguous matches across directory pages are rejected. It can approve someone before their first sign-in. An email rename keeps the grant attached to the same identity; reusing the old address does not transfer access.
- **Find an Entra group** searches directory names. Selecting a result re-resolves its object ID on the server before saving its current name. Direct and nested members qualify. Names are labels; IDs control authorization.
- Allowed lists support search, pagination and removal. Existing app ownership, collaboration invitations, repositories and role assignments are unchanged. Collaboration invitations do not bypass portal eligibility.
- Additions, removals, activation and pause are recorded atomically in the existing Events log, with the acting admin and policy revision. A failed audit write rolls the policy change back.

## Directory registration

Reuse `ENTRA_DIRECTORY_TENANT_ID`, `ENTRA_DIRECTORY_CLIENT_ID`, `ENTRA_DIRECTORY_CLIENT_SECRET` and `ENTRA_ALLOWED_EMAIL_DOMAIN=cedarville.edu`. Browser Graph tokens and MCP resource tokens are not used as Graph credentials.

The directory app needs Microsoft Graph **application** read permissions with administrator consent:

- `User.Read.All` for the existing eligible-user lookup and `/users/{oid}/transitiveMemberOf` membership IDs.
- `GroupMember.Read.All`, or an already-approved equivalent group read permission, for group listing and resolving names. No Graph write permission is needed for this feature.
- `Member.Read.Hidden` only if access must depend on hidden membership groups. Without it, those memberships must not be relied on to qualify a user.

Permissions must be verified in the live tenant. This change does not grant consent, modify registrations or change generated app starters. See [Graph group listing](https://learn.microsoft.com/en-us/graph/api/group-list?view=graph-rest-1.0) and [transitive user memberships](https://learn.microsoft.com/en-us/graph/api/user-list-transitivememberof?view=graph-rest-1.0).

## Revocation and failures

Every protected website server request and authenticated plugin request checks current policy and individual grants. Group membership evidence is cached per process for at most four minutes from the beginning of its lookup; cache hits do not renew that deadline. Network membership fetches run outside database transactions and policy locks. Fresh evidence is compared with current grants under the lock before admission or an admin change. Group fetches have a ten-second overall deadline, fixed-origin pagination, redirect rejection and response validation. Expired evidence is never used to allow access during an outage.

Local list edits apply to subsequent requests immediately. Externally changed memberships stop qualifying a user within five minutes after Graph reflects the change. Microsoft's own directory propagation can take longer. Already-rendered content and operations that have already started cannot be recalled.

Explicit allowances work without Graph. Group-only access fails closed if directory credentials, permissions or membership verification are unavailable. A denied browser sign-in goes to a plain access page; unavailable verification offers a retry. Revoked existing sessions no longer authorize protected pages or actions. The plugin returns HTTP 403 with `FORBIDDEN` for a valid but ineligible identity, without an authentication challenge loop.

Login/logout, required Entra callbacks, public health and share-link resolution remain available. Normal tenant, issuer, audience, scope and Cedarville domain validation continue to apply. E2E auth bypass remains test-only and cannot be enabled in production.

## Local verification

Run the regular unit suite and build:

```bash
npm test
npm run build
```

Database and browser integration checks require a disposable local PostgreSQL database named exactly `portal_access_test`. The tests reject remote hosts or other database names. Never point these checks at an existing portal database: fixture setup deliberately removes users and grants in the disposable database.

```bash
docker run --rm -d --name cu-launch-access-tests \
  -e POSTGRES_USER=access -e POSTGRES_PASSWORD=access \
  -e POSTGRES_DB=portal_access_test -p 127.0.0.1:55438:5432 postgres:16-alpine
# Wait until PostgreSQL is ready.
DATABASE_URL=postgresql://access:access@127.0.0.1:55438/portal_access_test npm run prisma:migrate:deploy
PORTAL_ACCESS_TEST_DATABASE_URL=postgresql://access:access@127.0.0.1:55438/portal_access_test npm test -- src/features/portal-access/database.integration.test.ts
PORTAL_ACCESS_TEST_DATABASE_URL=postgresql://access:access@127.0.0.1:55438/portal_access_test npx playwright test --config playwright.access.config.ts
docker stop cu-launch-access-tests
```

The dedicated browser configuration starts its own server on port 3018 with authentication bypass disabled, dummy Entra configuration and a locally signed test session. It verifies that the same still-valid Auth.js cookie loses protected-page access when its allowance is removed, without contacting Entra. Directory credentials are explicitly blanked so group-search failure checks cannot contact the live tenant. The normal Playwright run skips this fixture case; run it through the dedicated isolated configuration. Live Graph, SSO and production activation require separate verification after deployment.
