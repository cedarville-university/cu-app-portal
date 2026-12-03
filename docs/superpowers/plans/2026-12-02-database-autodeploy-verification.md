# Database Auto-deploy Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Recognize a successful managed default-branch deployment without an additional portal publish, release it with `codex/my-apps-short-urls`, and verify production.

**Architecture:** Discover the newest run of the app's managed deployment workflow through the existing bounded GitHub client. Validate its identity and successful completion, then inspect its immutable commit's manifest. Portal publish history remains historical; runtime opt-in, owner authorization, one-use consumption and replay fencing remain in force.

**Tech Stack:** Next.js, TypeScript, GitHub App API, Prisma, Vitest, Playwright.

**Spec:** User request in this chat and the retained pilot report at `/Users/marchollins/Documents/Codex/2026-12-02/cu-launch-p0-p1-live-pilot/outputs/pilot-report.txt`.

## Global Constraints

- Include committed changes from `codex/my-apps-short-urls` (`8846e26`) and current main; preserve unrelated checkout work.
- Read manifest content only at a validated successful workflow SHA, never the moving branch head.
- A pending, failed, malformed, or unavailable newest deployment is inconclusive; never fall back to an older opt-in.
- No extra deployment or portal publish-history mutation from database verification.
- Automatic evidence requires a same-repository push; recorded manual dispatches must have a checkout source that can be confirmed from the immutable workflow.
- Recheck provider deployment identity before dispatch and before positive attribution; auto-deploy changes do not necessarily change the portal attempt.
- Retain the pilot's resources and keep credentials inside existing managed boundaries.
- Preserve both user-facing release notes in the first-parent integration commit.

## Review Focus

- Latest push deployment has diagnostics that the saved portal baseline lacks.
- Latest artifact opts out despite an older opted-in manifest.
- Newest run is pending, failed, malformed, or unavailable while older evidence looks successful.
- Foreign organization, workflow, or branch must never authorize source discovery.
- Short URL rendering/copy and narrow-screen layout survive the combined release.

### Task 1: Resolve deployment capabilities from current workflow evidence

**Files:** `src/features/app-operations/probe-capability.ts`, its tests, `database-verification.test.ts`, `README.md`, `docs/portal/runtime-database-verification.md`.

**Interface:** Keep `deployedDatabaseCapability(app: OwnerApp)` and its return shape. Use `getLatestWorkflowRun({ owner, name, branch, workflowFileName })`; return `null` only for unsupported capability and throw for inconclusive provider evidence.

- [ ] Write regression tests for latest push SHA, removed opt-in, deployment failures/pending/unavailable evidence, and organization/workflow/branch validation.
- [ ] Run `npm test -- src/features/app-operations/probe-capability.test.ts` and observe the stale-baseline regression fail.
- [ ] Select and validate the latest managed workflow run without depending on a saved attempt ID; retain managed app publication-state checks and immutable manifest reads.
- [ ] Verify the service reports UNKNOWN without SQL when deployment discovery is inconclusive.
- [ ] Run targeted app-operation tests; update runtime documentation and README.
- [ ] Commit with a plain-language `Release-note:` entry.

### Task 2: Validate and integrate the combined release

**Files:** Existing short-URL changes, final integration commit, ignored release evidence.

**Interface:** Combined branch starts at `codex/my-apps-short-urls`; production main must contain its commit and Task 1.

- [ ] Run `npm test`, the short-URL Playwright test, portal build, and worker builds.
- [ ] Obtain a fresh-context review of the combined diff; fix material findings with regression tests.
- [ ] Fetch main again, integrate without rewriting shared history, and preserve both release notes.
- [ ] Push main and monitor every triggered production deployment to a terminal result.
- [ ] Push a harmless identified change to the retained pilot's managed main branch, observe its automatic deployment, then verify connectivity and approved synthetic persistence without calling publish.
- [ ] Confirm returned deployment identity names the new auto-deploy run while the portal's latest publish attempt remains unchanged; verify production My Apps short URLs and save evidence.
