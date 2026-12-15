import { filterFindings, type FindingControls } from "./finding-keys";
import React from "react";
import { securityReviewDisposition } from "./disposition";
import type { SavedSecurityReview } from "./owner-results";
import { UpdateReview, type UpdateControls } from "./update-review";
import { CopyFixInstructions } from "./copy-instructions";
import { ReviewFindings } from "./review-findings";
import { ReviewFreshness } from "./review-freshness";
import { fixInstructions, hasSecurityFindings } from "./results";

function codexHref(prompt: string) {
  return `codex://threads/new?${new URLSearchParams({ prompt })}`;
}

const mergeReviewedHead = [
  "Immediately before each approved merge, recheck the open PR, its base and head SHA, and the required checks for that exact head.",
  "Use a merge operation that requires the reviewed SHA, such as gh pr merge --match-head-commit <reviewed SHA>.",
  "If the head or base has changed, review the new diff, rerun checks and get fresh approval.",
  "Leave the PR open if the merge cannot enforce that SHA or any required check is pending, failed or unavailable.",
].join(" ");

function DependabotHandoff({ appName, repository, savedRead }: { appName: string; repository: string; savedRead?: string }) {
  const prompt = [
    savedRead,
    `Handle all open Dependabot pull requests for ${appName} in ${repository} together. Read every page of open GitHub pull requests in this repository. Include version updates and security updates, even those missing from CU Launch. Report any pages you could not read. Only report that none are open after checking the last page.`,
    "Verify each PR’s Dependabot author, repository, target branch, base and head SHAs, diff and checks. Before local work, verify the project’s Git remote and use a separate clean worktree. Group compatible updates by target branch. Reconcile overlapping changes using the project’s dependency files and package manager. Verify resolved versions, including transitive dependencies. Account for every PR and alert. Leave conflicting or unverified fixes open.",
    "Test the combined result on the current base using the project’s tests and any applicable build or startup check. Report failures and gaps. Present the exact merge and cleanup plan, including each PR and its reviewed head SHA. Explain whether a push or merge could automatically publish the app. Get my approval before committing, pushing, opening, merging or closing PRs, or publishing. If you create a combined PR, review its final head and checks before asking me to approve its merge.",
    mergeReviewedHead,
    "Respect branch protections and verify the merged result on each target branch. Before closing a superseded PR, re-read its current head and confirm every change is covered by the merged code and resolved dependency versions. Link the merged fix when closing it. Leave newly changed, uncovered or blocked PRs open. Only remove clean temporary worktrees and branches created for this task after verifying their work is safely merged.",
    "Refresh GitHub and give me one final summary of merged fixes, closed PRs, completed cleanup and anything still open. Distinguish alerts still awaiting GitHub rechecking from confirmed resolutions.",
    savedRead && "Read the saved CU Launch review again. Report its resolution message and what still needs verification.",
  ].filter(Boolean).join("\n\n");
  return <>
    <h4>Handle all updates together</h4>
    <p>Codex can test the updates together and show you which ones are ready to merge. You approve changes to GitHub. A merge can automatically publish your app.</p>
    <a className="btn btn--primary-solid" href={codexHref(prompt)}>Open in Codex</a>
    <CopyFixInstructions confirmed={false} instructions={prompt} label="update instructions" secondary />
  </>;
}

export function SecurityReviewPanel({ appName, repository, review, controls, showDate = true, findingControls, ownerAppId }: {
  controls?: UpdateControls;
  showDate?: boolean;
  ownerAppId?: string;
  findingControls?: FindingControls;
  appName: string; repository: string | null; review: SavedSecurityReview | null;
}) {
  const savedRead = ownerAppId
    ? `Use CU Launch’s get_app_security_review to read the saved security findings for ${appName} (app ID ${ownerAppId}). Follow nextCursor through the last page. Exclude findings marked reviewed from suggested fixes. If the tool is unavailable, use the findings I supplied or ask me to copy them from App details → Security review.`
    : undefined;
  const reviewLink = savedRead && <a className="btn btn--secondary" href={codexHref(
    `${savedRead} Tell me the saved resolution message, when the checks ran, what needs attention first, and what they could have missed. If no review is saved, say so. Keep this review read-only. Get my approval before editing files, committing or pushing changes, merging updates, or publishing.`
  )}>Review in Codex</a>;
  if (!review || !repository) {
    const resolution = securityReviewDisposition(null);
    return <div className="card"><p>{resolution.message}</p><p>{resolution.detail}</p>{reviewLink}</div>;
  }
  const reviewed = new Set(findingControls?.reviewed);
  const results = filterFindings(review.results, key => !reviewed.has(key));
  // A dismissal is a reminder decision, never evidence of a passing rescan.
  const allReviewed = hasSecurityFindings(review.results) && !hasSecurityFindings(results);
  const resolution = allReviewed ? {
    state: "REVIEWED",
    message: "All current findings have been reviewed",
    detail: "Email reminders are off for these findings. Scans continue, and you can still see the original results below.",
  } : securityReviewDisposition({ ...review, results });
  const alerts = results.dependency?.alerts ?? [];
  const updates = (results.dependency?.updates ?? []).filter(u => alerts.some(a => u.alerts.includes(a.number)));
  const covered = new Set(updates.flatMap(u => u.alerts));
  const remaining = { ...results, dependency: results.dependency && { ...results.dependency, alerts: alerts.filter(a => !covered.has(a.number)) } };
  const prepareFixes = resolution.state === "OPEN" && Boolean(remaining.dependency?.alerts.length || remaining.checks.some(c => c.outcome === "finding"));
  const partial = results.source?.complete === false;
  return <div className="security-review">
    {showDate && <ReviewFreshness asOf={Date.now()} scanCheckedAt={review.scanCheckedAt ?? results.source?.checkedAt} />}
    <section className="card">
      <div aria-live="polite" aria-atomic="true">
        <h3>{resolution.message}</h3>
        <p>{resolution.detail}</p>
      </div>
      {partial && <p>Some files could not be checked.</p>}
      {reviewLink}
      {updates.length > 0 ? <>
        <DependabotHandoff appName={appName} repository={repository} savedRead={savedRead} />
        <details>
          <summary>Review individual security updates ({updates.length})</summary>
          {updates.map(update => <UpdateReview key={update.number + update.head} appName={appName} repository={repository} update={update} alerts={alerts} {...controls} />)}
        </details>
      </> : alerts.length > 0 && <details>
        <summary>Check for other Dependabot updates</summary>
        <DependabotHandoff appName={appName} repository={repository} savedRead={savedRead} />
      </details>}
      {hasSecurityFindings(remaining) ? <>
        <p>{updates.length ? "Some findings still need a closer look. Codex can help you with those separately." : alerts.length ? "Some software in your app’s project has known security issues. Ask Codex to check which updates your app needs." :
          "Ask Codex to check the findings against your app’s code."}</p>
        {results.dependency?.updates?.length === 0 && alerts.length > 0 && <p>Dependabot hasn’t linked an open update to these findings yet.</p>}
        <h4>{updates.length ? "Findings that need your help" : prepareFixes ? "How to fix this" : "How to review this"}</h4>
        <p>Paste the instructions into the <strong>{appName}</strong> project in Codex. {prepareFixes
          ? "Codex can prepare and test fixes locally. You decide whether to apply them."
          : "Codex can check the warnings against the code and explain which ones need a fix."}</p>
        <CopyFixInstructions confirmed={prepareFixes} instructions={[
          savedRead, fixInstructions(appName, repository, remaining, prepareFixes), prepareFixes && mergeReviewedHead,
        ].filter(Boolean).join("\n\n")} />
      </> : null}
    </section>
    <ReviewFindings controls={findingControls} results={review.results} repository={repository} />
  </div>;
}
