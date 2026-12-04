import { securityUpdate } from "./update-types";
import { z } from "zod/v3";

const text = z.string().min(1).max(4096);
const time = z.string().datetime({ offset: true });
export const advisoryMetadata = { summary: text.optional(), patchedVersion: text.optional() };
const alert = z.object({ number: z.number().int().positive(), package: text, advisory: text, manifest: text, severity: text, ...advisoryMetadata });
const warning = z.object({ file: text, line: z.number().int().positive(), rule: text, severity: text });
const sourceResult = z.object({ checkedAt: time, scannedFiles: z.number().int().nonnegative(), complete: z.boolean(), findings: z.array(warning),
    mainRevision: z.string().regex(/^[0-9a-f]{40}$/).optional(), version: text.optional(), rulesRevision: text.optional(), ruleFiles: z.number().int().positive().optional(),
    skippedFiles: z.number().int().nonnegative().optional(), scanErrors: z.number().int().nonnegative().optional(),
    coverageWarnings: z.array(z.object({ file: text, line: z.number().int().positive(), kind: z.enum(["parse", "timeout", "memory"]) })).max(200).optional() });
export const reviewResults = z.object({
  revision: text.nullable(),
  dependency: z.object({ checkedAt: time, alerts: z.array(alert), updates: z.array(securityUpdate).optional() }).nullable(),
  source: sourceResult.nullable(),
  deployedSource: sourceResult.optional(),
  healthObservationMissing: z.boolean().optional(),
  checks: z.array(z.object({ gapReason: text.nullish(), failedControls: z.array(text).optional(), rule: text, component: text, checkedAt: time.nullable(), outcome: z.enum(["pass", "finding", "coverage-gap"]) })),
});
export type ReviewResults = z.infer<typeof reviewResults>;
export type DependencyReview = NonNullable<ReviewResults["dependency"]>;
export type DependencyObservation = DependencyReview & { lastFindingAt?: string };

export function savedDependencyObservation(saved: { dependency: unknown; lastFindingAt?: Date | null } | null): DependencyObservation | null {
  const parsed = reviewResults.shape.dependency.unwrap().safeParse(saved?.dependency);
  if (!parsed.success) return null;
  return saved?.lastFindingAt ? { ...parsed.data, lastFindingAt: saved.lastFindingAt.toISOString() } : parsed.data;
}

export function isFreshDependencyReview(dependency: DependencyReview | null, now: number) {
  return dependency !== null && now - Date.parse(dependency.checkedAt) < 15 * 60_000;
}

export function hasScanResults(results: ReviewResults) {
  return Boolean(results.deployedSource?.findings.length || results.dependency || (results.source && (results.source.scannedFiles > 0 || results.source.findings.length > 0 || results.source.coverageWarnings?.length))
    || results.checks.some(check => check.outcome !== "coverage-gap" && check.checkedAt));
}

export const checkNames: Record<string, string> = {
  dependency: "Deployed software versions", secret: "Exposed credentials", access: "Access controls",
  data: "Data protection", login: "Sign-in setup", "entra-sign-in": "Cedarville sign-in", "chrome-login": "Sign-in in Chrome",
};

export function hasSecurityFindings(results: ReviewResults) {
  return Boolean(results.dependency?.alerts.length || results.source?.findings.length
    || results.deployedSource?.findings.length || results.checks.some(check => check.outcome === "finding"));
}

export function hasCompleteSourceCoverage(source: ReviewResults["source"] | undefined) {
  return Boolean(source?.complete && source.scannedFiles > 0 && !source.skippedFiles && !source.scanErrors && !source.coverageWarnings?.length);
}

export function needsAttention(results: ReviewResults) {
  return hasSecurityFindings(results) || Boolean(results.source?.coverageWarnings?.length || results.deployedSource?.coverageWarnings?.length);
}

export function fixInstructions(appName: string, repositoryUrl: string, results: ReviewResults, prepareFixes = true) {
  const lines = [
    `Please review the security findings CU Launch reported for ${appName} (${repositoryUrl}).`,
    prepareFixes
      ? "Verify the project’s Git remote matches this repository before editing. Compare the findings listed below with the current code. Prepare fixes for these findings on a separate local branch and preserve my existing work."
      : "Check the findings below against the current code in the matching repository. Keep this review read-only.",
  ];
  if (results.revision) lines.push(`The reviewed deployment was ${results.revision}.`);
  if (results.source?.mainRevision) lines.push(`The nightly source scan checked main at ${results.source.mainRevision}. Confirm which version is deployed before treating a source warning as live.`);
  if (results.dependency?.alerts.length) {
    const advisories = new Set(results.dependency.alerts.map(a => `${a.severity} · ${a.package} · ${a.advisory} · ${a.manifest}`));
    lines.push("Review these dependency alerts, prioritizing critical and high severity. Use the project’s dependency files, such as requirements.txt for Python.",
      prepareFixes
        ? "Update affected dependencies to compatible patched versions and update the lockfile only if the project uses one. Verify the installed versions, including transitive dependencies, in a clean environment."
        : "Identify the affected versions and recommend compatible patched versions.",
      ...advisories);
  }
  if (results.source?.coverageWarnings?.length) {
    lines.push("The source scan had incomplete coverage because Semgrep could not fully check these areas. Inspect them manually and run relevant checks before claiming the app is secure.",
      ...results.source.coverageWarnings.map(w => w.file + " line " + w.line));
  }
  if (results.source?.findings.length) {
    lines.push(prepareFixes
      ? "Inspect these source warnings in context. Fix confirmed unsafe behavior and explain any warning already covered by existing protections."
      : "Inspect these source warnings in context. Explain which need a fix and which are already covered by existing protections.",
      ...results.source.findings.map(f => `${f.rule} · ${f.file} line ${f.line}`));
  }
  if (results.deployedSource?.findings.length) {
    lines.push(`The last reviewed deployment at ${results.revision} also had these source warnings. Check their status in the deployed version.`,
      ...results.deployedSource.findings.map(f => `${f.rule} · ${f.file} line ${f.line}`));
  }
  for (const check of results.checks.filter(c => c.outcome === "finding")) {
    lines.push(`Review the reported ${checkNames[check.rule] ?? check.rule} issue for ${check.component}.`);
  }
  lines.push(prepareFixes
    ? "Run relevant tests and available security checks. Run the project’s build if it defines one. For a Python app without a build, check that the app imports or starts in its clean environment. Tell me what changed, what you verified and what still needs attention. Explain whether a default-branch push or merge can automatically publish the app. Stop for my review before committing, pushing, merging or publishing."
    : "Summarize what you checked, what needs attention and any gaps. Get my approval before editing files, committing or pushing changes, merging updates, or publishing.");
  return lines.join("\n\n");
}
