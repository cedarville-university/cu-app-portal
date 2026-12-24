# CU Launch Technical Operations and Support Guide

Advanced MCP server resources use a separate owned Entra registration per app. Migration `20261116160000_add_app_mcp_configuration` and the [MCP operator/pilot runbooks](mcp-servers.md) cover guarded setup, lease recovery, client enrollment, deletion, and rollback. The template remains disabled; no live rollout is implied by the source change.

This is the administrative and support runbook for CU Launch. It is for Tier 1 service desk staff, Tier 2 application administrators, and engineers maintaining CU Launch. It is not end-user documentation.

## Service Overview

The portal is a Next.js 15 application running on Node.js 24. It uses PostgreSQL through Prisma, authenticates Cedarville users through Microsoft Entra ID, and uses a GitHub App to create and manage repositories. It can also prepare and publish supported generated or imported apps to Azure App Service.

The portal has two separate Azure concerns. Keep them separate when troubleshooting:

| Concern | What it hosts | Primary owner | Key configuration |
| --- | --- | --- | --- |
| Portal self-hosting | This portal, its database, and sign-in flow | Portal operations | `app-portal/deployment-manifest.json`, Azure App Service settings, `.github/workflows/deploy-azure-app-service.yml` |
| Portal-managed publishing | Web Apps, PostgreSQL databases, Key Vaults, GitHub Actions setup for apps created or imported through the portal | Portal publishing administrators | `AZURE_PUBLISH_*`, GitHub App configuration, per-app publishing setup checks |

The portal is the supported control plane. A managed GitHub repository is the canonical source of application code. The portal does not retain generated source archives.

## Roles and Support Boundaries

### Tier 1: service desk

Tier 1 may confirm the user's identity, check whether they have access to the portal and the affected app, collect the support reference, confirm the visible status, and direct the user to safe self-service actions such as retrying a publish or accepting a collaboration invitation.

Tier 1 must not change Azure resources, GitHub App credentials, Entra configuration, database records, GitHub Actions secrets, or ownership/collaborator assignments without the approved administrative process.

For every escalation, capture:

- User email and whether they are the app owner, a collaborator, or a portal administrator.
- App name, portal app URL, support reference, repository URL, and Azure publish URL if shown.
- Exact user-visible message, time (including time zone), and the action attempted.
- Screenshot or copy of the relevant GitHub Actions run URL when publishing is involved.
- Whether the issue affects one app, one user, or all portal users.

### Tier 2: portal administrator

Tier 2 manages portal users and app records through `/admin`, verifies the production configuration, runs publishing repair, inspects provider state, and performs documented resource recovery. Tier 2 should use the portal UI first; it preserves audit context and enforces ownership safeguards.

Use direct Azure, GitHub, Entra, or database administration only when the portal is unavailable, a repair is blocked, or the portal record has already been deleted. Record the support reference and all manual changes in the incident record and, when relevant, in `docs/publishing/lessons-learned.md`.

### Engineering escalation

Escalate to engineering for recurring failures, unexpected database or audit data, security concerns, new template/runtime compatibility issues, failed migrations, a failed production deployment, or any requested code change. Preserve logs and provider request IDs before retrying destructive or credential-rotation actions.

## Access Model

- Only `@cedarville.edu` users may sign in. Authentication is a 24-hour JWT session.
- A newly signed-in user is synchronized into the local `User` table from Entra.
- `PORTAL_INITIAL_ADMIN_EMAILS` bootstraps the first portal administrator. After an administrator exists, manage roles in `/admin`.
- Each app has one primary owner. App owners and portal administrators can manage collaborators and scoped deletion.
- Collaborators can view app details, request GitHub access, repair publishing setup, and publish; they cannot delete resources or reassign ownership.
- A collaboration invitation grants portal access after acceptance. It does not automatically grant GitHub repository access.

If a person can sign in but cannot see an app, confirm ownership/collaboration through the portal's administrative UI before treating it as an authentication failure.

## Configuration Inventory

Keep production values in Azure App Service application settings or the approved secret store. Never put live secrets in Git, documentation, tests, templates, or `.env.example`.

| Area | Required variables | Purpose / common failure mode |
| --- | --- | --- |
| Core portal | `DATABASE_URL`, `AUTH_SECRET`, `AUTH_MICROSOFT_ENTRA_ID_ID`, `AUTH_MICROSOFT_ENTRA_ID_SECRET`, `AUTH_MICROSOFT_ENTRA_ID_ISSUER` | Startup, database, and Entra sign-in. Invalid or missing values cause startup/auth failures. |
| Initial administration | `PORTAL_INITIAL_ADMIN_EMAILS` | One-time bootstrap for the first administrator. It is not the routine role-management mechanism. |
| Notifications | `PORTAL_APP_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_TLS_MODE`, `SMTP_FROM`; optionally SMTP username/password/reply-to | Email links and lifecycle messages. Username and password must be set together. |
| Directory validation | `ENTRA_DIRECTORY_TENANT_ID`, `ENTRA_DIRECTORY_CLIENT_ID`, `ENTRA_DIRECTORY_CLIENT_SECRET`, `ENTRA_ALLOWED_EMAIL_DOMAIN` | Validates collaboration invitees through Microsoft Graph. |
| GitHub App | `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_ALLOWED_ORGS`, `GITHUB_DEFAULT_ORG`, `GITHUB_DEFAULT_REPO_VISIBILITY`, plus `GITHUB_APP_INSTALLATION_ID` or `GITHUB_APP_INSTALLATIONS_JSON` | Repository creation/import, collaborators, Actions secrets, dispatch, and managed-repository deletion. |
| Managed app publishing | all `AZURE_PUBLISH_*` variables in `.env.example` | Shared Azure target, portal runtime identity, generated-app authentication, and Microsoft Graph updates. |
| Codex workspace-plugin MCP API | `PORTAL_MCP_ENABLED`, `PORTAL_MCP_RESOURCE_URL`, `PORTAL_MCP_ENTRA_TENANT_ID`, `PORTAL_MCP_ENTRA_ISSUER`, `PORTAL_MCP_ENTRA_AUDIENCE`, `PORTAL_MCP_ENTRA_SCOPE`, and optional `PORTAL_MCP_RATE_*_MAX` settings | A disabled-by-default delegated bearer-token API at `/api/mcp`. It is distinct from Auth.js browser sign-in and requires the separate Entra and workspace rollout described in [Codex workspace plugin operations](codex-workspace-plugin.md). |
| Repository import transport | `REPOSITORY_IMPORT_TRANSPORT`; in production, `REPOSITORY_IMPORT_SERVICE_BUS_NAMESPACE` and `REPOSITORY_IMPORT_SERVICE_BUS_QUEUE` | Durable external-repository imports. Production must use `service-bus` or the rollback value `disabled`; `inline` is local/test only. |

The complete variable list and expected defaults are maintained in [`.env.example`](../../.env.example). Validation logic is in `src/lib/env.ts`, `src/features/repositories/config.ts`, `src/features/notifications/config.ts`, `src/features/directory/config.ts`, and `src/features/publishing/azure/config.ts`.

## Local Development and Reproduction

### Prerequisites

- Node.js 24 or later
- Docker Desktop or compatible Docker runtime
- npm (use the committed `package-lock.json`)
- PostgreSQL, supplied locally by the Compose service
- Entra application credentials for normal sign-in testing

### First run

1. Copy `.env.example` to `.env` and fill in the core database and Entra values.
2. Install dependencies: `npm install`.
3. Start PostgreSQL: `npm run db:up`.
4. Apply all committed migrations: `npm run prisma:migrate:deploy`.
5. Synchronize the template catalog: `npm run prisma:seed`.
6. Start the server: `npm run dev`.

The local database is `postgresql://portal:portal@localhost:5432/portal?schema=public`. The Compose service exposes PostgreSQL on port 5432. Use `npm run db:logs` and `docker compose ps postgres` when database startup is suspect.

`prisma.config.ts` deliberately loads `.env` and `.env.local` for Prisma commands. The seed command deliberately uses Node's environment-file support rather than running the `tsx` CLI directly. Do not casually replace this command; the direct CLI previously had IPC/socket failures in this environment.

### Test and build commands

```bash
npm test
npm run build
npm run test:e2e
```

The Playwright suite sets `E2E_AUTH_BYPASS=true`. This is narrowly scoped test infrastructure that bypasses Entra configuration and supplies a test user; it must never be enabled in production.

When reproducing a problem, use a fresh local app record or a non-production database. Do not point a local process at production Azure publishing credentials unless the change is an approved production operation.

Use `REPOSITORY_IMPORT_TRANSPORT=inline` for local external-import work. It persists and claims the same attempt state as production but invokes the runner in the local process, so `git --version` must succeed locally. It does not require Service Bus or Azure Container Apps.

## Repository Import Worker Operations

### Production topology and promotion

Production uses `REPOSITORY_IMPORT_TRANSPORT=service-bus`. The portal App Service has queue-scoped Service Bus Data Sender; the worker identity has queue-scoped Data Receiver and Key Vault Secrets User; a separate image-pull identity has AcrPull. The portal sends only `{attemptId}`. The Container Apps Job receives one message per execution, renews the broker lock, claims a database lease, mirrors with bounded time and size, and settles the message from the durable result.

Provision and preview `infra/repository-import-worker/main.bicep` as documented in its README. The worker workflow builds one image, runs tests and the offline non-root Git smoke test, scans it, pushes the commit SHA, resolves the ACR digest, and updates the job to `repository@sha256:...`. Never promote `latest` or rebuild between test and push.

After promotion, perform one controlled smoke import from a disposable repository containing a branch and tag. Confirm the portal changes from queued to ready, the managed target owns the exact request marker, history and refs are present, the attempt reaches `SUCCEEDED/COMPLETE`, and no credentials or raw provider errors appear in logs. This is separate from the offline container smoke test.

### Dead-letter response

Service Bus dead-letters malformed messages, terminal import results, and transient results at delivery five. Record the support reference, attempt ID, delivery count, worker execution name, image digest, and sanitized reason. Never copy the message body, credentials, environment, or raw provider exception into a ticket.

After correcting the underlying problem, reconcile exactly one attempt:

```bash
npm run repository-import:reconcile-dead-letter -- <attempt-id>
```

The command atomically fails an active pending/running attempt once so the owner can use **Try import again**, which creates a new append-only attempt. Missing or terminal attempts are no-ops. There is intentionally no bulk reconciliation mode.

### Key Vault rotation

For Key Vault rotation, add a new version of `repository-import-database-url` or `github-app-private-key`; do not put values in Bicep, CI, shell history, or documentation. Start a new job execution, verify it resolves the new version, and complete a controlled smoke import. Keep the previous enabled version until verification succeeds, then disable it under the approved change record. A rotation does not authorize repository retries or portal publishing.

### Rollback

1. Set the portal App Service to `REPOSITORY_IMPORT_TRANSPORT=disabled` to stop new queue dispatch. Do not switch production to `inline` and do not install Git in App Service.
2. Let active executions finish or explicitly account for their attempt/lease state. Inspect the dead-letter queue and durable attempts.
3. Update the Container Apps Job to the last known-good `repository@sha256:...` digest. Never roll back with a mutable tag.
4. Run the offline container smoke test and one controlled smoke import.
5. Restore `REPOSITORY_IMPORT_TRANSPORT=service-bus` only after the queue, job, database, GitHub App access, and logs are healthy.

The portal's public `GET /api/health` remains independent of the worker. It is valid portal availability evidence only; it does not validate queue delivery, Container Apps execution, Git, or an import result.

### Safe reset boundary

`npm run db:reset` runs `docker compose down -v` and destroys the local Compose database volume. It is appropriate only for disposable local data. It does not affect Azure PostgreSQL, but it removes all local portal records.

## Portal Self-Hosting in Azure

Both worker Dockerfiles explicitly refresh `apt` and `libapt-pkg6.0` in their
build and runtime stages. The pinned Node Bookworm base includes APT 2.6.1;
[Debian's CVE-2026-109518 fix](https://security-tracker.debian.org/tracker/CVE-2026-109518)
requires 2.6.2 or later. Keep those upgrades when changing the base image and
retain the HIGH/CRITICAL image-scan gate. A blocked candidate is not deployed;
successful worker workflows smoke-test, scan, and update existing jobs by digest.

### Expected production topology

The checked-in deployment manifest describes the baseline:

- Resource group: `rg-cu-app-portal`
- Linux App Service plan: `asp-cu-app-portal-s1` (the name may remain historical even if its SKU changes)
- Web App: `cu-app-portal`
- PostgreSQL flexible server: `psql-cu-app-portal-260424`
- Database: `cu-app-portal`
- Runtime: `NODE|24-lts`

Treat these as current baseline names, not a license to recreate resources blindly. Confirm the live subscription and resource IDs before provisioning or deletion.

### Deploy pipeline

The workflow `.github/workflows/deploy-azure-app-service.yml` deploys on pushes to `main` and through manual dispatch. The read-only verification job runs unit tests, PostgreSQL integration tests and two Chromium suites against disposable fixtures before the deployment job can request Azure credentials. The deployment job then

1. checks out the verified commit with full history,
2. installs dependencies with `npm ci`,
3. runs `npm run build`,
4. packages `.next`, production dependencies, Prisma files, `templates/`, `docs/user/`, and public assets into `release/`,
5. authenticates to Azure with GitHub OIDC, and
6. deploys the package to the configured Web App.

The portal repository must have `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, and `AZURE_SUBSCRIPTION_ID` GitHub Actions secrets. The Azure identity must have enough rights over the portal Web App to deploy. The workflow's environment hardcodes `AZURE_WEBAPP_NAME=cu-app-portal`; update both the workflow and operations documentation if that web app is renamed.

Set the portal App Service startup command to:

```bash
npm run prisma:migrate:deploy && npm start
```

The deployment ZIP preserves a `.next/cache` symlink to `/home/cu-app-portal/next-cache`, outside the read-only Run-From-Package mount. `npm start` runs the packaged `prestart` script to create that writable target before Next.js starts. This stores the image cache under `/home/cu-app-portal/next-cache/images`; ordinary local builds retain `.next/cache`. Do not replace the symlink with a directory inside the package or bypass `npm start` with a direct `next start` command.

Required portal App Service settings are the Core portal variables above, plus both `AUTH_URL` and `NEXTAUTH_URL` set to the exact public HTTPS origin. Production `DATABASE_URL` must use the Azure PostgreSQL endpoint with `sslmode=require`.

Before deploying, complete application-setting changes and allow the SCM/Kudu container to settle. Rapid configuration changes followed immediately by ZIP deployment can restart SCM and abort the deployment. The historical operations notes also document an Azure quota issue and default `azurewebsites.net` Chrome reputation caveat; consult [publishing lessons learned](../publishing/lessons-learned.md).

### Portal self-hosting verification

After a deployment:

1. Check that the GitHub Actions build and Azure deploy steps succeeded.
2. Load the portal's public URL over HTTPS.
3. Verify Entra redirects back to the same public host, never `localhost`.
4. Sign in with a test Cedarville account and complete a low-risk read operation.
5. Confirm a database-backed operation such as viewing templates or `/apps` works.
6. Inspect App Service logs and GitHub deployment logs if the process starts but requests fail.

If a migration fails, do not suppress it by changing the startup command. Read the migration error, compare deployed code to the database migration history, and escalate to engineering if a manual database repair is required.

## Codex Workspace Plugin Operations

The portal can expose a stateless MCP endpoint at `/api/mcp`, but it remains
disabled until a separately administered production rollout is complete. The
endpoint advertises protected-resource metadata at
`/.well-known/oauth-protected-resource`; both routes should be treated as
security-sensitive service endpoints rather than portal UI pages.

The exact operator sequence, including deployment with MCP disabled, delegated
OAuth 2.1 authorization-code flow with PKCE `S256`, registration of the exact
OpenAI redirect URI, marketplace import, a restricted pilot role, and
rollback is maintained in [Codex workspace plugin operations](codex-workspace-plugin.md).
Auth.js browser credentials do not automatically configure or authorize the
delegated MCP resource.

### Support, audit, and monitoring boundary

The fifteen MCP tools are `list_app_templates`, `list_my_apps`, `create_app`,
`get_app`, `request_github_access`, `publish_app_to_azure`,
`get_publish_status`, `repair_publishing_setup`, `retry_publish`,
`admin_list_apps`, `admin_debug_app`, `admin_find_users`, and
`admin_get_app_logs`, `get_app_environment`, and `set_app_environment`. My Apps lists owned apps only. Administrative actions
require the portal ADMIN role; see the plugin operations runbook for log
availability, limits, provider read permissions, and rollout checks. There
is no deletion tool. Creation never publishes; publishing, repair, and retry
remain separately approved operations.

MCP mutation and provider events must be investigated through the portal audit
record, support reference, and administrator-visible logs. Capture the tool
name, safe error code, actor, time, request or attempt ID, and support
reference. Never copy bearer tokens, authorization headers, client secrets,
raw provider exceptions, or full request bodies into tickets, screenshots, or
application logs.

Monitor disabled and enabled deployments separately: route availability,
protected-metadata availability, 401/403 and safe `NOT_FOUND` responses,
rate-limit events, idempotency conflicts, safe provider failures, and the
latency/outcome of the disposable-app pilot. Alerting and retention periods
are administrator-owned production controls and are not implemented by this
documentation change. Rate-limit rows expire at the end of their fixed window;
idempotent-operation records use a seven-day replay window. Before scheduling
cleanup, preserve the approved audit and incident-retention period, restrict
the job to expired MCP records, and verify that it cannot remove app, GitHub,
Azure, or publishing-audit resources.

## Microsoft Entra Administration

Two Entra application concerns exist:

1. The portal sign-in registration, configured by `AUTH_MICROSOFT_ENTRA_ID_*`.
2. The shared generated-app registration, configured by `AZURE_PUBLISH_ENTRA_*`, whose redirect URIs are managed for apps that select Entra login.

For the portal sign-in registration, include the Auth.js callback for each permitted origin, normally:

```text
https://<portal-host>/api/auth/callback/microsoft-entra-id
```

Keep the local callback only when local normal-auth development is required. After moving the portal to a custom domain, update `AUTH_URL`, `NEXTAUTH_URL`, and the Entra redirect URI together. A mismatch commonly appears as an Entra redirect error or a return to a localhost URL.

For collaboration-invite validation, the directory application needs Microsoft Graph permission to read users and alias evidence. The expected application permission is `User.Read.All` unless Cedarville has approved a narrower alternative.

For managed browser sign-in, the portal and worker coordinate updates to the shared registration through a PostgreSQL lock per registration. Each writer reads the current redirects under that lock and verifies the complete expected set after updating Graph. Azure deletion retires the standard Next.js and FastAPI callbacks only on the live, ownership-verified default Azure hostname. For custom domains or sites already missing in Azure, compare the registration against all active applications before manually retiring obsolete redirects. Avoid editing the registration while publishes, repairs or deletions are running. GitHub deploy credentials live on each app's own user-assigned managed identity and are managed through Azure Resource Manager, not Graph. A Graph `403 Authorization_RequestDenied` normally means expired/rotated configured credentials or missing Graph permissions; capture the Graph request ID shown in publishing setup status and escalate to the Entra/Azure administrator.

## GitHub App Administration

The GitHub App is the portal's service identity. It creates repositories, imports compatible repositories, manages collaborators, writes portal-managed Actions secrets, reads Actions status, dispatches deployments, and deletes managed repositories when a scoped deletion requests it.

### Installation requirements

- Install the GitHub App in every org listed in `GITHUB_ALLOWED_ORGS` that the portal will manage.
- `GITHUB_DEFAULT_ORG` must be allowed and must have an installation ID supplied either by `GITHUB_APP_INSTALLATION_ID` or `GITHUB_APP_INSTALLATIONS_JSON`.
- Store the private PEM key only in the approved secret store. A single-line value with literal `\n` is supported; a multiline PEM is also supported.
- Permit sufficient repository administration to create and delete managed repositories, read private source repositories to import them, manage collaborators, and read/write GitHub Actions secrets and workflow dispatches.

The implementation queries GitHub directly using an installation token. It does not use an end-user OAuth token or personal access token. Therefore a report that a user can see a repository in their own GitHub account does not prove the portal GitHub App can read it.

### GitHub workflow and OIDC expectations for managed apps

Managed apps use `.github/workflows/deploy-azure-app-service.yml`. The portal manages these repository secrets:

- `AZURE_CLIENT_ID`
- `AZURE_TENANT_ID`
- `AZURE_SUBSCRIPTION_ID`
- `AZURE_WEBAPP_NAME`

`AZURE_CLIENT_ID` is the client ID of the app's own deploy identity (`id-*`), not a shared publisher identity. The portal manages one GitHub OIDC federated credential on that identity. Repositories may use the older name-based subject or the immutable subject introduced for repositories created after July 15, 2026. The portal reads the repository's OIDC subject configuration and identity before preflight, publish, and repair; do not manually replace the credential without first recording the existing subject. Repair removes any credential on the identity that the portal did not name.

## Managed App Azure Publishing

### Shared resource model

The portal creates or configures each managed app in the publish resource group:

- One shared App Service plan and one shared PostgreSQL flexible server.
- One Azure Web App per app request.
- One user-assigned managed identity per app request. It holds the app's GitHub OIDC federated credential and is assigned **Website Contributor** on that app's Web App only, so a repository can deploy to its own app and nothing else.
- One PostgreSQL database per app only when PostgreSQL is selected.
- One RBAC-mode Key Vault per app that uses PostgreSQL, Entra login, or secret user-managed environment variables.

Apply migration `20261216193000_app_lifecycle_integrity` before rolling out the portal and publishing worker together. Drain old writers before allowing provisioning, settings edits, repair or deletion. New app rows reserve a unique 14-character random suffix in PostgreSQL. Existing rows retain their saved names and frozen legacy fallback. Renames leave infrastructure names unchanged.

### Ownership checks and partial cleanup

- Web Apps, managed identities and Key Vaults must carry both `managedBy=cu-app-portal` and the exact `appRequestId`. Soft-deleted vault recovery also checks the [original vault ID and tags](https://learn.microsoft.com/en-us/rest/api/keyvault/keyvault/vaults/get-deleted?view=rest-keyvault-keyvault-2024-11-01). If deleted-vault metadata is unavailable to the publishing identity, stop and have an Azure administrator verify the original binding.
- [PostgreSQL database children](https://learn.microsoft.com/en-us/rest/api/postgresql/databases/get?view=rest-postgresql-2024-08-01) expose a resource ID. For an existing database, confirm the subscription, resource group, server, database name and a single complete portal binding. Treat any conflicting tags or duplicate bindings as an incident requiring manual reconciliation. Compare deployment history, provider activity and the original request before correcting a binding. Never retag a resource based only on a similar name.
- Publish and repair record each confirmed database, Web App, deploy identity and vault as work proceeds. After a failure, review the saved targets before retrying or choosing scoped Azure deletion. An interruption between Azure acceptance and a database checkpoint can still require manual review. Keep the portal record until any outstanding cleanup is resolved.
- Settings changes share a per-app lock. After a provider or database failure, check key names and reference status without copying values into logs or support tickets. Retry the retained draft to reconcile any partial changes.

### Required Azure permissions

The portal runtime identity (the identity `DefaultAzureCredential` resolves to) requires scoped permissions on the publish resource group:

- **Contributor** to create/configure Web Apps, databases, Key Vaults, user-assigned managed identities, and their federated credentials.
- **Key Vault Secrets Officer** to set and delete secrets in RBAC-mode Key Vaults.
- **Role Based Access Control Administrator**, constrained by ABAC to assigning only **Key Vault Secrets User** and **Website Contributor**, so the portal can grant a Web App's system-assigned identity read access to its own vault and grant an app's deploy identity deploy rights on its own Web App.

The `docs/portal/setup.md` file contains the approved role-assignment shape and ABAC condition. An Azure `403` during publishing setup marks the app `BLOCKED` with "Azure permission is missing for publishing setup."; the usual cause is an ABAC condition that still allows only the Key Vault role. Key Vaults soft-delete for 90 days; the portal never purges them.

### Managed PostgreSQL logins

New databases get one random password and one login for the app and its migrations. The login can create and change its own objects in the public schema. The publisher owns the database and can grant backup readers access. The app receives a versionless `DATABASE_URL` reference to `CU-LAUNCH-DATABASE-URL` in its vault. Repair verifies the saved credential without changing the password.

**Before deployment**, confirm the portal and publishing worker can reach the configured PostgreSQL 16 server with certificate validation, create databases and roles, and read and write app secrets. Preserve required service grants and remove PUBLIC CONNECT on all app databases and `postgres` in a separately reviewed change. New database creation stops if any of these remain open. The publisher never changes peer grants. Drain older publishing and repair processes before switching versions.

**Existing apps** keep their existing same-vault `DATABASE-URL` reference. Repair cannot replace a missing or plaintext legacy binding. Migrate each app separately, including ownership of its Prisma ledger and application objects, and disable all legacy secret versions. A healthy settings check alone cannot establish isolation. Retire the shared password after all consumers move.

A failed database checkpoint can leave a closed database. Verify the portal binding, database owner and grants before intervening. Never open an unverified database. Preserve the database and role comments that identify the binding. Database deletion can leave a server login behind. Review dependencies before retiring it.

Run `sh scripts/test-postgres-isolation.sh` locally with PostgreSQL 16 tools, Node, npm and age. It installs the generated Prisma CLI in a temporary directory, runs migrations and an encrypted backup on a private socket, and tests denials between synthetic apps.

### Migrating managed credentials to Key Vault

Publishing and Repair Publishing Setup store the complete password-bearing `DATABASE_URL`, `AUTH_SECRET`, and `AUTH_MICROSOFT_ENTRA_ID_SECRET` as secrets in the app's vault, then write versionless `@Microsoft.KeyVault(SecretUri=...)` references into App Service settings. The Web App system identity receives vault-scoped Key Vault Secrets User. Client/tenant IDs, issuer URLs, and public app URLs remain ordinary settings. Existing user secrets and custom settings remain intact during repair. The portal records vault metadata before later provider operations so a failed setup can be retried or the tracked vault deleted with the app.

1. Apply the updated `infra/publish-worker/main.bicep` infrastructure so the publishing worker has **Key Vault Secrets Officer** on the publish resource group. Verify the portal identity has that role too. An image-only worker deployment does not update these assignments.
2. Deploy the updated portal and publishing worker. This change needs no database migration.
3. Run publishing preflight for existing apps. Raw managed credentials, empty values, and references that do not match the app's recorded vault are reported as `NEEDS_REPAIR`; check metadata contains setting names only.
4. Run **Repair Publishing Setup** to refresh authentication secrets and restore managed references. Resolve legacy database credentials separately as described above. Repair preserves custom settings and custom domains and does not dispatch a deployment. Updating settings can restart a running app. A normal portal publish also writes managed credentials through the same helper.
5. In Azure, verify the references resolve and the app's database connection and Entra sign-in work. Allow for Azure role/reference propagation and retry repair if needed. The local tests do not establish live reference resolution.

This migration retains the currently configured credentials; it does not rotate database passwords or Entra secrets or revoke anyone's existing permissions. People with secret-read or application-management access may still obtain runtime secrets. A failed secret write aborts before settings are replaced; repair is retryable, though Azure and the portal database are not transactional. Setup preflight validates reference configuration, not secret contents or live reference resolution.

### Migrating apps published before per-app identities

Apps published before per-app deploy identities still hold a federated credential on the former shared publisher application and a repository `AZURE_CLIENT_ID` pointing at it. Their next preflight reports **GitHub publish identity** as "Deployment identity is missing." and the app moves to `NEEDS_REPAIR`. Push-to-deploy keeps working until the old credential is removed.

1. Confirm the updated ABAC condition from `docs/portal/setup.md` is in place.
2. For each published app, run **Repair Publishing Setup**. This creates the identity, assigns Website Contributor on the app's Web App, writes the credential, and rewrites the repository secrets.
3. Confirm one deployment succeeds (**Retry Publish** or a push to the default branch).
4. In Entra, remove that app's `github-*` federated credential from the former shared publisher application. Once every app is repaired, no `github-*` credentials should remain there.

### Publishing setup states and safe response

| State | Meaning | Tier 1 response | Tier 2 response |
| --- | --- | --- | --- |
| `READY` | Required checks passed. | Direct user to publish/retry as appropriate. | Investigate deployment only if the workflow itself fails. |
| `NEEDS_REPAIR` | A repairable prerequisite is missing or stale. | Collect reference and recommend **Repair Publishing Setup** to an owner/collaborator/admin. | Run repair; inspect failing check and provider response if it persists. |
| `BLOCKED` | A prerequisite is not repairable by the portal. | Escalate with support reference; do not advise repeated retries. | Correct Azure/Graph/GitHub permissions or external state, then run repair. |
| `NOT_CHECKED` / `CHECKING` / `REPAIRING` | Status is not final. | Wait for the action to finish; avoid duplicate actions. | Check audit records/provider availability if it remains stuck. |

**Repair Publishing Setup** refreshes only portal-managed GitHub Actions secrets, the app's deploy identity and its OIDC/federated credential, plus necessary portal-managed Azure/Entra setup. It does not delete repositories or Azure resources and does not dispatch a deployment. Use **Retry Publish** when setup is already healthy and the goal is to rerun the workflow.

FastAPI apps are runtime-built by Azure App Service. Their expected settings are `SCM_DO_BUILD_DURING_DEPLOYMENT=true` and `ENABLE_ORYX_BUILD=true`, with `WEBSITE_RUN_FROM_PACKAGE` absent. If a FastAPI container reports `ModuleNotFoundError` for a dependency declared in `requirements.txt` or a supported `pyproject.toml` configuration, run **Repair Publishing Setup** to restore those settings, then use **Retry Publish** to dispatch a fresh deployment. Node and static apps retain the portal's ready-to-run package settings.

### Per-app publishing triage

1. Verify that the app record has a managed repository in `READY` state and a default branch.
2. Read the publishing setup checks on the app details page. Note the failed check key: Azure resource access, app settings, Entra redirect URI, GitHub publish identity (the deploy identity and its federated credential), GitHub Actions secrets, workflow file, or workflow dispatch.
3. For `NEEDS_REPAIR`, run repair once after confirming the portal's Azure/Entra/GitHub credentials are current.
4. For GitHub workflow failures, open the workflow run linked from the portal and diagnose build/deploy errors in the managed repository. The portal only dispatches and tracks the run; application source errors belong to the managed repository.
5. For `Authorization_RequestDenied`, first verify that the `AZURE_PUBLISH_*` credentials have not expired or rotated. Then verify Graph permission for shared app-registration redirect URI updates. For an Azure `403` (`BLOCKED`, "Azure permission is missing"), verify the portal runtime identity's Contributor and constrained RBAC Administrator assignments, including Website Contributor in the ABAC condition.
6. If the resource exists but repair reports it is not portal managed, compare its tags with the app request ID. Do not overwrite or delete an untagged resource; it may belong to another workload.

## Common Incidents

| Symptom | First checks | Likely owner / resolution |
| --- | --- | --- |
| Everyone receives a portal error or cannot load the site | Azure App Service availability, latest deployment, application logs, database reachability | Tier 2 / engineering. Do not alter database data while diagnosing availability. |
| Sign-in fails before or after Entra | Exact public origin, `AUTH_URL`, `NEXTAUTH_URL`, Entra callback URI, client secret expiry, user email domain | Entra/portal administrator. The user must have a Cedarville email. |
| User signed in but sees no app | Correct account, app owner/collaborator record, admin visibility | Tier 2 through `/admin`; do not create duplicate app records as a workaround. |
| First admin has no access | `PORTAL_INITIAL_ADMIN_EMAILS`, matching lowercase user email, whether another admin already exists | Tier 2. Bootstrap only works while no admins exist; then manage roles in `/admin`. |
| Repository creation or import fails | GitHub App installation, target org, installation ID mapping, private-key validity, source-repo visibility | GitHub administrator / Tier 2. Confirm the App, not just the user, can access the source. |
| Invite email not sent / invite cannot validate | SMTP configuration, `PORTAL_APP_URL`, directory credentials, Graph permission, email domain | Tier 2 / messaging or Entra admin. Collaboration invitations always attempt sending regardless of notification preference. |
| Normal notifications missing | User notification preference, SMTP delivery/logs, sender policy | Tier 2 / messaging administrator. |
| Publishing setup needs repair | Failed setup check and credential rotation history | Owner/collaborator/admin may run repair; Tier 2 investigates repeat failure. |
| Publish run fails after dispatch | GitHub Actions run URL, runtime/workflow error, app's Azure Web App logs | App owner/developer for source errors; Tier 2 for Azure/GitHub platform errors. |
| User asks to delete an app | Confirm exact scopes: portal record, GitHub repository, Azure deployment | Owner or admin. Warn that leaving GitHub/Azure unchecked orphanes those resources after portal record deletion. |

## Logs, Audit Evidence, and Data Handling

The portal records audit events for security and lifecycle actions. Use the administrative event view and app details status first. In Events, **Hide system events** is checked by default to hide background activity such as scheduled health checks. Uncheck it and apply filters to include system events. Manual health checks remain visible under the initiating user. The checkbox is preserved across pages, and Clear restores the default filters with system events hidden; no audit records are deleted. Publishing setup-check metadata is deliberately sanitized: secret values must never be stored in support notes, portal records, screenshots, or tickets.

When a provider returns a request/correlation ID, retain that identifier with the support reference. It lets Azure, GitHub, or Entra administrators locate the server-side event without exposing credentials.

Production database access is break-glass activity. Before running any direct SQL:

1. establish the incident/change record and backup/rollback plan;
2. confirm that the portal UI cannot safely perform the action;
3. use a read-only query first;
4. do not change ownership, repository state, publishing state, tokens, or audit data without engineering approval; and
5. document every statement and result in the incident.

## Maintenance and Change Checklist

Before a code release:

1. Review the diff for migrations, templates, authentication, GitHub, Azure publishing, and environment-variable changes.
2. Run targeted tests for changed subsystems, then `npm test` and `npm run build` when practical.
3. For template catalog changes, run `npm run prisma:seed` against the deployment database as part of the controlled release process.
4. For a schema migration, verify the startup migration command succeeds against a production-equivalent database before release.
5. Confirm the deployment artifact continues to contain `templates/` and `docs/user/`; both are runtime dependencies.
6. Verify production configuration changes before triggering the deployment, then wait for App Service/SCM configuration to stabilize.

After changes to templates, auth, repository setup, publishing, imports, or local setup, update the corresponding portal documentation. Keep generated app skills and template publishing assets consistent with shared generation code.

## Useful Repository Locations

| Purpose | Location |
| --- | --- |
| Environment example | `.env.example` |
| Local database service | `compose.yaml` |
| Database schema and migrations | `prisma/schema.prisma`, `prisma/migrations/` |
| Template catalog and seeding | `src/features/templates/catalog.ts`, `prisma/seed.ts`, `templates/` |
| Authentication | `src/auth/config.ts`, `src/auth/session.ts`, `src/middleware.ts` |
| GitHub App client/configuration | `src/features/repositories/` |
| Publishing setup and status | `src/features/publishing/setup/`, `src/features/publishing/azure/` |
| Azure self-deployment workflow | `.github/workflows/deploy-azure-app-service.yml` |
| Portal deployment baseline | `app-portal/deployment-manifest.json` |
| User-facing Help source and generated PDFs | `docs/user/`, `public/docs/`, `output/pdf/` |
| Historical deployment notes | `docs/publishing/lessons-learned.md` |

## Related Documentation

- [Portal setup](setup.md) — configuration details and command reference.
- [Template authoring](template-authoring.md) — template generation contract.
- [Azure App Service deployment](../publishing/azure-app-service.md) — portal self-deployment details.
- [Publishing lessons learned](../publishing/lessons-learned.md) — recorded production observations and recovery notes.

## Publishing process recovery

Publishing now uses a dedicated durable Container Apps Job with a persisted worker lease, plus a scheduled recovery job. Administrator app details provide explicit publishing recovery and setup-state correction controls. Deploy the schema migration, worker infrastructure, identity permissions, and portal transport configuration together in the order documented in [the publishing worker runbook](publishing-worker.md). A local build does not deploy the jobs or reconcile production attempts.

MCP environment reads return saved ordinary settings and metadata-only secret entries.
Environment writes accept 1–100 ordinary variables in one batch, use one Azure
settings update, and may briefly restart published apps. Secret entry/replacement
remains in CU Launch. See the plugin runbook for disclosure limits and replay rules.

## Push-to-deploy default and controls

New managed app requests default to `PUSH_TO_DEPLOY` after migration `20261028140000_push_to_deploy_default`. Existing app modes are preserved. Generated workflow files remain manual-only until the first explicitly requested publish; after deployment secrets are ready, the runtime adds the default-branch push trigger with an `Enable push-to-deploy [skip ci]` commit before manual dispatch. GitHub's [skip instructions](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs) suppress that commit's push run while allowing the manual deployment.

**Disable Auto-Deploy** removes only the push event from a recognized managed workflow, preserves manual dispatch and other events, saves `PORTAL_DISPATCH`, and records `PUSH_TO_DEPLOY_DISABLED`. It is also available after a failed publish. **Enable Auto-Deploy** restores the push trigger after a successful publish. Both operations read from the expected branch-head SHA and refuse to overwrite a concurrent branch change. Auto-deploy controls are unavailable while a portal publish is queued, provisioning, or deploying. Setting changes lock the app row while patching the workflow and saving the mode; a concurrent publish queue claim waits for that transaction. The runtime re-reads the saved mode after configuring secrets before activating the trigger. Already running GitHub deployments are not cancelled by disabling future push triggers. Manual publishing does not re-enable an app saved as `PORTAL_DISPATCH`.
