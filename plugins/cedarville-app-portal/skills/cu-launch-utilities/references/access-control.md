# Standard Access Control and the in-app Access page

Use this utility for CU Launch user/group restrictions, allowlists, employee/staff/faculty/student audiences, or in-app access administration. Implement in the identified app's managed repository using its existing supported framework. This installs an app feature; it is not a new CU Launch MCP endpoint and does not modify every deployed app.

## Known CU audiences

Tenant: `81c32413-015d-4ba8-a93b-e1c28e355738`. Security group IDs verified December 9, 2026; meanings are the requested CU audience definitions.

| Name/alias | UI label | Meaning | Object ID |
| --- | --- | --- | --- |
| `auth_employee` | Employees | All CU employees, including student employees | `8226eecd-aa94-4b2a-ba1b-9f5dc735b230` |
| `auth_staff` | Staff | CU staff | `428f4827-0bac-492b-b44d-b31b4b41a3ce` |
| `auth_faculty` | Faculty | CU faculty | `b9c12b77-70ae-48d1-b65e-5514e2b38743` |
| `auth_student` | Students | CU students | `88b3b49d-74c8-4a9e-8aa3-c04543f085b4` |

Use names in requests/UI and IDs in authorization. Match aliases case-insensitively. Employees includes student employees: never substitute Staff OR Faculty. People may belong to several groups. Extra groups can be found through [CU Launch directory lookup](directory-lookup.md), with explicit duplicate-name selection. Authorized setup lookup remains available when runtime lookup is unconfigured. Never guess IDs or give each app directory-wide permissions. If the tenant differs or a group was replaced, resolve the mapping before use.

## Install

1. Follow parent skill app discovery, repository and authorization rules. Inspect auth, every page/API/action/data path, existing stronger restrictions and durable storage. Support Next.js, Express and FastAPI without migrating frameworks. Static-only apps need an approved server migration. This browser-session recipe does not replace MCP tool authorization.
2. Confirm requested initial audience and explicitly designated initial access administrators; reuse supplied choices. An allowed person OR any selected group grants baseline access. Empty audience denies ordinary users. Admins can use the app/manage access; ordinary users/group members cannot administer. CU Launch ownership is not an implicit runtime-admin bypass. Resolve bootstrap admins to immutable Entra tenant/object IDs via authorized lookup or verified identity record. Never bootstrap the first visitor.
3. Copy the appropriate [implementation assets](../assets/access-control/README.md) into the app and read that complete contract first. It supplies equivalent JS/TypeScript and Python policy services, browser Access UI, group catalog and storage schema. Preserve semantics and adapt framework/auth/storage boundaries. Review/merge existing files; never overwrite custom code.
4. Require verified Cedarville Entra sign-in. Individual grants compare `(tid, oid)`, never mutable email/name/username. Retain these after library validation in the session adapter. Encrypt/protect Graph credentials. Reuse/add delegated `User.Read` current-user group lookup with nested memberships and full pagination. Group claims and broader runtime directory permissions are unnecessary for this lookup.
5. Add persistent versioned policy, observed-user directory and atomic audit through existing database/migrations. Database-free apps need the existing CU Launch add-database flow under its authorization rules, then actual integration. Follow the transaction/row-lock contract, recheck actor authority under lock, reject stale revisions and protect last-admin/self-removal. Never keep policy in sessions, deployment files, browser storage or process memory.
6. Install `/access` in the existing layout/style system with **Allowed people**, **Allowed groups** and **Access administrators**. Use supplied UI/API contract. Support observed sign-in records (including denied accounts) and, when configured, [exact-email and group-name directory lookup](directory-lookup.md). An unknown person may be resolved before first sign-in; typed email never activates a grant. Lookup verifies a candidate; the administrator explicitly selects it, reviews and saves the policy. Explain OR matching, provide explicit conflict reload, and retain selected IDs and pending edits across lookups.
7. Enforce before protected data on every page, API, server action, export and download; retain stronger/row-specific restrictions. Separately admin-guard the page and management APIs, validate CSRF/inputs and use no-store responses. Required group/DB/invalid-policy failures deny; independent individual/admin grants skip Graph. Keep exact public `/api/health`, required auth routes and minimal access-denied flow independent of audience/Graph/database.
8. Provide **Use another account** in the minimal access-denied flow: clear the app session, then start its existing server-side Entra sign-in with `prompt=select_account` so cached SSO does not silently reuse the denied account. Apply the parameter to the switch-account authorization request, or retain an existing provider-wide account picker. Preserve `openid profile email User.Read`, callback, safe return destinations and library-managed state/PKCE; leave other Microsoft applications signed in. Add an actual authorization-redirect regression test and verify switching between two remembered accounts. See [Microsoft prompt behavior](https://learn.microsoft.com/en-us/entra/identity-platform/msal-js-prompt-behavior).
9. Test actual entry points with the assets' matrix/recovery instructions: real transaction rollback, concurrent admin removal, fresh revocation, wrong tenant, outages, direct API bypass, CSRF and restart persistence. For lookup, test pre-sign-in users, ambiguous addresses, duplicate group names, malformed/foreign results, throttling and unavailable configuration. Run framework checks/build and record app-specific evidence in publishing lessons. Unit tests do not prove a deployed Entra sign-in, directory lookup or restriction.

## Example request

“Add the Access utility. Initially allow `auth_employee` and these named users. Make these named people access administrators.” Resolve people to verified immutable IDs, retain Employees' own group ID, bootstrap deliberately, and install/test the page and guards. Ask for missing initial audience/admin choices rather than inferring broad access.

Code, DB setup, authorized push, deployment and live allowed/denied checks are separate outcomes. Reuse prior approval, explain auto-deployment before an authorized default-branch push, and retain the owner's release/audience scope.

References: [User.Read and memberships](https://learn.microsoft.com/en-us/graph/api/user-list-transitivememberof?view=graph-rest-1.0), [immutable identity and mutable email claims](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference).
