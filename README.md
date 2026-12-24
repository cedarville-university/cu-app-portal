# CU Launch

See [lifecycle rollout and regression coverage](docs/portal/lifecycle-rollout.md) for deployment order, app and repository ownership checks, verification and recovery.

[Self-service ChatGPT connections](docs/portal/mcp-enrollment.md) let MCP server owners register a callback from their app overview or Codex after the isolated enrollment worker is enabled. The worker verifies owner access to both the private server and the shared sign-in client. Owners can repair an existing connection or grant server access to individual Cedarville users and security groups from the app overview. Share the plugin separately in ChatGPT.

Generated and imported app skills include the verified Azure WebJobs setup, UTC and user-defined scheduling patterns, scheduled-run verification, and Linux pause/resume guidance. The recipe extends an app's own deployment workflow using its existing app-scoped identity. See [WebJob skill guidance](docs/portal/template-authoring.md#webjob-guidance-in-app-skills).

With CU Launch connected, an owner can ask in any Codex chat, “What did the security review find for Campus Planner?” Codex can explain the saved findings by app name or ID and help test requested fixes in the app's local project. [Security findings in the plugin](docs/portal/codex-workspace-plugin.md#read-saved-security-findings)

`verify_app_database` checks an opted-in deployed app's PostgreSQL connection without credentials or shell access. Explicit synthetic persistence commits a diagnostic row, reads it on a separate connection, and reports cleanup separately. Application workflows remain unverified. See [runtime diagnostics integration](docs/portal/runtime-database-verification.md).

Database verification recognizes successful default-branch auto-deployments without an additional portal publish. It inspects the latest managed workflow run's exact commit; an unfinished, failed or unavailable deployment returns an inconclusive result without sending a database probe.

Owners and portal administrators can use `get_app_diagnostics` for bounded startup evidence and explicitly request `restart_app` for a managed Web App. Restart outcomes distinguish acceptance, healthy recovery and uncertainty; they never dispatch a deployment or repair application code. See [owner troubleshooting](docs/portal/codex-workspace-plugin.md#owner-diagnostics-and-restart).

Existing apps can add managed PostgreSQL through the CU Launch plugin's `add_app_database` tool. It provisions the database and secure connection settings without deploying code; the app still needs database integration and migrations. See [database addition through MCP](docs/portal/codex-workspace-plugin.md#add-a-database-to-an-existing-app).

The plugin's `get_app` summary includes the selected database provider, recorded provisioning state and check time, and whether database addition is allowed with a specific next action. Recorded setup readiness does not verify that the running application connects to PostgreSQL.

Use the plugin's `refresh_app_status` tool to inspect a finished deployment and safely reconcile a stranded publishing status without redeploying. It preserves active worker leases and returns current database eligibility after reconciliation. Database additions distinguish new setup, already-enabled no-ops, repairs, and cached replays.

The advanced MCP server starter and CU Launch–Plugin Creator handoff are approved for production rollout. The starter retains Azure hosting, requires Cedarville sign-in, and offers optional managed PostgreSQL, defaulting to no database. See [MCP servers](docs/portal/mcp-servers.md) and the [production rollout record](docs/portal/mcp-server-production-rollout-2026-11-17.md) for current deployment status and per-server Entra enrollment.

Azure deployments keep the Next.js runtime cache in writable `/home/cu-app-portal/next-cache` storage. The deployment package links `.next/cache` there, and `npm start` creates the target before starting the server. See [technical operations](docs/portal/technical-operations.md) for deployment details.

CU Launch is Cedarville's internal portal for staff to launch managed GitHub repositories from approved templates and publish them through CU Launch.

## Portal access

Administrators can manage allowed Cedarville users and Entra groups under **Admin → Access**. The website and Codex plugin share the same policy. Restrictions begin in review mode; first activation preserves every existing user exactly once. At least one admin remains explicitly allowed. See [access setup, activation and verification](docs/portal/portal-access.md).

## What It Does

The CU Launch Utilities plugin skill includes a standard in-app Access page recipe with reusable JavaScript/TypeScript and Python policy services. App administrators can allow specific verified users or the Employees, Staff, Faculty and Students groups. Optional central directory lookup resolves Cedarville emails before first sign-in and additional group names while retaining immutable IDs and the app's `User.Read` membership checks. The account-switching recipe requests Microsoft's account picker. See [the utility](plugins/cedarville-app-portal/skills/cu-launch-utilities/references/access-control.md) and [lookup setup and trust boundary](docs/portal/app-directory-lookup.md). Installation requires integration and verification in the selected app; a plugin update alone does not change deployed apps.

Published browser apps can have a stable, memorable share link. In App Details → Overview, an owner or administrator chooses a link name; owners and collaborators can then copy the link. The public `/launch/{alias}` endpoint redirects to the managed Azure app, where normal app sign-in still applies. Names remain reserved after deletion. See [share links and the Fastly handoff](docs/portal/launch-links.md) for migration and rollout instructions.

App owners and administrators can also change the **CU Launch name** from App Details → Overview. This updates the portal label while preserving the app's identity, share link, published address, collaborators, repository, settings, authentication, data, and publishing history. Branding inside the app is edited separately in its code. See [display names and stable infrastructure](docs/portal/app-display-names.md) for the coordinated portal/worker rollout.

New Next.js and FastAPI starters with Cedarville sign-in include server-side helpers to check the signed-in user's direct and nested Entra group memberships using delegated `User.Read`. See [starter group checks](docs/portal/template-authoring.md#server-side-group-membership-checks). Existing app repositories require a code update to use them.

New Web App and MCP starters use Next.js 16, and their PostgreSQL variants use Prisma 7. The FastAPI starter uses Python 3.14 with updated server, sign-in, and PostgreSQL packages. See [template dependency maintenance](docs/portal/template-authoring.md#manifest-rules).

New Next.js starters with Cedarville sign-in use a custom `/login` page and a server-side Microsoft sign-in action to reduce Chrome warnings associated with the default sign-in screen. The existing Entra callback stays unchanged. Older generated sign-in apps and imported Next.js or Express sign-in apps have a dismissible notice with a framework-specific, copyable Codex update prompt in the Deployment section, regardless of import date. Updated generated starters remain excluded. Imported sign-in apps require a review of the current managed code and relevant tests before first publish; the portal and plugin both provide the instructions and confirmation workflow. See [the login update behavior](docs/portal/template-authoring.md#cedarville-login-pages).

CU Launch signs staff in with Microsoft Entra ID and begins creation or import with a plain-language onboarding wizard. The home page offers **Launch New App** and **Add Existing App**. Existing-app users then choose **Already on GitHub** or **Only on my computer**, while new-app users choose an approved template and explicitly select either Cedarville sign-in or openly public access. The wizard guides each path through managed GitHub repository setup, optional Codex customization, safe preparation, and an explicitly requested first Azure publish.

After signing in to the UI, users without a saved GitHub username see an optional
account step. **Save and continue** remembers their username for future apps;
**Skip for now** continues without changing their profile. **Open GitHub** opens
github.com in a new tab so they can sign in or create an account, find their
username, and return. Users with a saved username continue automatically. Both
paths preserve the original destination, including app and collaboration-invite
links. Skipping applies to this sign-in; the step can appear on a later sign-in
if the username is still missing. The plugin's sign-in flow is unchanged.

Existing-app onboarding offers **Add a database** and **Require Cedarville login** for both GitHub and local apps. The portal saves those choices and supplies PostgreSQL and Microsoft Entra settings during publishing setup. A visible **Continue with Codex** card appears before preparation for GitHub imports, with GitHub access steps followed by a copyable handoff. Imported apps reuse the existing Codex project and checkout; the handoff preserves the source remote and adds a separate verified `portal` remote for CU Launch publishing. The Codex handoff connects the application code, adds tables and migrations when needed, and tests protected routes before publishing. Static sites must first move to a supported server runtime to use these services. GitHub import handoffs include the CU Launch skill content so Codex can restore a missing skill without waiting for publishing preparation. They check runtime compatibility and guide any needed migration even when no new services were selected. Importing does not copy existing data or automatically add application authentication.

Creating a template starter stops before publishing. **Publish the starter now** starts Azure publishing immediately and is the only publish confirmation for an unchanged starter. **Customize it with Codex first** is optional and leads through customization and setup before a later **Publish to Azure** action. For imported and local apps, successful repository preparation (or verification of a merged publishing review) completes publishing setup automatically and proceeds to **Publish to Azure**. Long-running repository, preparation, setup, and publishing states update automatically. Before first-publish success, My Apps resumes the focused wizard with **Continue Setup**. After success, it opens the full management page with **Manage App** so initial setup is not mixed with advanced controls. If a build or deployment fails, onboarding offers **Open app details** so users can manage environment variables under **Advanced options** or delete the app before publishing succeeds.

Push-to-deploy is enabled by default for new managed apps. After the explicitly requested first publish, pushes to the managed repository's default branch publish automatically. On the app details page, **Disable Auto-Deploy** switches to manual **Publish to Azure**; **Enable Auto-Deploy** restores automatic publishing. Existing apps keep their saved deployment mode.

Each generated request receives a request-unique managed repository name and ownership marker. A failed repository bootstrap can reuse only the exact repository created for that request, preserves its existing Git tree, and refuses to advance a branch that changed during recovery. A saved GitHub username does not make customization mandatory: every generated app still presents the starter-or-customize choice first, and GitHub access is requested only after the user chooses customization.

Users can also add an existing compatible GitHub app repository. If the source repository is outside the configured Cedarville GitHub org, the portal imports it into the shared org while preserving history, scans and prepares it for supported Azure App Service runtimes, and lets the user choose either direct publishing additions or a review PR. Current import support covers root Next.js apps, Express apps, Python FastAPI apps, and plain static Python `http.server` apps with a root `index.html`.

Production imports are durable background work. The portal persists an attempt and sends only its ID to Service Bus; a non-root, digest-pinned Container Apps Job image with Git explicitly installed claims the attempt and performs the mirror. Local development uses `REPOSITORY_IMPORT_TRANSPORT=inline` to exercise the same durable runner without Azure. See the technical operations guide for deployment, dead-letter recovery, and rollback.

For apps developed locally with Codex that are not on GitHub yet, the portal creates a managed repository whose first commit contains the app-local Cedarville portal skill. The onboarding wizard then provides a Codex-ready prompt to preserve existing history, connect the managed remote, pull that skill before changing the app, protect secrets, evaluate whether the app already uses a supported runtime, and safely migrate it when needed before testing and pushing. The user confirms **My code has been uploaded** only after Codex reports success; the portal then inspects and prepares that uploaded code.

Every Codex handoff is local-project-first. The wizard first asks whether the user has a GitHub account; account creation guidance explains how to choose and find the username before the portal asks for it. The wizard tells Windows users to install Git from **Company Portal**. On macOS, Git should be installed automatically by Cedarville login scripts; users who cannot access Git should contact Cedarville IT. After Git is installed, users completely reopen Codex. A generated app uses a new empty folder; a local app uses its existing folder. The user creates a **local Codex project**, makes that app folder primary, and starts the task inside the project instead of using Quick chat or a standalone task. Handoff prompts include the signed-in user's GitHub username and portal email for repository-local Git commit author settings (`user.name` and `user.email`) before committing; secure GitHub sign-in still authorizes pushes. The generated prompts verify both the project folder and `git --version` and preserve the managed Git installation requirement. Once Git is available, Codex owns HTTPS connection recovery: try existing Git authentication, diagnose and repair credential helpers, try available GitHub plugin tools, then reuse or install the official GitHub CLI without administrator access. Prefer command-scoped and repository-local, GitHub-specific credential settings over global changes. Plugin access does not authenticate local Git. Users complete only required secure sign-in, MFA, consent, invitations, or SSO; Codex retries and verifies local Git access, escalating to IT only after applicable recovery methods are exhausted or an administrative restriction is confirmed. Passwords, tokens, and SSH keys must never be requested or exposed.

The portal offers App Service starter templates as user-facing choices. Recommended Templates describe common non-technical starting points such as Department Form + Approval, Simple Data Tracker, and Public Information Page. Developer Starters keep lower-level Custom Web App and API / Automation Service options available for more technical work. Each template explains when to use it and declares whether PostgreSQL is available. The user-facing create form uses one consistent audience choice rather than displaying technical runtime labels.

The current generated templates reuse shared Next.js and Python FastAPI engines. Non-technical presets can point at the shared Next.js source while keeping their own names, descriptions, and feature defaults. FastAPI starts compact by default and can opt into PostgreSQL and Microsoft Entra login when an API needs data or Cedarville sign-in. Python `http.server` is supported only for imported plain static apps, not as a generated template. The generated templates include Azure-first publishing bundles:

- a minimal Next.js starter repo skeleton
- a compact Python FastAPI API starter
- Azure App Service publishing docs
- a generated deployment manifest
- a GitHub Actions deployment workflow
- a generated-app Codex publishing skill

Portal-managed Azure publishing for generated apps uses one shared resource group, one shared App Service Plan, and one shared PostgreSQL flexible server. Each published app gets its own Azure Web App. New PostgreSQL databases get [one login per app](docs/portal/technical-operations.md#managed-postgresql-logins) for both migrations and application traffic. Existing databases keep their current credentials until migrated individually. Node and static apps deploy ready-to-run packages, while FastAPI apps use Azure App Service Oryx build automation to install their declared Python dependencies during deployment.

For generated and imported apps, the portal tracks whether publishing setup is ready. If Azure, Entra, or GitHub credentials drift or rotate, the app offers Repair Publishing Setup to refresh portal-managed setup. Failed deployments present both Retry Publish and Repair Publishing Setup so the user can choose whether to rerun deployment or repair prerequisites first.

The `My Apps` page also supports scoped deletion. A user can delete the portal record, the managed GitHub repository, and the app-specific Azure deployment independently. Azure deletion removes the app Web App and, when PostgreSQL was selected for that app, that app's PostgreSQL database only; it does not delete the shared PostgreSQL flexible server.

The portal supports an admin and collaboration model for managing shared app work. Admins can manage portal users, grant portal admin access, see all apps, reassign app owners, add collaborators, and delete scoped app resources. Each app keeps one primary owner, while collaborators can access app details, request GitHub access, and publish app changes. GitHub access requests must match the signed-in actor's saved GitHub username. Repository-access results are tracked per signed-in actor, and provider grants are tracked per app and actor, so one collaborator's invite, grant, or failure is never presented as another collaborator's result and every recorded identity can be revoked later.

The portal sends immediate SMTP email notifications for app lifecycle, collaboration, and publishing events. Users can manage notification preferences from Settings, while collaboration invite emails always send because they grant access. Owners and admins can invite Cedarville coworkers by email; invitees must accept through Entra before they become collaborators. Owners and admins can also remove accepted collaborators from the app details screen (portal access is removed immediately; every recorded GitHub repository identity for that app and actor is revoked best-effort when the managed repository exists).

The CU Launch Codex plugin also supports **“add this to CU Launch”** from an existing project: it checks GitHub remotes, creates a managed repository directly for local apps when needed, assesses compatibility, and offers architecture migration with explicit approval. It preserves source remotes and history, prepares imports through plugin tools, and keeps first publish separate. Portal deployment and plugin refresh are required to enable the updated tools and skill; see [workspace plugin operations](docs/portal/codex-workspace-plugin.md#adopt-an-existing-codex-project).

## Local Setup

The admin Users page shows each user's last recorded portal sign-in in Eastern time. `User.lastLoginAt` is refreshed during Entra sign-in; existing users show **Never recorded** until they next sign in. Apply the database migrations before running code that uses this field.

1. Copy `.env.example` to `.env`.
2. Configure PostgreSQL and Microsoft Entra ID values.
3. If you want managed repo creation to run during app generation, also configure the GitHub App values in `.env`.
4. Run `npm install`.
5. Run `npm run db:up`.
6. Run `npm run prisma:migrate:deploy`.
7. Run `npm run prisma:seed`.
8. Run `npm run dev`.

The optional Codex workspace-plugin MCP API is **disabled by default**. Leave
`PORTAL_MCP_ENABLED=false` for ordinary local portal development. Enabling it
requires a separately administered delegated Entra resource; the browser
credentials used by Auth.js do not automatically configure the delegated MCP
resource or authorize bearer-token calls to `/api/mcp`. See [Codex workspace
plugin operations](docs/portal/codex-workspace-plugin.md) before changing that
setting.

## Key Scripts

- `npm run dev` starts the Next.js development server.
- `npm run build` generates release notes in the ignored `.generated/` directory, then creates a production build. Portal development also generates release notes automatically. Tests use fixed fixtures; worker builds and tests do not generate portal release notes.
- `npm test` runs the Vitest suite.
- `npm run preflight:workers` rebuilds and scans the repository import and publishing worker images locally before a push. Use `npm run preflight:workers -- --all` to include the enrollment worker. See [worker preflight](docs/portal/setup.md#worker-preflight-before-pushing).
- `npm run prisma:seed` syncs the in-code template catalog into the database.
- `npm run docs:pdf` regenerates the downloadable CU Launch user documentation from `docs/user/` after the Python requirements in `scripts/docs/requirements.txt` are installed.

## Docs

- Owners can open **Security review** from app details to read scan results and copy instructions for Codex. The pilot saves results automatically after a complete evidence run. Overview links to the review once results are available.
- [Hosted app scanning pilot and testing-slot results](docs/portal/hosted-app-scanning-pilot.md)
- [Home page release notes](docs/portal/release-notes.md)
- [Portal setup](docs/portal/setup.md)
- [Technical operations and support](docs/portal/technical-operations.md)
- [Codex workspace plugin operations](docs/portal/codex-workspace-plugin.md)
- [Template authoring](docs/portal/template-authoring.md)
- [User documentation maintenance](docs/user/README.md)
- [Quick Start PDF](/docs/cu-launch-quick-start.pdf)
- [Complete User Guide PDF](/docs/cu-launch-user-guide.pdf)
- [Azure publishing](docs/publishing/azure-app-service.md)
- [Portal-managed publishing design](docs/superpowers/specs/2026-04-28-portal-managed-publishing-design.md)
- [Portal Azure publish runtime design](docs/superpowers/specs/2026-04-29-portal-azure-publish-runtime-design.md)

### Publishing worker and recovery

App management and failed-publishing onboarding offer **Check Health** to inspect a running app without retrying publishing. Automatic checks run every five minutes until healthy, then every two hours. A healthy app plus a successful rerun of its recorded GitHub deployment can correct a stale failed publishing status. Apply migration `20261119180000_app_health_checks` before deploying the portal and publishing worker.

Health-only observations preserve the app timestamp used by setup repair and stale-repair recovery, using their own health timestamp and version instead. Active setup keeps recording availability while deployment reconciliation waits. See [publishing recovery](docs/portal/publishing-worker.md) for rollout and regression-test details.

Publishing saves the exact GitHub run returned by workflow dispatch immediately, so delayed run-list updates do not leave a successful deployment stuck at **Deploying**.

Worker deployment workflows preserve Key Vault references and verify the applied image and environment through a versioned Azure API before reporting success.

Azure publishing runs in a separate durable worker. For local development, run `npm run publish:worker` in a second terminal alongside `npm run dev`. Production requires the Service Bus transport and the event-triggered publishing and scheduled recovery Container Apps Jobs. Admin app details include publishing reconciliation, interrupted-attempt closure, setup repair-state correction, and error-note controls. See [the publishing worker runbook](docs/portal/publishing-worker.md) for migration and rollout instructions.

## Editing app environment variables

Managed Azure publishing stores `DATABASE_URL`, `AUTH_SECRET`, and `AUTH_MICROSOFT_ENTRA_ID_SECRET` in the app's Key Vault and uses references in App Service settings. Entra client/tenant IDs, issuer URLs, and app URLs remain ordinary configuration. After deploying this update and the worker permissions, run **Repair Publishing Setup** for existing apps to replace raw credentials; see [the migration steps](docs/portal/technical-operations.md#migrating-managed-credentials-to-key-vault).

Managed Azure apps receive `SCM_MAX_ZIP_PACKAGE_COUNT=2` during provisioning and publishing repair. Azure trims older deployment ZIPs during deployments, limiting retained packages to two per app; this is not an immediate cleanup job. App Service storage is shared across all apps in the same plan.

On an app's management page, edit existing values directly, add variables with **Add Variable**, and mark deletions with **Delete**. Nothing is submitted until you select **Save Changes**. **Undo** cancels a staged deletion; **Discard Changes** restores the last saved values and removes draft additions.

Saved secret values remain hidden. Leave a replacement field blank to keep the saved secret, or enter a new value to replace it. Existing variable names and secret storage choices are fixed; delete and save a variable before adding it again with a different name or storage choice. Re-adding a deleted secret automatically recovers its reserved Key Vault name and writes the new value, including when only the capitalization changes.

For published apps, each submission applies the edited settings together and briefly restarts the app. Failed submissions keep your draft. Azure, Key Vault, and the portal database do not share a transaction, so a service failure can leave some changes applied; retry the retained draft to finish.


### MCP ownership, admin reads, and logs

The MCP `list_my_apps` action returns owned apps only, including for admins. Separate portal ADMIN actions list all apps, inspect recorded diagnostics, find CU Launch users, and retrieve GitHub/Azure logs. These reads do not repair, retry, or deploy. Provider log access and logging availability require live verification; see [workspace plugin operations](docs/portal/codex-workspace-plugin.md) for schemas, limits, permission prerequisites, and rollout steps.

The workspace plugin can read the signed-in user's saved GitHub username and
portal email with `get_my_profile`. It reuses an existing username without
asking again; when missing, it asks once and saves the supplied answer with
`set_my_github_username`. Approved app creation includes requesting repository
access automatically. The user accepts any required GitHub invitation, then
Codex checks access again. Local Git setup follows the UI handoffs, including
repository-local commit author settings and secure authentication recovery.
These source changes require portal deployment and plugin metadata/skill refresh;
see [GitHub onboarding operations](docs/portal/codex-workspace-plugin.md#github-identity-and-automatic-invitations).


### MSAL security dependency override

The portal and both worker runtime manifests scope `@azure/msal-node` to version `7.1.0` under `@azure/identity` to address CVE-2026-109461. Keep all three lockfiles aligned; each Docker image installs its own worker runtime lockfile. This override crosses Azure Identity's declared MSAL range, so retain the offline credential compatibility tests and rebuild, smoke-test, and scan both Linux amd64 worker images before changing or removing it. Do not suppress the existing HIGH/CRITICAL image-scan gate.


### Ordinary environment settings through MCP

`get_app_environment` reads saved ordinary environment values and secret names/status
for an accessible app; secret values are never returned. `set_app_environment`
accepts 1–100 ordinary `{ key, value }` entries with one stable idempotency UUID.
The complete batch is validated before changes, and a published app receives one
Azure settings update that may briefly restart it. Unrelated settings and secret
references are preserved. Responses and audit records do not echo submitted values.
Keep all secret entry and replacement in the CU Launch UI; sensitive settings cannot
be written through MCP. Detection cannot recognize every credential incorrectly
saved as ordinary configuration, so store credentials as secrets. Provider failures
may leave partial changes because Azure and the database do not share a transaction.

Codex handoffs and managed app skills require asking the user for permission and waiting for approval before calling any CU Launch plugin or connector tools. Browser or computer use is allowed when the user requests that method. Portal actions stay within the user’s authorized scope; repository setup or code changes alone do not authorize publishing, repair, upload confirmation, settings changes, or deletion.

Audit event names, GitHub request/result correlation, and username/app-name
context are documented in [Audit event context](docs/portal/audit-log.md).

The publishing recovery worker runs [nightly source scans](docs/portal/hosted-app-scanning-pilot.md#nightly-repository-source-scans) for managed repositories whose main branch has changed.
