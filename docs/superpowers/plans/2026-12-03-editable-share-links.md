# Editable Share Links Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan in the current session.

**Goal:** Owners and admins can replace an app's share link after acknowledging that the old link will break.

**Architecture:** Update the existing alias row atomically; retain one alias per app. A compare-and-set condition prevents a stale form from replacing a newer alias. Existing unique constraints preserve collision safety without a migration. Extend the existing Share link panel with an inline edit form, warning, acknowledgement and cancel action. Revalidate App Details and My Apps after saving.

**Tech Stack:** Next.js server actions, React, Prisma/PostgreSQL, Vitest and Playwright.

**Spec:** The user's request in this chat: let owners/admins change share links, do not keep old aliases, and warn that anyone using the old link will lose access through that link.

## Global Constraints

- Only owners/admins may create or change aliases; collaborators can copy.
- Keep current alias normalization, published-browser-app eligibility and collision handling.
- Replace the alias itself; do not add redirects or reservations for replaced aliases.
- Keep app IDs, infrastructure, display names and app resources unchanged.
- Keep existing reservations for deleted apps; this task changes alias replacement only.
- Local implementation and commit only; no production deployment is requested in this turn.

## Review Focus

- Stale forms must not replace a link changed in another session.
- A collision must leave the current alias intact.
- Missing warning acknowledgement must not change a link.
- Saving an unchanged alias must be harmless and need no acknowledgement.
- The old alias must return 404, the new alias must resolve, and My Apps must use the replacement.

### Task 1: Replace aliases safely

**Files:** `src/features/launch-links/actions.ts`, `actions.test.ts`, `src/lib/audit.ts`.

- [x] Add failing tests for owner/admin replacement, acknowledgement, stale edits, collisions and unchanged aliases.
- [x] Extend the existing action using `currentAlias` and `confirmChange` form fields; use conditional `updateMany` and the existing uniqueness constraint.
- [x] Audit `APP_LAUNCH_ALIAS_CHANGED` with old/new aliases and revalidate both affected pages.
- [x] Run focused action tests and confirm they pass.

### Task 2: Add the warning and verify the complete flow

**Files:** `src/features/launch-links/share-link-panel.tsx`, `share-link-panel.test.tsx`, `e2e/launch-links.spec.ts`, `docs/portal/launch-links.md`, `docs/portal/app-display-names.md`.

- [x] Add failing component/browser tests for edit/cancel/warning and replacing an alias.
- [x] Add an inline owner/admin edit form with the current alias, explicit warning, required acknowledgement and save/cancel controls.
- [x] Verify the new link and Copy URL on My Apps, old-link 404, collisions and unchanged app resources against a local database.
- [x] Inspect desktop/mobile screenshots together; fix any defects in one batch and confirm once if needed.
- [x] Update operator docs; run the full suite and production build, obtain a fresh code review, then commit with a release note.

## Execution record

- Using the existing checkout on `codex/editable-share-links`; unrelated `.impeccable/` files are preserved.
- Ruling: replaced aliases are released rather than reserved, as requested. Deleted-app alias reservations remain unchanged.

Validation: the production build passed; 2,397 tests passed with 14 existing skips; the local browser suite passed both tests, including unchanged saves, acknowledgement, collisions, old-link 404, new-link redirects, My Apps clipboard contents and app-resource preservation. Desktop/mobile captures were inspected in one initial and one confirmation batch. Final code review identified two issues; both now have regression tests verified RED→GREEN: acknowledgement only for an actual normalized change, and canonical-prop refresh replacing previous action state. Live edge caches and production rollout were outside this local review; the existing 60-second cache limit is documented.
