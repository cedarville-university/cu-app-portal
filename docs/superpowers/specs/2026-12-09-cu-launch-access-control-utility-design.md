# CU Launch access-control utility

## Intended result

Extend the existing CU Launch Utilities skill with a standard Access Control recipe and reusable policy assets. When invoked for an identified app, Codex installs server-enforced access control and an in-app Access administration page in that app's managed repository. This request changes the reusable utility; it does not select or modify any existing hosted app.

## Approach

Use the Utilities collection's existing app-repository recipe model, with shared tested authorization logic and a persistent policy contract. This preserves each app's framework and Entra integration. A new portal endpoint that edits arbitrary application source is unnecessary. A configuration-only allowlist would not meet the requested in-app management workflow.

## Standard behavior

- Require a verified Cedarville Entra sign-in before authorization. Resolve current-user group IDs using delegated `User.Read`, including direct and nested memberships. Keep Graph tokens server-side or encrypted in HttpOnly cookies.
- Access is granted to an explicitly allowed Cedarville account OR a member of any allowed group. Multiple groups mean OR. An empty audience denies ordinary users. Check explicit users before calling Graph, so an explicitly allowed user does not depend on group lookup. A failed required lookup never grants access.
- Keep access administrators in a separate explicit account list. An access administrator can use the app and manage access; membership in an audience group does not grant administration. Bootstrap administrators must be explicitly designated during installation; never make the first visitor an administrator. A mutation cannot remove the last administrator or the acting administrator's own administration grant.
- Persist policy in the app's existing durable database, with a version for concurrent edits and an audit record written atomically with each change. Never store policy in a deployment directory, browser storage, or one worker's memory. A missing policy or storage failure denies protected operations.
- Use a shared policy shape with explicit allowed users, allowed groups, and access administrators. Individual grants compare immutable Entra tenant/object IDs (`tid` + `oid`), not mutable email, username, or display-name claims. The Access page searches email/name labels in the app's directory of users who have completed verified Entra sign-in (including users denied app access). An email for an unknown person remains an unresolved entry until an administrator selects a verified identity or an authorized one-time directory lookup supplies its ID; an email string alone never grants access. Bootstrap administrators are resolved to immutable IDs during setup. Do not expand deployed-app directory permissions to resolve arbitrary people.
- The Access page lets administrators add/remove users, select/remove groups, and manage explicit access administrators. Show each audience's meaning, explain OR matching, and confirm the resulting policy. Protect reads and mutations on the server, validate inputs, enforce CSRF protection, reject stale updates, and audit changes.
- Guard protected pages, APIs, server actions and data access, including exports/downloads. Hiding navigation or guarding a layout alone is insufficient. Keep exact `/api/health`, required sign-in/callback routes, and a minimal access-denied flow available. Preserve app-specific stronger restrictions and explicitly public behavior only where reviewed with the user.

## Built-in groups

Verified Entra security groups on December 9, 2026, tenant `81c32413-015d-4ba8-a93b-e1c28e355738`:

| Alias | Meaning supplied by the user | Object ID |
| --- | --- | --- |
| `auth_employee` | All CU employees, including student employees | `8226eecd-aa94-4b2a-ba1b-9f5dc735b230` |
| `auth_staff` | CU staff | `428f4827-0bac-492b-b44d-b31b4b41a3ce` |
| `auth_faculty` | CU faculty | `b9c12b77-70ae-48d1-b65e-5514e2b38743` |
| `auth_student` | CU students | `88b3b49d-74c8-4a9e-8aa3-c04543f085b4` |

Names are UI labels; authorization compares IDs. Do not approximate Employees as Staff OR Faculty: student employees are included. Additional groups need an authorized one-time name-to-ID resolution and duplicate-name handling, not guessed IDs or broader runtime permissions.

## Applicability and delivery

Support existing server-capable Next.js, Express and FastAPI apps without framework migration. Reuse current group helpers and add equivalent integration when absent. Static-only apps require an approved server migration. A database-free app needs the existing CU Launch add-database workflow before this recipe can be completed. Keep utility discovery in the workspace skill and provide application examples plus framework-specific enforcement instructions. Package reusable TypeScript/JavaScript and Python policy code and a storage contract with the plugin. Existing app repositories change only when the utility is deliberately invoked.

## Verification and release boundaries

Test real policy behavior, standard group mappings, anonymous/nonmember/admin access, group errors, empty/malformed policy, administrator removal, and concurrent-update behavior. Pressure-test utility retrieval and implementation decisions against the old and updated skill. Verify installed skill file links and run repository tests/build checks appropriate to changed sources. No live app installation or end-user Entra lookup is claimed without a separate target and observed test. Plugin source, a published plugin release, host refresh, and deployed app behavior are separate states. Leave commit, push and shared plugin publication for an explicit release request.
