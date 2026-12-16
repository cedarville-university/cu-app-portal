# Publishing Lessons Learned

Use this file to capture the operational details that make the next publish easier for the portal app.

## Record Here

- Which git, GitHub, and Azure steps completed successfully
- Which steps required manual intervention
- Which repository or Azure names changed from the manifest defaults
- Which PostgreSQL server, database, and `DATABASE_URL` values were used in production
- Which application settings, secrets, or publish profile issues blocked automation
- Which recovery steps are safe to repeat
- Which unresolved issues need a technical operator

## Current Starting Notes

- The supported path is GitHub Actions plus Azure App Service.
- The App Service startup command should run Prisma migrations before `npm start`.
- Keep local development on `localhost` and put the production `DATABASE_URL` only in Azure App Service settings.
- Production deployment requires real Entra credentials and a reachable PostgreSQL database.

## 2026-12-16 Chromium verification runner

[Run 49911424539](https://github.com/cedarville-university/cu-app-portal/actions/runs/49911424539) passed the database tests and stopped before portal deployment with `Playwright does not support chromium on ubuntu26.04-x64`. The GitHub `ubuntu-latest` runner had moved beyond the dependency list in Playwright 1.59.1. Pin the verification job to `ubuntu-24.04` and rerun the full portal workflow. Check Chromium dependency support before moving the runner again. This change leaves the worker images and production migration intact.

[Run 49912139969](https://github.com/cedarville-university/cu-app-portal/actions/runs/49912139969) installed Chromium and then stopped with `Release-note generation requires full Git history; the checkout is shallow`. Both Playwright and the deployment build start npm scripts that generate release notes. Keep `fetch-depth: 0` on both portal checkouts and keep the worker builds independent of release notes.

## 2026-04-24 Live Publish Attempt

- Azure subscription used: `TechPros-PAYG`
- Resource group created: `rg-cu-app-portal` in `eastus`
- Azure Database for PostgreSQL flexible server created: `psql-cu-app-portal-260424` in `eastus2`
- Azure PostgreSQL database created: `cu-app-portal`
- PostgreSQL server status after provisioning: `Ready`
- The portal repo manifest was updated to keep development on localhost and point production `DATABASE_URL` at the Azure PostgreSQL server through the `DATABASE_URL` App Service setting.
- GitHub remote already existed as `git@github.com:marchollins/cu-app-portal.git`
- `gh auth status` showed the local GitHub CLI token was invalid, so the deployment flow could not finish the GitHub-secret wiring path automatically.
- Azure App Service provisioning is currently blocked by subscription quota. App Service plan creation failed for `F1`, `B1`, and `S1`, and the subscription currently has no reusable App Service plans or web apps.
- Safe next step: restore or obtain App Service quota in this subscription, then continue with App Service plan creation, web app creation, App Service app settings, and deployment.

## 2026-04-27 Retry

- App Service quota became available and the Linux App Service plan `asp-cu-app-portal-s1` was created successfully in `eastus2`.
- Web app `cu-app-portal` was created successfully and assigned the default host `https://cu-app-portal.azurewebsites.net`.
- App Service configuration was applied:
  - startup command: `npm run prisma:migrate:deploy && npm start`
  - HTTPS-only enabled
  - production app settings loaded, including Azure PostgreSQL `DATABASE_URL`
- The first zip deployment failed because the SCM container restarted while App Service configuration changes were still being applied. Azure reported: deployment stopped due to SCM container restart caused by a management operation in quick succession.
- Retrying the zip deployment after configuration settled avoided the SCM-restart error, but the deployment remained in the `Running oryx build...` phase for an extended period and the public site still timed out.
- Practical lesson: finish all App Service configuration first, then start deployment as a separate step. If Oryx appears stuck for a long time, the next diagnostic step should be deeper SCM/Kudu build log inspection or a shift to a prebuilt artifact deployment path.

## 2026-04-27 Current Baseline

- The portal is minimally working on Azure App Service at `https://cu-app-portal.azurewebsites.net`.
- The live app now uses Azure PostgreSQL, `AUTH_URL`, and `NEXTAUTH_URL`, and the Microsoft Entra redirect host no longer falls back to `localhost`.
- The Microsoft Entra app registration now includes both the local callback URI and the Azure App Service callback URI.
- GitHub Actions is the preferred deployment path, with GitHub building the artifact and Azure running it.
- The App Service plan was resized from `S1` to `B1` to reduce cost, while keeping the same plan resource name.
- Remaining production caveat: Chrome Safe Browsing may still distrust the default `*.azurewebsites.net` hostname even when the app and auth flow are configured correctly.
- Recommended follow-up: move production to a custom domain with TLS, then update `AUTH_URL`, `NEXTAUTH_URL`, and the Microsoft Entra redirect URI to that custom hostname.

## 2026-11-20 FRED deployment status recovery

- FRED attempt `cmwpfxyoc00faoej5apm2litb` dispatched at `20:38:45.072Z`. GitHub run `44813226748` was created at `20:38:46Z` and completed successfully at `20:40:52Z`.
- The worker exhausted five run-list discovery checks one second apart and stopped at `20:38:53Z` without recording the run ID. Subsequent recovery correctly refused to infer success from an older deployment or health alone.
- A one-time execution of the existing publishing job verified the exact repository, workflow path, manual event, bot actor, dispatch time window, latest attempt, expired worker lease, and current health response. A serializable compare-and-set transaction linked the run and completed the attempt and app together, preserving GitHub completion time and recording `PUBLISH_RECOVERED` under the requesting administrator. FRED was not redeployed.
- Prevention: request exact run details from the GitHub dispatch response and persist them immediately through the worker lease before completion polling. Legacy 204 responses retain read-only discovery with a longer window. A lost dispatch response still requires review; never blindly redispatch after an uncertain outcome.
- API contract: [GitHub workflow dispatch run details](https://docs.github.com/en/enterprise-cloud@latest/rest/actions/workflows?apiVersion=2022-11-28#create-a-workflow-dispatch-event).
