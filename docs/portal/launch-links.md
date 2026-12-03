# App share links and Fastly handoff

CU Launch owns the alias-to-app mapping. The public resolver is:

```text
GET or HEAD https://<CU-Launch-host>/launch/{alias}
GET or HEAD https://<CU-Launch-host>/launch/{alias}/{remaining-path}?query
```

It returns an HTTP 302 redirect directly to the managed Azure hostname. The browser displays the Azure URL after arrival. This is a navigation link, not an API/MCP gateway or reverse proxy. Each destination app still enforces its own sign-in and authorization.

## Creating a link

After the app has published successfully, its owner or a CU Launch administrator can claim a link name in **App Details → Overview → Share link**. The form suggests a name from the app's current display name. Existing imported and generated browser apps use the same form. A claim is optional; no names are silently assigned or backfilled. MCP servers retain their canonical MCP endpoints and do not offer browser share links.

Apps with a claimed alias also show their full short URL and a **Copy URL** button on **My Apps**, below the published address. Owners and collaborators can copy the link there. The URL uses the same configured prefix as App Details; apps without an alias do not show these controls. If clipboard access is unavailable, the visible URL is selected for manual copying.

Aliases are 1–63 ASCII letters/numbers with single hyphens separating words. Input is trimmed and converted to lowercase. Collisions display an error so the owner can choose a different name. Each app gets one current alias, independent of its display name, repository name, and Azure resource name. Collaborators can copy a link but cannot claim or replace one.

### Changing a link

Owners and administrators can choose **Change share link** in the same panel. The edit form warns that changing the link will break the old link and requires acknowledgement before **Save share link**. Cancel leaves the current link unchanged. The updated URL appears immediately in App Details and on My Apps, including their copy buttons.

Saving replaces the alias row's primary key in one statement. The old alias is removed, with no redirect or reservation, and becomes available for another claim. Until it is claimed again, requests to the old alias return 404 after any cached redirect expires (up to 60 seconds). Previously shared URLs can therefore stop working or eventually refer to another app. A collision leaves the existing alias intact; stale forms must refresh rather than overwrite a newer alias. `APP_LAUNCH_ALIAS_CHANGED` records the old/new aliases and actor using the existing audit logger. No schema migration, worker update or Fastly change is needed.

`AppLaunchAlias.alias` is the database primary key, with a unique nullable `appRequestId`. Deleting an app sets the reference to null and retains its current alias reservation. This keeps deleted apps' links from being reassigned to a different app; aliases explicitly replaced before deletion are released as described above. Deleting only the Azure deployment also disables resolution through its `DELETED` state. A later failed publish or in-progress redeployment does not disable a previously published app's link. No availability probe runs on the redirect path.

## Resolver behavior

- No portal session, listing opt-in, or portal sign-in is required. Knowledge of an alias is not app access authorization.
- Destinations use only the stored, validated Azure default hostname, falling back to the managed Azure app name. Request-provided targets and arbitrary stored publish URLs are never used.
- Remaining path segments and the original query string are preserved. The `/launch/{alias}` prefix is removed. Unsafe path segments containing slash, backslash, dot traversal, or control characters are rejected. Normal Next.js trailing-slash canonicalization still applies.
- GET and HEAD return `302` with `Cache-Control: public, max-age=0, s-maxage=60, must-revalidate`. Browsers revalidate; a CDN can cache for up to 60 seconds. A deleted/changed destination can therefore remain cached for that interval.
- Unknown or invalid aliases and unavailable/unpublished destinations return a generic `404`. A removed portal app's reserved alias returns `410`. Database failures return `503` with `Retry-After: 60`. All error pages use `Cache-Control: no-store` and omit app metadata.
- Responses set `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`. Methods other than GET/HEAD are unsupported.

## Fastly contract (IT request #31260236, requested implementer Nat Biggs)

Configure only the `www.cedarville.edu` host and `/launch/` path prefix. Redirect:

```text
https://www.cedarville.edu/launch/room-reservations/reports?term=fall
    → https://<CU-Launch-host>/launch/room-reservations/reports?term=fall
    → https://<managed-app>.azurewebsites.net/reports?term=fall
```

Use the real production CU Launch origin in place of `<CU-Launch-host>`; no separate resolver hostname is needed. The path on CU Launch is also `/launch/`. Preserve the alias, remaining encoded path, and query string. Use a temporary redirect with explicit short caching. The rule must leave unrelated website paths untouched, must not redirect back to `www`, and must not require per-app Fastly entries. There is no Fastly credential or configuration change in this repository.

Keep the shared-cache key sensitive to the complete path and query. Do not cache the error responses or override their cache headers. Unknown aliases should reach CU Launch and display its generic unavailable page. App sign-in callbacks and regular application traffic go directly to Azure and are outside this rule.

## Rollout

1. Apply the additive migration `20261202150000_add_app_launch_alias` to the target portal database before deploying this portal build. Use the normal database migration procedure; the portal deployment workflow does not apply migrations automatically. Existing workers and app records do not need modification.
2. Deploy the portal with `LAUNCH_SHARE_BASE_URL` unset/blank. Ensure `PORTAL_APP_URL` is the production portal origin. Aliases and direct portal share links work before Fastly changes are activated.
3. Create an alias for a published browser app and verify the direct resolver, its headers, app sign-in, an unknown alias, and a deep link. Use a real app that supports the chosen deep path.
4. Nat enables and verifies the Fastly prefix rule using that same alias. Confirm other `www` paths are unaffected and query strings survive both redirects.
5. Set the portal runtime setting `LAUNCH_SHARE_BASE_URL=https://www.cedarville.edu/launch` and restart the portal. This changes the link offered by the copy button; it does not change aliases or the public resolver. It never becomes the resolver's destination, so it cannot create a loop.

The optional prefix must be an HTTPS URL without credentials, query, or fragment. HTTP localhost/127.0.0.1 is allowed for local development. If the setting is blank, the server uses the configured portal origin; with no configured origin, the browser supplies its current origin when displaying/copying the relative link.

Example checks (replace the example host and alias):

```bash
curl -sS -I 'https://<CU-Launch-host>/launch/room-reservations'
curl -sS -I 'https://<CU-Launch-host>/launch/room-reservations/reports?term=fall'
curl -sS -I 'https://www.cedarville.edu/launch/room-reservations'
curl -sS -I 'https://<CU-Launch-host>/launch/not-a-real-alias'
```

Do not use `-L` when inspecting each redirect's `Location` header. The first two should return 302 to the app's Azure host; the third should return the Fastly redirect to CU Launch; the last should return 404 with no-store.

For rollback, unset `LAUNCH_SHARE_BASE_URL` and restart to offer direct portal links again. Disabling the Fastly rule would break already-shared `www` links, so coordinate that independently. The additive table can remain; removing it would lose alias reservations.

## Local verification

```bash
npm run db:up
npm run prisma:migrate:deploy
npm run prisma:generate
npm test -- src/features/launch-links src/app/launch/route.test.ts 'src/app/download/[requestId]/page.test.tsx'
PORTAL_APP_URL=http://127.0.0.1:3000 LAUNCH_SHARE_BASE_URL= npm run test:e2e -- e2e/launch-links.spec.ts
npm run build
```

The browser test uses only local PostgreSQL fixture records, claims an alias through App Details, checks the real anonymous HTTP redirect, and verifies that deletion retains the reservation. It does not follow redirects to Azure or change Fastly.
