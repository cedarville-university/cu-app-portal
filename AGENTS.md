# AGENTS.md

This file orients future coding agents working in this repository.

## Project

This repository is the Cedarville App Portal.

Current scope of the implemented phase:

- Next.js + TypeScript portal
- Cedarville/Entra-oriented auth wiring
- protected `/create` and app-details flows
- template-backed app generation
- template seeding
- local docs and Playwright coverage

See [the lifecycle rollout guide](docs/portal/lifecycle-rollout.md) for the current workflow and regression coverage.

## Read First

Before making substantial changes, read:

- [README.md](/Users/marchollins/projects/cu-app-portal/README.md)
- [docs/portal/setup.md](/Users/marchollins/projects/cu-app-portal/docs/portal/setup.md)
- [docs/portal/template-authoring.md](/Users/marchollins/projects/cu-app-portal/docs/portal/template-authoring.md)
- [docs/portal/handoff-2026-04-23.md](/Users/marchollins/projects/cu-app-portal/docs/portal/handoff-2026-04-23.md)
- [docs/superpowers/specs/2026-04-22-portal-v1-design.md](/Users/marchollins/projects/cu-app-portal/docs/superpowers/specs/2026-04-22-portal-v1-design.md)
- [docs/superpowers/plans/2026-04-22-portal-v1-implementation.md](/Users/marchollins/projects/cu-app-portal/docs/superpowers/plans/2026-04-22-portal-v1-implementation.md)

## Local Dev Flow

Normal local startup:

```bash
npm install
npm run db:up
npm run prisma:migrate:deploy
npm run prisma:seed
npm run dev
```

Useful checks:

```bash
npm test
npm run build
```

## Important Repo-Specific Gotchas

### Prisma env loading

`prisma.config.ts` was customized to load `.env` and `.env.local` before Prisma commands run.

This exists because Prisma commands previously failed unless `DATABASE_URL` was passed inline.

### Seed script

`npm run prisma:seed` uses:

```bash
node --env-file=.env --env-file-if-exists=.env.local --import tsx prisma/seed.ts
```

This is intentional. Do not casually switch it back to `tsx prisma/seed.ts` without verifying it still works, because direct `tsx` hit IPC/socket issues in this environment.

### E2E auth bypass

The Playwright flow uses `E2E_AUTH_BYPASS=true` from `playwright.config.ts`.

This bypass:

- short-circuits auth config before Entra env parsing
- allows local e2e runs without Cedarville SSO
- uses a narrow fallback user path in the create flow and app-details page

Treat this as test-only infrastructure, not a production auth approach.

## Key Files

Core flow:

- [src/app/create/actions.ts](/Users/marchollins/projects/cu-app-portal/src/app/create/actions.ts)
- [src/features/generation/build-source-snapshot.ts](/Users/marchollins/projects/cu-app-portal/src/features/generation/build-source-snapshot.ts)
- [src/auth/config.ts](/Users/marchollins/projects/cu-app-portal/src/auth/config.ts)
- [prisma/seed.ts](/Users/marchollins/projects/cu-app-portal/prisma/seed.ts)
- [src/features/templates/catalog.ts](/Users/marchollins/projects/cu-app-portal/src/features/templates/catalog.ts)

## Current Product State

My Apps includes owned and collaborator apps. The Cedarville Apps directory lists shared apps. The plugin lists owned apps and accepts an accessible app ID for direct lookup. The protected `/download/[requestId]` route is App details. Generated and imported source lives in managed GitHub repositories.

Creation, adoption, publishing, repair, health recovery, environment updates, security reviews and owner callback registration use shared services. Keep role checks and durable operation identities consistent across the website, MCP tools and workers. See [plugin operations](docs/portal/codex-workspace-plugin.md) for the catalog and intentional differences.

## Web UI and Plugin Parity

When adding, changing, or removing user-facing functionality in the web UI or the Codex workspace plugin, make the corresponding change on both surfaces in the same work unless the user instructs otherwise. Preserve documented differences unless the task calls for changing them.

Use shared services to keep permissions, validation, and outcomes consistent while letting each surface use its own interaction patterns. Verify affected workflows through both entry points and update the [plugin operations guide](docs/portal/codex-workspace-plugin.md) when the supported capabilities or intentional differences change.

## Working Style Expectations

- Preserve existing user changes; do not revert unrelated work.
- Prefer targeted tests and `npm run build` before claiming success.
- Before pushing changes that trigger a worker deployment, run `npm run preflight:workers` for the affected images. Pass `-- repository-import`, `-- publish`, or `-- mcp-enrollment` to select one.
- If you touch auth, create flow, repository setup, seeding, or e2e config, rerun the relevant checks.
- If you change local setup behavior, update the docs in `README.md` and `docs/portal/`.

## User-facing Release Notes

- For user-visible changes, include one or more single-line `Release-note: <plain-language improvement>` entries in the final commit message. Describe what users can do or what became easier; omit technical implementation details.
- Maintenance-only commits need no release note.
- Deployment reads first-parent history: preserve the notes in squash or merge commit messages when integrating branches.
- Release notes are generated into the ignored `.generated/release-notes.json` outside `src/`; never commit this output. Only the portal npm dev and build commands generate it automatically. Tests use fixed fixture data, and worker builds/tests must not generate portal release notes. Run `npm run release-notes:generate` to refresh it directly. See `docs/portal/release-notes.md`.

## Milestone Commits

Recent commits that matter for orientation:

- `d8cb8f8` setup and template authoring docs
- `24de22c` template seeding and user sync
- `3aff0c9` template rendering primitives
- `8b99139` Prisma env-loading and seed script fix

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
