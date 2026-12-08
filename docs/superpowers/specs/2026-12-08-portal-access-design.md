# CU Launch allowed users and groups

Status: approved and implemented in the feature worktree, 2026-12-08. Verification is recorded in the companion plan; production rollout remains separate.

## Intent

Limit CU Launch to approved Cedarville users while preserving everyone who already uses it. One policy must cover the website and the Codex plugin. An administrator manages the policy in CU Launch.

## Agreed decisions

- A Cedarville identity qualifies if its Entra object ID is explicitly allowed OR it belongs directly or transitively to any allowed Entra group. Normal tenant, issuer, audience, scope and Cedarville domain checks remain prerequisites.
- Apply the policy to both website sessions and every authenticated Codex plugin request.
- Access removal must take effect on subsequent protected requests within five minutes, including existing sessions. CU Launch list changes can take effect immediately. For external membership changes, the interval begins once Graph reflects the change; Microsoft propagation cannot be guaranteed by this app.
- Admins follow the same policy. Prevent edits that leave no portal admin with an explicit allowed-user entry. Existing protection against removing the last ADMIN role remains and is extended to preserve this access invariant.
- Deploy in unrestricted review mode. An admin explicitly activates restrictions after reviewing the lists. First activation adds every existing User row to Allowed Users, including website-only and plugin-only users and records without a recorded last sign-in. This preservation runs only once.
- Admins search Entra groups by name and select a result. Store the immutable group object ID and display its name and ID to disambiguate duplicates.

## Approaches

The shared database policy is the fitting approach because CU Launch already owns user records, admin roles and both authentication paths. Reuse its app-only directory credentials so both authentication paths use the same membership evidence without depending on a browser Graph token.

For rollout, automatic restriction during deployment was considered. The user selected explicit admin activation so the preservation snapshot includes anyone arriving during rollout and the lists can be reviewed first.

For group management, manually entering object IDs with labels was considered. The user selected directory name search for ease of administration. Graph read permissions must be verified before production group access is claimed.

## Policy storage and identity

Add a singleton policy row, allowed-user records keyed by normalized Entra object ID, and allowed-group records keyed by normalized Entra group ID. Allowed users are independent of local User rows so admins can approve a coworker before their first sign-in. Resolve an entered Cedarville email through the existing directory user lookup, then save the immutable identity and display information. Email aliases or email changes cannot transfer a grant to a different Entra identity.

Record the first activation timestamp and a monotonically increasing policy revision. Keep optional source information for preserved versus manually added users. New User rows never automatically become explicit grants after first activation. Qualifying through a group does not create a permanent individual allowance.

A database migration creates the schema and the unrestricted singleton. No production data is changed or production policy activated during this development task.

## Activation and concurrency

First activation runs atomically: serialize policy edits, lock User inserts while taking the snapshot, insert missing allowances for all existing users, verify an explicitly allowed admin, mark first activation and enable the policy. Successful unrestricted website sign-in and plugin actor upserts must participate in the same singleton locking protocol, so a check-before-activation cannot create an unpreserved user after activation. The displayed preview gives current user and group totals and explains that the final snapshot is taken at activation. A second activation request is idempotent and cannot restore allowances subsequently removed.

Serialize access edits and admin-role edits through the same singleton lock and transaction protocol, so simultaneous removals cannot defeat the last accessible admin safeguard. Verify the acting admin is still authorized for a policy mutation inside that protocol. Granting ADMIN does not exempt a user from the policy; a role edit that removes the last explicitly allowed admin is rejected. Keep initial-admin bootstrap functional before activation.

Builder call: provide a reversible pause restriction action for an authorized admin, with clear confirmation that Cedarville-wide access resumes. Pausing and re-enabling never repeats preservation. Missing policy state or database failures deny protected access rather than silently selecting unrestricted mode.

## Shared access service

Expose a server-side access decision function taking a verified identity and explicit policy inputs for allowed users and allowed groups. A service loads the current database policy and calls it. Decision order: validate identity/domain, check policy enabled state, check explicit user ID, then check groups only if the configured group list is nonempty. Return a structured allow/deny/unavailable result for caller-specific messages. Never trust group IDs or access decisions supplied by a client.

Fetch direct and nested group IDs using Microsoft Graph /users/{oid}/transitiveMemberOf with the existing app-only directory registration. Validate response shapes, normalize IDs, filter directory roles out, follow pagination only on the fixed Graph origin and the same membership path, reject redirects and repeated pages, and bound the entire lookup with a timeout. Do not expose tokens, provider bodies or directory details in errors.

Builder call: cache membership IDs server-side for at most four minutes, keyed by verified Entra object ID. Compare against the current policy and explicit user grants on every protected request; cached allow decisions cannot survive a policy edit. Shared persistent cache or strictly bounded per-process cache is acceptable if multiple instances cannot extend the lifetime. Do not serve expired membership evidence after a Graph failure. Explicit individual grants remain usable without Graph. Missing configuration and Graph errors fail closed for group-only access.

## Website and plugin enforcement

The website checks access before creating/updating a successful sign-in record. Recheck in the central server session boundary used by pages, route handlers and server actions so a still-valid Auth.js cookie cannot bypass revocation. Middleware may remain an optimistic session check; protected data and mutations must pass the server boundary. Preserve test-only E2E bypass behavior and its production prohibition.

Provide an access-denied page with plain instructions to contact a CU Launch administrator, and a distinct retryable message when membership verification is unavailable. Keep login, logout, required Entra callback routes, health and public share-link resolution reachable. Unauthenticated requests keep the usual sign-in behavior. An invitation grants collaboration only; an invitee must also qualify for portal access.

The plugin validates its bearer token normally, then runs the shared policy before upserting/resolving the actor or invoking an MCP tool. Return a safe FORBIDDEN response for ineligible principals and a safe unavailable/provider response for failed verification. Do not trigger repeated authentication challenges for a valid but unauthorized identity. Group-only users remain group-dependent on later requests.

## Admin operations

Add an Access section using existing admin navigation, styles, forms and pagination. It supports:

- Current mode, activation history, totals, and first-activation preservation preview.
- Searchable/paginated Allowed Users, with source, identity and removal; adding a user by Cedarville email after directory resolution.
- Searchable/paginated Allowed Groups with removal; search directory group names and select a verified result by immutable ID. A save re-resolves the ID server-side rather than trusting a posted label.
- Clear empty, no-results, permission/unavailable, pending, validation and success feedback. Explain OR matching and that removing an individual allowance leaves group-based access possible.
- Activation and pause confirmations, plus useful inline feedback for the last accessible admin safeguard.

All reads and mutations require the existing ADMIN role and current portal eligibility. Audit access additions, removals, activation and pause using the existing audit log with actor identity and target IDs. Do not add policy administration tools to the plugin in this change.

## Validation and rollout

Use meaningful tests for the OR policy, nested membership pagination and failures, explicit-user behavior during Graph outages, denied first sign-in without user creation, existing browser-session revocation, plugin authorization before actor resolution, group-only non-grandfathering, activation idempotency/preservation, concurrent last-admin safeguards and admin UI authorization/feedback. Test the preservation transaction against disposable PostgreSQL where available; do not reset an existing database.

Run the relevant auth, directory, admin and plugin suites, Prisma validation/generation, a production build, and applicable Playwright checks. Update README and portal setup documentation with migration order, Graph read prerequisites, activation and pause behavior, Graph propagation limits and verification steps. Live tenant permissions and live sign-in remain unverified unless actually exercised in a separately authorized deployment.

The finished work stays in /Users/marchollins/.codex/worktrees/launch-access/cu-app-portal on codex/launch-access-policy. Include plain-language Release-note entries in implementation commits. Deployment and production activation are separate from building this change.

## Scope boundaries

No changes to generated apps or their audience policy, no external invitations or messages, no automatic tenant permission grants, no production activation, and no changes to app ownership, app collaboration or repository access semantics.

## Reference evidence

- [Graph group listing](https://learn.microsoft.com/en-us/graph/api/group-list?view=graph-rest-1.0) documents directory group name queries and supported application read permissions. Verify the existing registration supports the chosen read operations; do not grant a write permission for this feature.
- [Graph transitive user memberships](https://learn.microsoft.com/en-us/graph/api/user-list-transitivememberof?view=graph-rest-1.0) supports application User.Read.All and documents limited group identity results and hidden membership requirements. Hidden membership groups require Member.Read.Hidden if they are to qualify users.
- Local Next.js authentication guidance recommends a shared server data/session boundary for secure authorization rather than relying solely on middleware.
- Independent builder review: no important unanswered planning questions.
