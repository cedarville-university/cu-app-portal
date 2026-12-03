import { findingHistorySchema, type FindingHistory } from "./disposition";
import { hasCompleteSourceCoverage, hasScanResults, reviewResults, type DependencyObservation, type ReviewResults } from "./results";

type PilotReview = { checkedAt: Date; repositoryUrl: string; results: unknown; findingHistory?: unknown };
type NightlyReview = { successfulSha: string | null; source: unknown; lastFindingAt?: Date | null;
  lastError?: string | null; targetSha?: string | null; lease?: string | null };
export type SavedSecurityReview = { checkedAt: Date; results: ReviewResults; history?: FindingHistory; scanCheckedAt?: string;
  sourceRecheckPending?: boolean; lastPublishedAt?: string; verifiedMainSourceAt?: string; verifiedDeploymentSourceAt?: string };
type OwnerReview = SavedSecurityReview & { dependencyEvidence: "saved_scan" | "cached_github" | null };
type Source = NonNullable<ReviewResults["source"]>;

function latest(...dates: Array<string | undefined>) {
  let newest: string | undefined;
  for (const date of dates) {
    if (date && (!newest || Date.parse(date) > Date.parse(newest))) newest = date;
  }
  return newest;
}

export function withDependencyReview(review: SavedSecurityReview | null, dependency: DependencyObservation | null): OwnerReview | null {
  const saved = review?.results.dependency;
  const lastFound = latest(review?.history?.dependency, dependency?.lastFindingAt,
    saved?.alerts.length ? saved.checkedAt : undefined, dependency?.alerts.length ? dependency.checkedAt : undefined);
  const history = lastFound ? { ...review?.history, dependency: lastFound } : review?.history;
  if (!dependency || (saved && Date.parse(saved.checkedAt) > Date.parse(dependency.checkedAt))) {
    return review && { ...review, history, dependencyEvidence: saved ? "saved_scan" : null };
  }
  return {
    ...review,
    history,
    dependencyEvidence: "cached_github",
    checkedAt: new Date(Math.max(review?.checkedAt.getTime() ?? 0, Date.parse(dependency.checkedAt))),
    results: { ...(review?.results ?? { revision: null, source: null, checks: [] }), dependency },
  };
}

// Callers establish that both scans checked the same commit.
function rechecksSource(rerun: Source, prior: Source) {
  return hasCompleteSourceCoverage(rerun) && rerun.scannedFiles >= prior.scannedFiles &&
    Boolean(rerun.rulesRevision && rerun.ruleFiles) &&
    rerun.rulesRevision === prior.rulesRevision && rerun.ruleFiles === prior.ruleFiles &&
    Date.parse(rerun.checkedAt) > Date.parse(prior.checkedAt);
}

function addNightlySource(results: ReviewResults, source: Source) {
  const previous = results.source;
  // A pilot scan is bound to the reviewed deployment. A nightly scan carries its own revision.
  const previousRevision = previous?.mainRevision ?? results.revision;
  if (previous?.findings.length && results.revision && previousRevision === results.revision &&
      (source.mainRevision !== results.revision || !source.complete)) {
    results.deployedSource = previous;
  }
  results.source = source;
}

export function ownerSecurityReview(repository: string | null, pilot: PilotReview | null, nightly: NightlyReview | null,
  context: { dependencyLastFindingAt?: string; lastPublishedAt?: Date | null } = {}): SavedSecurityReview | null {
  if (!repository) return null;
  const matching = pilot?.repositoryUrl.toLowerCase() === repository.toLowerCase() ? pilot : null;
  const parsed = reviewResults.safeParse(matching?.results);
  const results: ReviewResults = parsed.success ? parsed.data : { revision: null, source: null, dependency: null, checks: [] };
  const storedHistory = findingHistorySchema.safeParse(matching?.findingHistory);
  const history: FindingHistory = storedHistory.success ? storedHistory.data : {};
  history.dependency = latest(history.dependency, context.dependencyLastFindingAt,
    results.dependency?.alerts.length ? results.dependency.checkedAt : undefined);
  let deploymentReceipt = results.deployedSource ?? (results.revision &&
    (!results.source?.mainRevision || results.source.mainRevision === results.revision) ? results.source : null);
  history.deployedSource = latest(history.deployedSource, deploymentReceipt?.findings.length ? deploymentReceipt.checkedAt : undefined);
  history.source = nightly?.lastFindingAt?.toISOString();
  let checkedAt = parsed.success && matching ? matching.checkedAt : new Date(0);
  const source = reviewResults.shape.source.unwrap().safeParse(nightly?.source);
  const main = source.success && nightly?.successfulSha && source.data.mainRevision === nightly.successfulSha ? source.data : null;
  let verifiedMainSourceAt: string | undefined;
  if (main) {
    const sameRevision = main.mainRevision === results.revision;
    if (main.findings.length) {
      history.source = latest(history.source, main.checkedAt);
      if (sameRevision && deploymentReceipt && !deploymentReceipt.findings.length && rechecksSource(deploymentReceipt, main)) {
        verifiedMainSourceAt = deploymentReceipt.checkedAt;
      }
    } else if (hasCompleteSourceCoverage(main)) {
      verifiedMainSourceAt = main.checkedAt;
    }
    if (sameRevision && deploymentReceipt?.findings.length && rechecksSource(main, deploymentReceipt) &&
        (!context.lastPublishedAt || Date.parse(deploymentReceipt.checkedAt) >= context.lastPublishedAt.getTime())) {
      deploymentReceipt = main;
    }
    if (!results.source || !sameRevision || Date.parse(main.checkedAt) > Date.parse(results.source.checkedAt) ||
        (main.findings.length > 0 && !verifiedMainSourceAt)) {
      addNightlySource(results, main);
    }
    checkedAt = new Date(Math.max(checkedAt.getTime(), Date.parse(main.checkedAt)));
  }
  const partialData = nightly?.source && typeof nightly.source === "object" && "partialScan" in nightly.source
    ? nightly.source.partialScan : null;
  const partial = reviewResults.shape.source.unwrap().safeParse(partialData);
  if (partial.success && partial.data.mainRevision && !partial.data.complete && partial.data.coverageWarnings?.length &&
      (!main || Date.parse(partial.data.checkedAt) >= Date.parse(main.checkedAt))) {
    if (partial.data.findings.length) history.source = latest(history.source, partial.data.checkedAt);
    addNightlySource(results, partial.data);
    checkedAt = new Date(Math.max(checkedAt.getTime(), Date.parse(partial.data.checkedAt)));
  }
  // Keep the deployed-version recheck even when main also has a more recent clean scan.
  if (history.deployedSource && deploymentReceipt) {
    results.deployedSource = deploymentReceipt !== results.source ? deploymentReceipt : undefined;
  }
  const lastFound = latest(history.dependency, history.source, history.deployedSource, ...(history.checks ?? []).map(c => c.lastFoundAt));
  if (!hasScanResults(results) && !lastFound) return null;
  return { checkedAt: new Date(Math.max(checkedAt.getTime(), lastFound ? Date.parse(lastFound) : 0)), results, history,
    scanCheckedAt: results.source?.checkedAt ?? (parsed.success ? matching?.checkedAt.toISOString() : undefined),
    verifiedMainSourceAt,
    verifiedDeploymentSourceAt: deploymentReceipt && !deploymentReceipt.findings.length && hasCompleteSourceCoverage(deploymentReceipt)
      ? deploymentReceipt.checkedAt : undefined,
    sourceRecheckPending: Boolean(nightly?.lastError || (nightly?.lease && nightly.targetSha !== nightly.successfulSha)),
    lastPublishedAt: context.lastPublishedAt?.toISOString() };
}
