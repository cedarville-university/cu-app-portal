# CU Launch Template Authoring

PostgreSQL starters include a versioned runtime diagnostics adapter from `templates/shared/diagnostics`. Shared generation adds the route, framework adapter, optional table migration and `diagnostics.database` capability. Preserve one-use capability authorization before SQL and the exact machine route exception; neighbouring routes retain normal auth. Next.js/MCP use their existing Prisma startup migrations. FastAPI connectivity starts enabled, while synthetic persistence requires deliberately applying its supplied SQL migration and enabling the manifest flag. See [runtime verification](runtime-database-verification.md).

The separate `templates/mcp-server/` engine is an advanced, Cedarville-only delegated-bearer starter, catalog ACTIVE after the approved live pilot. Explicit catalog `audience`, `applicationKind`, and `authenticationMode` metadata supersede legacy audience defaults for this engine; do not apply ordinary browser Auth.js overrides to it. See [MCP authoring](mcp-servers.md). Legacy templates retain both audience choices.

Templates are metadata-driven starter packages used by the portal to generate managed GitHub repository contents from a rendered source snapshot.

## Template Structure

Each template lives under `templates/<slug>/` and currently includes:

- `template.json` for manifest metadata
- `files/` for renderable starter files
- `.template` file extensions for source files that receive token replacement

Templates may also split output between:

- `entryFiles` in `template.json` for real on-disk template assets under `files/`
- `generatedFiles` in `template.json` for archive entries produced by code during generation
- `conditionalEntryFiles` in `template.json` for real on-disk assets included only when selected template features require them
- `generatedOverrides` in `template.json` for archive paths intentionally produced by generation code instead of same-path template assets

## Supported Tokens

Template files currently support these tokens:

- `{{APP_NAME}}`
- `{{APP_NAME_SLUG}}`
- `{{APP_DESCRIPTION}}`
- `{{HOSTING_TARGET}}`
- `{{APP_NAME_JS}}`
- `{{APP_DESCRIPTION_JS}}`
- `{{DATABASE_PROVIDER}}`, the selected database provider such as `postgresql` or `none`
- `{{ENTRA_LOGIN_ENABLED}}`, `true` when generated Microsoft Entra login is enabled
- `{{AZURE_RUNTIME_STACK}}`, the Azure App Service runtime stack such as `NODE|24-lts` or `PYTHON|3.14`
- `{{APP_SERVICE_RUNTIME}}`, the display runtime label such as `Node.js 24 / Next.js` or `Python 3.14 / FastAPI`

Use the `*_JS` tokens when rendering into JavaScript or JSX string-expression contexts so user input is escaped safely.

## Catalog Metadata

The in-code template catalog lives in `src/features/templates/catalog.ts`.

Each template entry defines:

- slug and display metadata
- `category`, either `recommended` for non-technical choices or `developer` for lower-level starters
- optional `sourceTemplateSlug` when a user-facing preset reuses another template's source files
- `decisionSummary`, a short chooser explanation for when to pick the template
- `bestFor`, a concise list of use cases shown with the template
- status (`ACTIVE` or `DISABLED`)
- the fields rendered in the create form
- `appServiceRuntime`, including the App Service runtime family, framework, Azure runtime stack, startup command, and workflow filename
- `features`, including database support and Microsoft Entra login support

Current active starter templates are grouped into Recommended Templates and Developer Starters. Recommended Templates are non-technical presets such as Department Form + Approval, Simple Data Tracker, and Public Information Page. They can reuse the shared Next.js source through `sourceTemplateSlug: "web-app"` while keeping their own names, descriptions, and database defaults.

Developer Starters expose the lower-level Custom Web App and API / Automation Service choices. Both target Azure App Service, but each carries its own runtime stack and feature support in catalog metadata. API / Automation Service defaults to no database, while the create flow still requires the user to explicitly choose Cedarville sign-in or openly public access.

Python `http.server` support is import-only for plain static repositories. Do not add it to the generated template catalog unless the product scope changes; imported static apps get runtime metadata during repository compatibility scanning and keep PostgreSQL and Microsoft Entra disabled.

`features.database` declares whether PostgreSQL is unsupported, optional, or required, plus the default provider. `features.entraLogin` is retained as legacy compatibility metadata for older saved requests and publishing paths that do not contain an explicit audience choice. For existing browser templates without an explicit audience policy, the create form ignores the legacy mode and default, requires either Cedarville sign-in or openly public access, and stores that choice. An explicit catalog audience policy constrains both the form and shared server-side validation. The advanced MCP engine supports Cedarville delegated authentication only and must never be activated with public access.

The seed script stores the user-facing decision metadata, runtime metadata, and feature metadata in `inputSchema` alongside the form fields so database rows stay aligned with the catalog.

## Manifest Rules

The template manifest at `templates/<slug>/template.json` defines which files are read from `files/` and which files are generated by portal code.

Use `conditionalEntryFiles` when a template file should only appear for a selected feature:

```json
"conditionalEntryFiles": {
  "databasePostgresql": ["prisma/schema.prisma.template"],
  "entraLogin": ["src/auth.ts.template"]
}
```

Use `generatedOverrides` when generation code intentionally owns a path that could also be represented by an entry file:

```json
"generatedOverrides": [
  "README.md",
  ".codex/skills/cu-app-portal/SKILL.md"
]
```

Generated overrides are intentional. When an entry file and generated override resolve to the same output path, the entry file is skipped and the generated content wins. This lets shared generation logic produce runtime-aware docs, deployment manifests, package files, and publishing skills while keeping static template assets for the parts that do not vary.

Update the Web App package template and the FastAPI requirements template to refresh their base dependency pins. The generators select the dependencies needed for the requested database and sign-in options. The optional pins for FastAPI and Prisma are in `src/features/generation/python-fastapi-source.ts` and `src/features/generation/database-files.ts`, respectively. For MCP updates, regenerate the lockfile for each database variant from its rendered package manifest and verify both with `npm ci`.

## Publishing Bundle

Push-to-deploy is the default for new managed app requests. Keep generated workflow assets manual-only at creation: the Azure publishing runtime adds the default-branch push trigger after resources and secrets are ready during the first explicitly requested publish. Its workflow commit uses `[skip ci]` to avoid a duplicate push deployment alongside manual dispatch. Generated documentation and app-local Codex guidance must describe automatic deployment as the default after first publish, with **Disable Auto-Deploy** for manual publishing and **Enable Auto-Deploy** to restore it.

Publishing-capable templates can include assets such as:

- `.github/workflows/`
- `.codex/skills/`
- `.codex/skills/cu-app-portal/`
- `.codex/skills/publish-to-azure/` as a compatibility redirect
- `docs/publishing/`

Current publishing-capable templates emit a generated deployment manifest at `app-portal/deployment-manifest.json` so generated-app fallback skills and portal-managed publishing flows can share the same deployment contract.

Every publishing-capable generated app must retain an exact public `GET /api/health` endpoint. It must return HTTP 200 when the app process is healthy and must not require an allow-list match, session, database, or external service. The portal uses this narrowly scoped endpoint to verify deployments when the app's normal route requires authentication.

When a later Codex change restricts an app's audience, it must use the portal-managed Cedarville Microsoft Entra sign-in flow, verify the user session, and enforce the requested restriction server-side. A client-only or standalone allow-list check is not sufficient.

Custom sign-in routes are allowed, but their exact route and required Entra callback route must remain anonymous. Portal deployment verification uses only the fixed `/api/health` endpoint and does not infer deployment success from an app's sign-in redirect.

Next.js publishing workflows provide a syntactically valid, non-production `DATABASE_URL` only to the GitHub Actions build step so Prisma can validate and generate the application without a live database. The portal-managed Azure App Service configuration remains the source of the real runtime connection string.

Publishing-capable templates should assume this direction:

- the portal renders the canonical source snapshot
- the portal-created GitHub repo is the supported publish source of truth

## Cedarville Login Pages

The custom login was introduced in version 1.1.0 of the Next.js starters and presets. When Cedarville sign-in is selected, include `src/app/login/page.tsx` and `src/lib/login-redirect.ts` through the template's `entraLogin` conditional entries. Public apps do not receive these files. FastAPI keeps its existing login flow.

Auth.js must set `pages.signIn` to `/login`. Exclude the exact `/login` page from the authentication proxy in `src/proxy.ts`, alongside the required auth routes, public health check, and framework assets. Keep `/login/private` and similarly named paths protected. The login button calls the server-side `signIn("microsoft-entra-id", { redirectTo })` in a Next.js server action. Keep the existing `/api/auth/callback/microsoft-entra-id` callback, secure sessions, and audience checks. Validate return destinations against `AUTH_URL`/`NEXTAUTH_URL`, fall back to `/`, and exclude login/auth destinations. Catch `AuthError` for a friendly retry message and rethrow other errors so framework redirects work.

Keep this pattern in the generated app skill and both generated/imported Codex handoffs. A browser link or form submission to `/api/auth/signin/microsoft-entra-id` reintroduces the warning-prone flow. A custom login page is a mitigation; production Chrome verification is still required before claiming a warning is resolved.

Generated Next.js sign-in apps with `templateVersion` older than 1.1.0 (or unknown) receive a notice on owner and admin details pages. Updated generated starter versions are excluded. Imported Next.js and Express sign-in apps receive it regardless of creation/import date because preparation preserves their existing authentication code. The prompt uses the saved framework and asks Codex to verify the actual app. Next.js instructions use Auth.js and a server action; Express instructions retain its OIDC library, sessions, CSRF-protected login start, state, nonce, PKCE and callback validation. Do not migrate frameworks solely for this update.

Public apps, FastAPI apps and static apps do not receive the old-login notice. Its dismissal remains per user/app/browser and does not record a code review. Clipboard failures reveal the prompt for manual copying. An existing equivalent custom flow should be inspected and tested rather than renamed, and the History4U result does not guarantee Google's classification for another app.

Before first successful publish, imported apps selecting Cedarville sign-in (including FastAPI) require review of the actual code and relevant tests at the current managed commit. The portal shows a copyable review prompt and explicit confirmation; plugin adoption/status responses supply the same requirements even without an app-local skill. The server inspects bounded source files and records an actor-confirmed review with repository identity, commit, source paths and method in `IMPORTED_LOGIN_REVIEWED` audit records. A `/login` filename, source pattern, passing build or dismissed notice alone never approves an app. Unknown or unavailable inspection remains actionable. A new commit requires another review before first publish. Already published apps keep their existing publishing behavior.

Both web and MCP first-publish requests enforce the review, and the worker rechecks before dispatch. New imported workflows use the `cu_launch_commit_sha` input to check out the reviewed application commit for that first publish. Later push builds retain `github.sha`. Older never-published imports with earlier workflows need reviewed publishing-preparation changes before first publish. See [plugin sign-in review](codex-workspace-plugin.md#imported-app-sign-in-review) for the tool contract and release requirements.

No database migration, Azure setting change, or callback migration is needed for this update. New-app creation upserts the current catalog version; seeding also refreshes stored template metadata. Existing repositories are updated only when their owners use the prompt.

## Server-side Group Membership Checks

When `entraLogin` is enabled, both source engines request delegated Microsoft Graph `User.Read` and include `docs/group-memberships.md` with usage examples. Next.js includes server-only `src/lib/user-groups.ts` exporting `getUserGroupIds()` and `isUserInGroup(groupId)`. FastAPI includes `graph_groups.py` exporting async `get_user_group_ids(request)` and `is_user_in_group(request, group_id)`.

Both use `/me/transitiveMemberOf` for direct and nested memberships, follow pagination, filter directory roles out, and return group object IDs. Names may be unavailable with `User.Read`. No group claims or directory-wide permissions are requested. Apps must apply checks before reading protected data in each relevant server entry point; generating a helper does not restrict any audience automatically. Membership errors must deny access. Keep `/api/health` independent of Graph.

Next.js retains the access token and expiry inside Auth.js's encrypted HttpOnly JWT cookie, never the public session JSON. FastAPI encrypts credentials in separate chunked HttpOnly cookies bound to the profile session; signed Starlette sessions alone cannot protect token confidentiality. Production `AUTH_URL` must be HTTPS and FastAPI requires a strong random `AUTH_SECRET` of at least 32 characters. Missing or expired credentials require sign-in again; no refresh token is requested. Graph errors propagate without granting access. These files are omitted when login is disabled. Existing repositories and sessions need a code update and fresh sign-in respectively; publishing repair does not rewrite app code.

`starter-groups.test.ts` exercises generated Next.js code. To run its generated FastAPI integration checks too, create a temporary Python virtual environment, install the requirements from a FastAPI starter generated with Cedarville sign-in, then run `STARTER_PYTHON=/absolute/path/to/venv/bin/python npm test -- src/features/generation/starter-groups.test.ts`. The Python fixture uses the real ASGI app and a controlled Graph transport without signing in to Entra or accessing live user memberships.

## Database Sync

Run `npm run prisma:seed` after catalog changes so the database template rows stay aligned with the in-code catalog used by the portal.

### MCP database variants

The MCP template declares PostgreSQL optional with `defaultProvider: "none"`. Web App and MCP starters with PostgreSQL use the shared Prisma 7 schema, CLI configuration, and server-only PostgreSQL client in `templates/shared/prisma`. Both run `prisma migrate deploy` at startup. `mcp-server-source.ts` supplies the database-aware package files, matching pinned lockfile, and local environment examples. Starters without a database omit the Prisma files and dependencies. MCP bearer authentication stays separate from browser login.


## WebJob guidance in app skills

`src/features/generation/portal-skill.ts` supplies the same WebJob recipe to regular app and MCP server skills. Source snapshot generation, FastAPI generation, imported publishing bundles, local adoption bootstrap guidance and Codex handoffs consume these builders. Keep the recipe shared when changing either skill variant.

The instructions cover app-scoped GitHub OIDC setup, Always On, the Linux WebJobs agent, separate SCM installation under `/home/site/jobs/triggered/<job-name>/`, six-field UTC schedules, database-backed user recurrence, execution history and output verification, and pause/resume. Existing app workflows are extended when a user requests a job. Generated starters acquire guidance only.

The December 3, 2026 disposable Next.js/Linux/Node.js 24 pilot verified five scheduled executions at 18:37 through 18:41 UTC. Bundling the job only inside the app ZIP failed discovery. Separate SCM VFS/ZIP installation worked using the existing Website Contributor identity. Saving `WEBJOBS_DISABLE_SCHEDULE=1` left the Linux agent scheduling runs. Replacing the installed settings.job with `{}` removed recurrence, and history remained unchanged across later due boundaries. Runtime-specific and per-user scheduling logic still needs application testing. [Pilot evidence](https://github.com/cu-app-portal-repos/webjob-schedule-pilot-261203-cmx7w0dem0060pjj66z9aqwrs/blob/main/docs/publishing/webjob-pilot-evidence.json)

Source changes take effect for newly generated guidance after deploying the relevant portal and import-worker builds. Existing repositories receive guidance through their existing preparation/update paths. Previous canonical skill hashes are retained so preparation recognizes managed content and preserves conflict handling for customized skills. There is no automatic bulk rewrite of existing repositories. Keep fixtures and recognition tests when adding another canonical skill version.
