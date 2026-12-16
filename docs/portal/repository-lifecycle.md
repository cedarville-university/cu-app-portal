# Repository imports and access cleanup

Apply the app lifecycle migration and regenerate Prisma Client. Deploy the repository import worker before the portal. New external imports keep planned target names in `RepositoryImport` until the worker confirms the GitHub target and writes its binding to `AppRequest`. An older worker cannot complete that handoff.

## Existing repositories

For installation-backed organizations, owners, collaborators and administrators can reopen a single existing binding. The portal preserves existing choices. Only an administrator can adopt an unbound repository in these organizations. Confirm the specific repository and intended app owner before first-time adoption. A shared-organization repository stays in place. Other approved sources are copied into a separate managed repository.

Run this read-only inventory before adding any repository uniqueness constraint or reconciling legacy duplicates.

```sql
SELECT lower("repositoryOwner") AS owner, lower("repositoryName") AS repository,
       array_agg(id ORDER BY "createdAt") AS app_ids
FROM "AppRequest"
WHERE "repositoryOwner" IS NOT NULL AND "repositoryName" IS NOT NULL
GROUP BY 1, 2
HAVING count(*) > 1;
```

Check GitHub ownership markers and the history of each app before resolving an ambiguous binding. Older failed imports may have a proposed repository name without a confirmed URL. Keep those records separate from verified targets.

## Local upload

Open the existing app at `/onboarding/<app-id>`. An active setup claim expires after five minutes. After an interruption use **Resume upload**. Codex can also repeat the original UUID and choices. The GitHub description must match the request marker on reuse. If the marker differs, resolve ownership before continuing.

## Collaborator removal

The Collaborators section and Admin app details show unfinished GitHub removals independently of portal membership. **Retry GitHub removal** targets the recorded username. A new invitation for that username must wait until cleanup finishes. A removed user may have separate access through an organization or team.

For historical removals predating the retry field, review this inventory manually. A prior failure may have been resolved outside CU Launch. Check current app membership, the recorded grant and GitHub access before changing anything. A user's current profile alone does not identify a prior grant.

```sql
SELECT "createdAt", details->>'appRequestId' AS app_id, details->>'targetUserId' AS actor_id
FROM "AuditLog"
WHERE event = 'APP_COLLABORATOR_REMOVED' AND details->>'github' = 'failed'
ORDER BY "createdAt" DESC;
```

## Dependabot

Admin Apps flags repositories missing a confirmed result for either setting. Open the app to see the last checks for alerts and security updates. Owners can see the same results under Code repository. Checks are snapshots taken during setup. A missing result on older apps means coverage is unknown. Confirm pending settings in GitHub and check GitHub App permissions. Repository readiness is independent of these checks.
