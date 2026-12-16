import type { DependencyReview, ReviewResults } from "./results";

type Source = NonNullable<ReviewResults["source"]>;

// Exclude scan timestamps and commit IDs so unrelated changes don't restart reminders.
export function alertKey(a: DependencyReview["alerts"][number]) {
  return JSON.stringify(["dependency", a.number, a.package, a.advisory, a.manifest, a.severity.toLowerCase()]);
}

export function sourceKey(f: Source["findings"][number], deployed: boolean) {
  // Preserve old keys only for evidence saved before occurrence tracking.
  const location = f.occurrence || f.fingerprint ? [f.fingerprint ?? f.line, f.occurrence] : f.line;
  return JSON.stringify([deployed ? "deployment" : "main", f.rule, f.file, location, f.severity.toLowerCase()]);
}

export function checkKey(c: ReviewResults["checks"][number]) {
  return JSON.stringify(["check", c.rule, c.component, [...(c.failedControls ?? [])].sort()]);
}

export function filterFindings(results: ReviewResults, keep: (key: string) => boolean): ReviewResults {
  const { dependency, source, deployedSource, checks } = results;
  return {
    ...results,
    dependency: dependency && { ...dependency, alerts: dependency.alerts.filter(a => keep(alertKey(a))) },
    source: source && { ...source, findings: source.findings.filter(f => keep(sourceKey(f, !source.mainRevision))) },
    deployedSource: deployedSource && { ...deployedSource, findings: deployedSource.findings.filter(f => keep(sourceKey(f, true))) },
    checks: checks.filter(c => c.outcome !== "finding" || keep(checkKey(c))),
  };
}

export const reviewedFields = {
  userId: true,
  reviewedFindings: { select: { ownerId: true, repository: true, findingKey: true } },
} as const;

export function reviewedKeys(app: {
  userId: string;
  repositoryUrl: string | null;
  reviewedFindings: { ownerId: string; repository: string; findingKey: string }[];
}) {
  const repository = app.repositoryUrl?.toLowerCase();
  return (app.reviewedFindings ?? []).filter(r => r.ownerId === app.userId && r.repository === repository)
    .map(r => r.findingKey);
}

export type FindingControls = {
  reviewed: string[];
  setReviewed?: (key: string, reviewed: boolean) => Promise<boolean>;
};
