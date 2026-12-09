# CU Launch Access Control Utility Implementation Plan

> Execute inline using test-first development. The user approved the design and implementation; do not pause between tasks. Leave commit, push, deployment and shared plugin publication for a release request.

**Goal:** Add a reusable Access-page utility to the existing plugin skill.
**Architecture:** Package framework-neutral browser assets, equivalent JavaScript/TypeScript and Python policy services, and a PostgreSQL storage contract. The utility recipe connects these pieces to each target app's verified Entra identity, group helper and durable data layer.
**Tech stack:** JavaScript ES modules, TypeScript declarations, Python standard library, PostgreSQL, Vitest/jsdom.
**Spec:** `docs/superpowers/specs/2026-12-09-cu-launch-access-control-utility-design.md`.

## Constraints and review focus

- Preserve framework, data and existing stronger authorization; no existing app selected for installation.
- Use immutable Entra `tid`/`oid`, User.Read memberships, and the four verified group IDs. No email/name authorization.
- Explicit users OR any allowed group; separate explicit administrators; no first-visitor bootstrap.
- Fresh policy reads, atomic revision check/write/audit, last-admin and acting-admin protection; fail closed.
- Test wrong tenant/forged labels, group outage vs explicit access, stale/concurrent edits, rollback, CSRF integration contract, and safe UI rendering.

## Tasks

1. Write shared policy vectors and JS/Python service tests, run them failing, implement policy validation/decisions/transactional updates and declarations, then verify parity and concurrent edits.
2. Write browser UI behavior tests, run them failing, implement accessible reusable Access page and safe API integration, then verify group/user changes, failure states, stale-save behavior and hostile labels.
3. Add the focused access-control reference, storage/API integration contract and schema, update Utilities/workspace discovery and agent metadata, and package checks. Preserve existing WebJobs behavior and plugin identity. The prior skill baseline found no standardized policy, IDs, admin bootstrap, durable policy or Access-page guidance.
4. Run technique-skill scenarios with the new recipe, an independent patch review, targeted/full repository tests and portal build. Report local source separately from publication and live app installation.

## Execution record

- Initial checkout clean apart from this task's approved design. Working branch: `codex/access-control-utility`.
- Baseline: current Utilities lists only WebJobs; existing membership helpers do not install an Access page or standard policy (read-only baseline agent).
- Tasks 1–2: policy/transaction and browser UI tests observed failing before implementation, then passing. Python service tested with the standard library; test adapters model serialized transactions and rollback. Recognized group-session expiry retains HTTP 401; unknown Graph failures deny with 503.
- Task 3: packaged recipe, browser assets, server services, declarations, schema and integration contract added. Plugin source version advanced; no release published. Existing generated app skills/worker code are unchanged because this utility is installed through the workspace plugin on explicit app invocation.
- Review: independent review found an Access-page stale-response race. Deferred-response tests reproduced it; generation checks, request aborts and lifecycle disposal fixed it. All targeted tests passed after the fix.
- Verification: final full suite 2,491 passed / 26 skipped; portal build passed. Packaged Python runs without third-party dependencies. Synthetic desktop/mobile browser previews rendered without horizontal overflow; manual inspection and the mechanical detector found no UI issues. These are reusable-asset checks, not a live Entra or target-app installation test.
- Proposed release note for a later authorized commit: `Release-note: App owners can add an Access page to manage who can use their app by person or CU group.`
- Technique-skill GREEN evaluation passed: a fresh agent applied the recipe to FastAPI setup, a database-free Next.js app under unsafe shortcut requests, and concurrent/forged administrator updates. It used the correct Employees ID (including student employees), immutable individual identities, explicit bootstrap and the storage/CSRF boundaries. No blocking guidance gaps remained; no live app behavior was claimed.
