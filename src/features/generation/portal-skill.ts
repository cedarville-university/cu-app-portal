import { createHash } from "node:crypto";
import { NEXTJS_ENTRA_LOGIN_GUIDANCE } from "@/features/repositories/entra-login-guidance";

export const PORTAL_SKILL_PATH = ".codex/skills/cu-app-portal/SKILL.md";
export const LEGACY_PUBLISH_SKILL_PATH =
  ".codex/skills/publish-to-azure/SKILL.md";

const WEBJOB_GUIDANCE = `## Azure WebJobs and user-defined schedules

Use this recipe when the user requests background work or scheduled jobs for this app. Keep implementation and deployment changes in this app's managed repository and existing GitHub Actions workflow. The app's existing Web App can host a WebJob. App-specific WebJob configuration through that workflow is an intended extension of CU Launch publishing. Reuse the workflow's Azure OIDC login and app-scoped Website Contributor identity. Read the resource group from the deployment manifest and the Web App name from the workflow's existing AZURE_WEBAPP_NAME secret. Keep shared plan changes within separately authorized scope.

### Configure and deploy

1. Inspect the actual hosting runtime, deployment settings, workflow and existing jobs. The verified configuration is Next.js on Linux App Service with Node.js 24 and WEBSITE_RUN_FROM_PACKAGE=1. Other runtime stacks require their own execution check. WebJobs share the app's compute capacity and lifecycle.
2. Check that the existing plan supports Always On before changing configuration. After the workflow's existing Azure login, enable Always On on this Web App with \`az webapp config set --resource-group "$APP_RESOURCE_GROUP" --name "$AZURE_WEBAPP_NAME" --always-on true --output none\`. Set \`WEBSITE_SKIP_RUNNING_KUDUAGENT=false\` with \`az webapp config appsettings set\` using the same app target and \`--output none\`. CU Launch's ordinary environment editor reserves WEBSITE_ keys, so apply this app setting through the app's workflow. Retain the existing runtime, startup, authentication, Key Vault references and package settings.
3. Keep job sources under \`app_data/jobs/triggered/<job-name>/\` in the app repository. Supply \`run.sh\` with a Bash shebang and \`set -euo pipefail\`, invoking a job-local script with \`node "$(dirname "$0")/job.cjs"\`. Package the script and its required runtime dependencies together. Resolve paths explicitly because the job runs from its own directory. The pilot used a dependency-free Node script, stdout and synthetic JSON-lines output under \`/home/data/\`.
4. For Linux run-from-package, install the job separately under \`/home/site/jobs/triggered/<job-name>/\` after deploying the app. The pilot's bundled app_data directory alone was invisible to job discovery. Adapt this tested SCM recipe in a checked-in deployment helper, called by the existing workflow after Azure login. Obtain an ARM token in memory through \`az account get-access-token --resource https://management.azure.com/ --output json\`. Send its accessToken as a Bearer header to the app's verified HTTPS SCM hostname. Create the directory with \`PUT /api/vfs/site/jobs/triggered/<job-name>/\`, then upload a ZIP of the job directory's contents with \`PUT /api/zip/site/jobs/triggered/<job-name>/\` and Content-Type application/zip. Use bounded HTTP timeouts and fail the workflow on errors. Keep tokens in memory and out of logs, command arguments, repository files and artifacts. Preserve secure SCM authentication.
5. For changes to an installed multi-file job, pause its recurrence first, upload the code and dependencies, then restore settings.job after successful upload. Keep the desired schedule in the repository's settings.job for deployment-managed jobs, including a committed paused version with its schedule removed. The installer reads that desired state and restores recurrence only when enabled. For runtime-editable pauses, use the database enabled/version state as the worker's authority across deployments.

### Choose the schedule

A scheduled triggered WebJob reads a six-field NCRONTAB expression from settings.job, including seconds. For a once-per-minute dispatcher use this complete file.

\`\`\`json
{"schedule":"0 * * * * *"}
\`\`\`

Use UTC for the Azure timer. \`0 0 8 * * 1-5\` means weekdays at 08:00 UTC. Confirm the user's intended time zone when it is unspecified. For user-selected local schedules, store the recurrence, an IANA time zone such as America/New_York, an enabled flag and nextRunAt in UTC in the app's durable database. Run one fixed dispatcher every minute, claim due occurrences atomically, record run status and retries, and compute each next occurrence in the user's time zone to handle daylight saving changes. Use occurrence IDs and leases to handle overlapping checks, retries and interrupted work. Define missed-run behavior for downtime. Users edit or pause their database schedules through authorized application routes. Database integration and this dispatcher logic require app-specific implementation and testing.

### Verify execution and pause

Read registered jobs and settings through \`GET <web-app-resource-id>/triggeredwebjobs?api-version=2025-03-01\` on Azure Resource Manager. Read execution history through \`GET <web-app-resource-id>/triggeredwebjobs/<job-name>/history?api-version=2025-03-01\`. Confirm several consecutive Success entries at the expected boundaries, the matching \`Schedule - 0 * * * * *\` trigger and actual job stdout or synthetic output. Record timestamps, run IDs, deployment commit and workflow URL. Verify the app health endpoint separately. A manual run can diagnose execution problems before the scheduled-run check.

For the tested job whose only setting is schedule, replace the installed job's settings.job with {} through \`PUT /api/vfs/site/jobs/triggered/<job-name>/settings.job\`, using Content-Type application/json and If-Match \`*\`. For jobs with additional settings, read the current settings, remove only the schedule property and retain the other properties. Update the repository's desired schedule state as well. Verify that Azure reports the recurrence removed and history gains no scheduled executions across subsequent due boundaries. The tested Linux agent continued running after WEBJOBS_DISABLE_SCHEDULE=1 was saved, so use recurrence removal and observed history for shutdown verification. This pauses future scheduled starts. An active run needs its own cancellation/completion handling. Resume by deliberately restoring the intended schedule, clearing any disabled-schedule flag previously set, and observing new scheduled executions. A per-user database pause also needs a worker-side enabled/version check before performing work.

The December 3, 2026 disposable pilot verified five consecutive minute-scheduled runs, app-scoped workflow permissions, separate SCM installation and recurrence removal. Longer-term reliability, restart recovery, other stacks and per-user dispatcher behavior require their own checks. Record this app's setup and results in docs/publishing/lessons-learned.md. [Verified pilot evidence](https://github.com/cu-app-portal-repos/webjob-schedule-pilot-261203-cmx7w0dem0060pjj66z9aqwrs/blob/main/docs/publishing/webjob-pilot-evidence.json)`;

const PREVIOUS_MANAGED_APP_PORTAL_SKILL_HASHES = new Set([
  "cacaadedd5fd7d3d569ff89dff9922f989e2d616fb95a752ce005887d1af0779",
  "48bcf1c768a1f583426d14ee0ae734b92dfd33902effc41e357243a8db5789e1",
  "bc0b7ac49ea5bf6e70ac5243cf818604284ff72da5af864c54b6e0245cac034d",
  "45e9f7f5bf62103524d2cff217139a4843077bfc9a9069ea3b80f5d436a299f6",
  "2545b174f9bc885bfbafef27f664bb5b746c6251fc3b838814a02529f820751b",
  "aac7b510f75745347798af6b558fb4dbcae5739c1677a32249a384837711bfd3",
  "5ce4c7a302c86ecbdabda0ea68ed4dd763a741030ca7413686afa35e15998c28",
  "79e98100ee0299dcd3c68ca9efcce2fa80de774e41fc524645b01fd84dcdb926",
  "54a3d32e89b6136ad0f0296feea5ff01321034e9d52acb9a752347ee6e5021cb",
  "05d2a8b01a003ace8b7fbb337b875972ac7c9b6a15718ae10f3360fcf2eb8d99",
  "a965b6c09a50d2757eef4ec7a6bedffb9ab8baa107cab002016b41ffc419ad30",
  "42a92cda7d50cbd480f35d07e4b24556a936b1e94f54631deb377be10c86b661",
  "6bdfc28ae8effeaedc2fa18a98ac07d74013b6f0efce882631bdfdeb7bd9318d",
  "a0a5a753da489fa07e03ce41a1366a0e3ae062db8a45c616aa70daa0105cd394",
  "bad0c401c18f1d1b28d38edcf636f7645d5876e724b9d286e587018ad22ddfc3",
  "fabc5dd8dca217ab59455725615105598b1d2f3c791be121f10064d3f2a47c54",
]);

export function buildManagedAppPortalSkill() {
  return `---
name: cu-app-portal
description: Use when working inside an app generated, imported, published, repaired, migrated, or managed by CU Launch.
---

# CU Launch

Use this skill when Codex is working inside a CU Launch-managed app repository.

## Required Context

1. Read \`app-portal/deployment-manifest.json\` before making publishing or Azure decisions when it exists. It may not exist yet during the first upload of a local app; in that case, use the compatibility and safe-migration workflow below until CU Launch adds the manifest.
2. Treat the CU Launch-managed GitHub repository as the supported source of truth.
3. Read \`docs/publishing/azure-app-service.md\` and \`docs/publishing/lessons-learned.md\` when publishing context matters.
4. Preserve local app code unless the user explicitly asks for app changes.

## CU Launch-First Workflows

- Prefer CU Launch for publishing setup, first publish, Repair Publishing Setup, collaborator access, GitHub access requests, push-to-deploy settings, and scoped deletion.
- Use local \`git\` to connect this checkout to the CU Launch-managed GitHub repository. Pull CU Launch's initial guidance commit before changing or uploading the local app.
- Use \`gh\` and \`az\` for verification, diagnostics, or documented recovery after the CU Launch path is unavailable or blocked.
- Treat direct Azure CLI publishing as a recovery path, not the default path.

## Push to Deploy

- Push-to-deploy is enabled by default for new managed apps. After first publish, pushing to the managed repository's default branch publishes the app automatically.
- Treat a default-branch push to a published app as a deployment. Explain this when preparing changes for the user.
- The first publish still requires an explicitly user-authorized CU Launch publish action. Generated workflows stay manual until that explicitly requested publish activates the push trigger after Azure resources and secrets are ready.
- To stop automatic deployments, use the authorized CU Launch workflow or tell the user to select **Disable Auto-Deploy** on the app details page. Manual **Publish to Azure** remains available, and **Enable Auto-Deploy** can restore automatic deployments later.
- Existing apps retain their saved deployment mode; check their CU Launch setting and workflow instead of assuming the new default changed them.

${WEBJOB_GUIDANCE}

## App Compatibility and Safe Migration

Before uploading a local app to its CU Launch-managed repository:

1. Inspect the app's files, dependency definitions, build commands, start commands, and tests. Explain the app type you recognize in everyday language.
2. Match CU Launch's exact static-app rule. A root \`index.html\` alone is not enough. A plain static app is eligible only when it has a root \`index.html\` and no \`package.json\`, \`requirements.txt\`, or \`pyproject.toml\`.
3. If \`package.json\` exists but declares neither Next.js nor Express, and the repository is not a valid FastAPI app, treat the app as unsupported even when a root \`index.html\` exists. Vite, React build tooling, TypeScript compilation, and other frontend build systems do not qualify as plain static apps.
4. For an unsupported packaged frontend, inspect its scripts, dependencies, source files, and checked-in browser assets. If \`package.json\` is genuinely unused and the root HTML, JavaScript, and CSS run directly in a browser without building or generating files, explain the evidence and safely remove only the obsolete package tooling. If the package tooling is required, migrate the app to a supported root Next.js or Express app instead.
5. Do not create \`app-portal/http_server_start.py\` before CU Launch prepares the repository. CU Launch adds that Python runner after a plain static app passes compatibility; the runner's absence during the first upload is expected, and an existing copy can cause a publishing-file conflict.
6. For the other supported types, require a root Next.js app with a build script, an Express app with a start script, or Python FastAPI with a root \`main.py\` or \`app.py\` plus FastAPI, Gunicorn, and Uvicorn dependencies. Do not classify workspace roots as supported. Next.js and Express imports use npm; pnpm, Yarn, and Bun lockfiles are unsupported for those Node app types.
7. If it is already supported, preserve its framework and behavior. Do not migrate it merely to make it resemble a CU Launch starter.
8. If it is unsupported, evaluate the smallest safe migration to one supported app type. Choose the option most likely to preserve the app's user-visible behavior, data, routes, integrations, and existing tests with the fewest structural changes.
9. Explain the proposed migration and its visible impact in plain language before making it. If two reasonable migrations would change what the app can do, ask exactly one plain-language question and wait for the user's choice.
10. Keep a recoverable Git history. Do not delete the original implementation or discard existing commits to simplify a migration.
11. Use compatible system or bundled workspace runtimes to install dependencies and run the relevant build and tests. Do not upload a migration whose relevant tests fail.
12. After a successful migration and verification, commit and push the changed app to the CU Launch-managed repository. Explain the next CU Launch confirmation and perform it only when authorized by the user.

## CU Launch Access and Authorization

- Ask the user for permission before using the CU Launch plugin or connector, and wait for approval before calling any of its tools. Once approved, use its supported tools only within the user's authorized scope.
- Browser, Computer Use, and Chrome may access and operate CU Launch when the user asks for that method. Follow the user's requested method when available.
- Keep publishing, repair, upload confirmation, settings changes, and deletion within the user's authorized scope. Do not infer authorization for those actions from repository setup or code changes alone. Honor required confirmations and ask the user to complete secure sign-in, MFA, or consent when needed; never request or extract credentials.
- If no authorized tool can complete the next CU Launch action, explain the action in plain language so the user can perform it.

## Development and Test Runtimes

- Before reporting that Node.js, npm, pnpm, Python, or another required development or test runtime is unavailable, call \`load_workspace_dependencies\` when that capability is available.
- Prefer compatible bundled workspace runtimes and use the absolute executable paths it returns when system commands are missing.
- Check both system commands and bundled dependencies before saying tests cannot run.
- Do not install or download development runtimes merely because a system command is missing. This fallback does not replace the Cedarville-managed Git installation workflow.

## Local App Migration

When the app exists locally but is not yet CU Launch-managed:

1. Confirm that the user already created or registered the app through CU Launch.
2. Use the managed repository URL and git instructions shown by CU Launch.
3. Run \`git status\` before changing remotes.
4. Initialize Git only when the project is not already a Git repository.
5. Add the CU Launch-managed repository as a new remote without removing existing remotes.
6. Pull the managed repository's initial guidance commit and read this skill before changing the app. Preserve both histories when the local project already has commits.
7. Complete the compatibility check and any approved safe migration above, then run the relevant tests.
8. Push the verified current branch to the managed repository.
9. Explain the next scan, publishing setup, repair, or publish action. Use the CU Launch access and authorization guidance above for any requested portal actions.

## Existing GitHub App Migration

When the app is already on GitHub:

1. Use the CU Launch Add Existing App flow instead of manually copying CU Launch files.
2. Respect publishing file conflict warnings.
3. Prefer a CU Launch-generated review PR when publishing files already exist.
4. Do not overwrite an existing deployment workflow, deployment manifest, or app-local publishing docs without review.

## Cedarville Sign-in

${NEXTJS_ENTRA_LOGIN_GUIDANCE}

## Guardrails

- Do not create unrelated Azure resources, GitHub repositories, GitHub Actions secrets, app registrations, or federated credentials outside the CU Launch-managed model unless the user explicitly asks for an unsupported recovery path.
- Do not weaken Cedarville Entra login, database, or App Service settings that the manifest marks as CU Launch-managed.
- Treat a request to limit the app audience as an authentication change. Use the CU Launch-managed Cedarville Microsoft Entra login screen and a verified Entra session before showing protected app content, then enforce the requested email, group, or role restriction server-side. Do not rely on a standalone allow list or client-side-only check. Keep only the exact public health endpoint plus the framework's required Entra sign-in and callback routes anonymous.
- When adding a custom sign-in route, leave that exact route and the required Entra callback route anonymous. CU Launch must not depend on that route's path for deployment verification.
- Keep the exact \`GET /api/health\` endpoint public and returning HTTP 200 when the app process is healthy. Never protect, remove, rename, or make that endpoint depend on an allow list, session, database, or external service; CU Launch uses it to verify deployments.
- When adding PostgreSQL later, inspect and retain the app's existing data layer. Use the returned CU Launch stack-specific integrationGuidance: include production migration tooling/assets, locking and failure behavior, verify the real startup command against a clean local database, and update deployment-manifest.json and stale no-database instructions. Infrastructure setup does not add application tables or prove the app uses them. Optional database verification uses a separately authenticated fixed diagnostics route; it must never expose SQL, credentials, or weaken application sign-in.
- For an imported app that lacks this endpoint, add it before publishing. Use the app's existing supported server or framework and preserve its behavior. For a plain static import, use the portal-provided runner only after the portal has prepared the repository.
- Record manual fixes, blockers, and recovery steps in \`docs/publishing/lessons-learned.md\`.
`;
}

export function isCanonicalManagedAppPortalSkill(
  content: string | undefined,
) {
  if (!content) {
    return false;
  }

  return (
    isCurrentManagedAppPortalSkill(content) ||
    PREVIOUS_MANAGED_APP_PORTAL_SKILL_HASHES.has(
      createHash("sha256").update(content).digest("hex"),
    )
  );
}

export function isCurrentManagedAppPortalSkill(content: string | undefined) {
  return content === buildManagedAppPortalSkill() || content === buildManagedMcpAppPortalSkill();
}

export function buildManagedMcpAppPortalSkill() {
  return `---
name: cu-app-portal
description: Use when customizing, publishing, or connecting this CU Launch-managed MCP server to a user-owned plugin.
---

# CU Launch MCP server

Read app-portal/deployment-manifest.json, docs/mcp-server.md, and docs/plugin-creator-handoff.md. Use the managed GitHub repository as the source of truth. Preserve custom code and require the normal CU Launch publish, repair, and retry authorization. Ask permission before using the CU Launch connector unless already authorized. Use secure Git authentication; never extract credentials.

Keep GET /api/health and OAuth discovery public. Require validated per-server delegated Entra bearer auth before every MCP dispatch. Browser sessions, portal tokens, app-only tokens, and API keys are not substitutes. Keep canonical identity stable. Authorize data/actions separately for every tool and never forward incoming MCP tokens downstream.

PostgreSQL is optional and defaults to no database. Read the manifest before assuming storage exists. When selected, CU Launch provisions the app database and supplies the managed DATABASE_URL through Key Vault. Use the server-only src/lib/db.ts client, add schema changes and migrations with npm run db:migrate, and keep health/discovery independent of database queries. Never put database credentials in chat, plugin archives, or MCP responses. Database connectivity does not authorize every caller to read or change every row; enforce data permissions with the validated principal. Do not add a database or write tool unless the user's requested scope calls for it.

Test with npm test, npm run typecheck, and npm run build before committing and pushing authorized changes. After first publish, default-branch pushes deploy automatically when auto-deploy is enabled; explain that effect. Preserve the exact health endpoint independently of external dependencies.

When a plugin is requested, read Plugin Creator's installed existing-MCP-server and package instructions. Use this app's verified Azure endpoint; do not create a Site or second server. Preserve an existing plugin's identity and sharing. Keep secrets out of chat/archives. Package creation, OAuth connection, tool discovery, and a verified harmless tool call are separate stages. Report missing host/identity setup honestly; no anonymous or Sites fallback.

${WEBJOB_GUIDANCE}
`;
}

export function buildLegacyPublishToAzureStub() {
  return `---
name: publish-to-azure
description: Use when an older CU Launch-managed Cedarville app or prompt asks Codex to publish to Azure from this repository.
---

# Publish to Azure

Use the \`cu-app-portal\` skill for this CU Launch-managed app.

Direct Azure-first publishing is now a recovery path, not the default path for CU Launch-managed apps. Read \`app-portal/deployment-manifest.json\`, then prefer CU Launch for publishing setup, Repair Publishing Setup, first publish, push-to-deploy settings, GitHub access, collaborator workflows, and scoped deletion.

Ask the user for permission before using the CU Launch plugin or connector, and wait for approval before calling any of its tools. Once approved, use it only within the user's authorized scope. Browser, Computer Use, and Chrome may access and operate CU Launch when the user asks for that method. Follow the cu-app-portal skill's access and authorization guidance, including required confirmations and secure sign-in.
`;
}
