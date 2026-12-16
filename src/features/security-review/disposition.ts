import { filterFindings } from "./finding-keys";
import { z } from "zod/v3";
import type { SavedSecurityReview } from "./owner-results";
import { hasCompleteSourceCoverage, hasSecurityFindings } from "./results";

const timestamp = z.string().datetime({ offset: true });
export const findingHistorySchema = z.object({
  dependency: timestamp.optional(),
  source: timestamp.optional(),
  deployedSource: timestamp.optional(),
  checks: z.array(z.object({ rule: z.string(), component: z.string(), lastFoundAt: timestamp })).optional(),
});
export type FindingHistory = z.infer<typeof findingHistorySchema>;

type Disposition = {
  state: "REVIEWED" | "NO_REVIEW" | "NO_FINDINGS" | "OPEN" | "AWAITING_VERIFICATION" | "ADDRESSED";
  message: string;
  detail: string;
  verifiedAt: string | null;
};

const nextCheck = {
  dependency: "Dependency findings update after GitHub rechecks the default branch and CU Launch refreshes its alerts.",
  source: "The nightly source scan rechecks changes on main. Check this review again after a complete scan.",
  deployment: "The deployed app needs a new security review. If the fix is already deployed, ask CU Launch support to recheck the running version.",
};

export function securityReviewDisposition(review: SavedSecurityReview | null): Disposition {
  if (!review) return { state: "NO_REVIEW", message: "No security scan results are available for this app yet.",
    detail: "CU Launch needs a saved check before it can report findings or verify a fix.", verifiedAt: null };

  const { results, history = {}, sourceRecheckPending } = review;
  const { dependency, source, checks } = results;
  const deployed = results.deployedSource ?? (source?.mainRevision ? null : source);
  const deploymentIsCurrent = (at?: string | null) => Boolean(at && results.revision &&
    (!review.lastPublishedAt || Date.parse(at) >= Date.parse(review.lastPublishedAt)));
  if (hasSecurityFindings(results)) {
    const steps = [];
    if (dependency?.alerts.length) steps.push(nextCheck.dependency);
    if (source?.mainRevision && source.findings.length) steps.push(nextCheck.source);
    if (deployed?.findings.length || checks.some(c => c.outcome === "finding")) steps.push(nextCheck.deployment);
    // A finding observed on a previous release cannot establish the new release's state.
    if (review.lastPublishedAt && !dependency?.alerts.length && !(source?.mainRevision && source.findings.length)
      && !(deployed?.findings.length && deploymentIsCurrent(deployed.checkedAt))
      && !checks.some(c => c.outcome === "finding" && deploymentIsCurrent(c.checkedAt))) {
      return { state: "AWAITING_VERIFICATION", message: "Waiting for a security recheck",
        detail: "The saved findings are from an earlier deployment. " + nextCheck.deployment, verifiedAt: null };
    }
    return { state: "OPEN", message: dependency?.alerts.length || checks.some(c => c.outcome === "finding")
      ? "We found security issues in your app" : "A security check needs a closer look",
      detail: "A local fix or a merged pull request can still appear in the last saved findings. " + steps.join(" "), verifiedAt: null };
  }

  const pending = new Set<string>();
  const verified: number[] = [];
  function confirm(lastFoundAt: string | undefined, checkedAt: string | null | undefined, next: string) {
    if (!lastFoundAt) return;
    if (checkedAt && Date.parse(checkedAt) > Date.parse(lastFoundAt)) verified.push(Date.parse(checkedAt));
    else pending.add(next);
  }
  confirm(history.dependency, dependency?.checkedAt, nextCheck.dependency);
  const mainCheck = review.verifiedMainSourceAt ?? (source?.mainRevision && hasCompleteSourceCoverage(source) ? source.checkedAt : null);
  confirm(history.source, mainCheck, nextCheck.source);
  const deployedCheck = review.verifiedDeploymentSourceAt ?? (hasCompleteSourceCoverage(deployed) ? deployed?.checkedAt : null);
  confirm(history.deployedSource, deploymentIsCurrent(deployedCheck) ? deployedCheck : null, nextCheck.deployment);
  for (const old of history.checks ?? []) {
    const passing = checks.find(c => c.rule === old.rule && c.component === old.component && c.outcome === "pass");
    confirm(old.lastFoundAt, deploymentIsCurrent(passing?.checkedAt) ? passing?.checkedAt : null, nextCheck.deployment);
  }
  if (sourceRecheckPending || (source && !hasCompleteSourceCoverage(source))) {
    pending.add(source?.mainRevision || sourceRecheckPending ? nextCheck.source : nextCheck.deployment);
  }
  if (pending.size > 0) {
    const hadFindings = Boolean(history.dependency || history.source || history.deployedSource || history.checks?.length);
    return { state: "AWAITING_VERIFICATION", message: hadFindings ? "Waiting for a security recheck" : "A security check needs a closer look",
      detail: [...pending].join(" "), verifiedAt: null };
  }

  if (!verified.length) return { state: "NO_FINDINGS", message: "The completed checks found no issues",
    detail: "This describes the checks that ran. Future scans can find new issues.", verifiedAt: null };
  const verifiedAt = new Date(Math.max(...verified)).toISOString();
  const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" }).format(new Date(verifiedAt));
  const limits = [];
  if (!dependency) limits.push("Dependency alerts have no saved check.");
  if (!source) limits.push("Source code has no saved scan.");
  if (results.healthObservationMissing || checks.some(c => c.outcome === "coverage-gap")) limits.push("Other checks still have gaps in coverage.");
  return { state: "ADDRESSED", message: "All findings have been addressed", verifiedAt,
    detail: [`The last check needed to clear the previously reported findings finished on ${date} ET.`, ...limits,
      "Future scans are likely to find new security issues as your app, its dependencies, and security checks change."].join(" ") };
}

// Retain the evidence for display. A reminder decision is never a passing scan.
export function reviewSummary(review: SavedSecurityReview, reviewed: ReadonlySet<string>) {
  let saved = 0;
  let muted = 0;
  const results = filterFindings(review.results, key => {
    saved++;
    if (!reviewed.has(key)) return true;
    muted++;
    return false;
  });
  const counts = { saved, reviewed: muted, actionable: saved - muted };
  const prior = securityReviewDisposition(review);
  const resolution: Disposition = saved > 0 && saved === muted ? {
    state: "REVIEWED",
    message: "All current findings have been reviewed",
    verifiedAt: null,
    detail: "Email reminders are off for these findings. Scans continue, and you can still see the original results below." +
      (prior.state === "AWAITING_VERIFICATION" ? " " + prior.detail : ""),
  } : securityReviewDisposition({ ...review, results });
  return { resolution, results, counts };
}
