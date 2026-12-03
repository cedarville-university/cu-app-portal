import { describe, expect, it } from "vitest";
import { securityReviewDisposition } from "./disposition";
import { ownerSecurityReview, withDependencyReview, type SavedSecurityReview } from "./owner-results";
import { savedDependencyObservation, type ReviewResults } from "./results";

const repo = "https://github.com/example/campus";
const found = "2026-11-28T07:00:00.000Z";
const rechecked = "2026-11-30T07:00:00.000Z";
const latest = "2026-12-01T07:00:00.000Z";
const sha = "a".repeat(40);
const next = "b".repeat(40);
const alert = { number: 1, package: "example", severity: "high", advisory: "GHSA-fixture", manifest: "requirements.txt" };
const sourceWarning = { rule: "fixture-rule", severity: "WARNING", file: "main.py", line: 3 };
const cleanDependencies = { checkedAt: rechecked, alerts: [], updates: [] };
const cleanSource = { checkedAt: rechecked, complete: true, scannedFiles: 3, findings: [] };
const empty: ReviewResults = { revision: null, dependency: null, source: null, checks: [] };
const login = { rule: "login", component: "application", lastFoundAt: found };

function review(results: Partial<ReviewResults>, extra: Partial<SavedSecurityReview> = {}): SavedSecurityReview {
  return { checkedAt: new Date(latest), results: { ...empty, ...results }, ...extra };
}
const disposition = securityReviewDisposition;

describe("owner security resolution", () => {
  it("distinguishes a first clean baseline from a recheck after recorded findings", () => {
    expect(disposition(null).state).toBe("NO_REVIEW");
    expect(disposition(review({ dependency: cleanDependencies })).state).toBe("NO_FINDINGS");
    const result = disposition(review({ dependency: cleanDependencies }, { history: { dependency: found } }));
    expect(result).toMatchObject({ state: "ADDRESSED", message: "All findings have been addressed", verifiedAt: rechecked });
    expect(result.detail).toMatch(/future scans are likely to find new security/i);
  });

  it("resolves dependency alerts only after a later observation of the same repository", () => {
    const pilot = { checkedAt: new Date(found), repositoryUrl: repo, results: { ...empty, dependency: { checkedAt: found, alerts: [alert] } } };
    const saved = ownerSecurityReview(repo, pilot, null);
    expect(disposition(withDependencyReview(saved, cleanDependencies)).state).toBe("ADDRESSED");
    expect(disposition(withDependencyReview(saved, { ...cleanDependencies, checkedAt: found })).state).toBe("AWAITING_VERIFICATION");
    const other = ownerSecurityReview(repo, { ...pilot, repositoryUrl: repo + "-previous", findingHistory: { dependency: found } }, null);
    expect(disposition(withDependencyReview(other, cleanDependencies)).state).toBe("NO_FINDINGS");
    expect(disposition(withDependencyReview(saved, { ...cleanDependencies, checkedAt: latest, alerts: [alert] })).state).toBe("OPEN");
  });

  it("uses the durable marker after a cache-only refresh and retains it if the receipt is unreadable", () => {
    const observed = savedDependencyObservation({ dependency: cleanDependencies, lastFindingAt: new Date(found) });
    expect(disposition(withDependencyReview(null, observed))).toMatchObject({ state: "ADDRESSED", verifiedAt: rechecked });
    expect(savedDependencyObservation({ dependency: {}, lastFindingAt: new Date(found) })).toBeNull();
    const lost = ownerSecurityReview(repo, null, null, { dependencyLastFindingAt: found });
    expect(disposition(lost).state).toBe("AWAITING_VERIFICATION");
  });

  it.each([
    { complete: false }, { scannedFiles: 0 }, { skippedFiles: 1 }, { scanErrors: 1 },
    { coverageWarnings: [{ kind: "parse" as const, file: "main.py", line: 2 }] },
  ])("keeps an incomplete or zero-coverage main recheck pending (%j)", gap => {
    const receipt = { ...cleanSource, mainRevision: next, ...gap };
    expect(disposition(review({ source: receipt }, { history: { source: found } })).state).toBe("AWAITING_VERIFICATION");
  });

  it("waits when the nightly worker failed or is scanning a newer commit", () => {
    const nightly = { successfulSha: sha, lastFindingAt: new Date(found), source: { ...cleanSource, mainRevision: sha } };
    expect(disposition(ownerSecurityReview(repo, null, nightly)).state).toBe("ADDRESSED");
    for (const pending of [{ lastError: "read main" }, { targetSha: next, lease: "in progress" }]) {
      expect(disposition(ownerSecurityReview(repo, null, { ...nightly, ...pending })).state).toBe("AWAITING_VERIFICATION");
    }
  });

  it("keeps a failed nightly check pending even when the only saved review is a clean GitHub refresh", () => {
    const saved = ownerSecurityReview(repo, null, { successfulSha: null, source: null, lastError: "read main" },
      { dependencyLastFindingAt: found });
    expect(disposition(withDependencyReview(saved, { ...cleanDependencies, lastFindingAt: found })).state).toBe("AWAITING_VERIFICATION");
  });

  it("waits for the deployed code even when main scans clean, then uses the checked deployment date", () => {
    const old = { checkedAt: new Date(found), repositoryUrl: repo, findingHistory: { deployedSource: found },
      results: { ...empty, revision: sha, source: { ...cleanSource, checkedAt: found, findings: [sourceWarning] } } };
    const nightly = { successfulSha: next, source: { ...cleanSource, checkedAt: latest, mainRevision: next } };
    expect(disposition(ownerSecurityReview(repo, old, nightly)).state).toBe("OPEN");
    const sincePublished = { lastPublishedAt: new Date(rechecked) };
    expect(disposition(ownerSecurityReview(repo, old, nightly, sincePublished)).state).toBe("AWAITING_VERIFICATION");
    const checked = { ...old, checkedAt: new Date(rechecked), results: { ...empty, revision: next, source: cleanSource } };
    expect(disposition(ownerSecurityReview(repo, checked, nightly, sincePublished))).toMatchObject({ state: "ADDRESSED", verifiedAt: rechecked });
    expect(disposition(ownerSecurityReview(repo, { ...checked, results: { ...empty, revision: next } }, nightly)).state)
      .toBe("AWAITING_VERIFICATION");
  });

  it("retains a clean main recheck when a later deployment review of the same commit arrives", () => {
    const nightly = { successfulSha: next, source: { ...cleanSource, mainRevision: next }, lastFindingAt: new Date(found) };
    const pilot = { repositoryUrl: repo, checkedAt: new Date(latest), findingHistory: { deployedSource: found },
      results: { ...empty, revision: next, source: { ...cleanSource, checkedAt: latest } } };
    expect(disposition(ownerSecurityReview(repo, pilot, nightly))).toMatchObject({ state: "ADDRESSED", verifiedAt: latest });
    const partialScan = { ...cleanSource, checkedAt: rechecked, mainRevision: sha, complete: false,
      coverageWarnings: [{ file: "main.py", line: 1, kind: "parse" }] };
    const partial = ownerSecurityReview(repo, pilot, { ...nightly, source: { ...nightly.source, partialScan } });
    expect(disposition(partial).state).toBe("AWAITING_VERIFICATION");
  });

  it("keeps a nightly finding visible unless a later complete scan covered the same commit and rules", () => {
    const nightly = { successfulSha: sha, source: { ...cleanSource, mainRevision: sha, checkedAt: found,
      rulesRevision: sha, ruleFiles: 2, findings: [sourceWarning] } };
    const receipt = { ...cleanSource, rulesRevision: next, ruleFiles: 2 };
    const pilot = { repositoryUrl: repo, checkedAt: new Date(rechecked), results: { ...empty, revision: sha, source: receipt } };
    const stillOpen = ownerSecurityReview(repo, pilot, nightly);
    expect(disposition(stillOpen).state).toBe("OPEN");
    expect(stillOpen?.results.source?.findings).toEqual([sourceWarning]);
    const same = { ...pilot, results: { ...pilot.results, source: { ...receipt, rulesRevision: sha } } };
    expect(disposition(ownerSecurityReview(repo, same, nightly))).toMatchObject({ state: "ADDRESSED", verifiedAt: rechecked });
  });

  it("requires a later pass on each previously failing check and component", () => {
    const result = { revision: next, dependency: cleanDependencies };
    const recorded = { history: { dependency: found, checks: [login] } };
    const pass = { ...login, checkedAt: latest, outcome: "pass" as const };
    for (const checks of [[], [{ ...pass, component: "worker" }], [{ ...pass, checkedAt: found }],
      [{ ...pass, outcome: "coverage-gap" as const }]]) {
      expect(disposition(review({ ...result, checks }, recorded)).state).toBe("AWAITING_VERIFICATION");
    }
    expect(disposition(review({ ...result, checks: [pass] }, recorded))).toMatchObject({ state: "ADDRESSED", verifiedAt: latest });
    expect(disposition(review({ ...result, revision: null, checks: [pass] }, recorded)).state).toBe("AWAITING_VERIFICATION");
  });

  it("accepts a complete recheck of the exact reviewed deployment commit and rules", () => {
    const deployed = { ...cleanSource, checkedAt: found, findings: [sourceWarning], rulesRevision: sha, ruleFiles: 2 };
    const pilot = { checkedAt: new Date(found), repositoryUrl: repo, results: { ...empty, revision: sha, source: deployed } };
    const nightly = { successfulSha: sha, source: { ...cleanSource, mainRevision: sha, rulesRevision: sha, ruleFiles: 2 } };
    expect(disposition(ownerSecurityReview(repo, pilot, nightly))).toMatchObject({ state: "ADDRESSED", verifiedAt: rechecked });
    for (const replacement of [{ rulesRevision: next }, { ruleFiles: 1 }, { scannedFiles: 0 }, { scannedFiles: 1 }, { complete: false }]) {
      expect(disposition(ownerSecurityReview(repo, pilot, { ...nightly, source: { ...nightly.source, ...replacement } })).state).toBe("OPEN");
    }
    const partialScan = { ...cleanSource, mainRevision: next, checkedAt: latest, complete: false,
      coverageWarnings: [{ file: "main.py", line: 1, kind: "parse" }] };
    const partial = ownerSecurityReview(repo, pilot, { ...nightly, source: { ...nightly.source, partialScan } });
    expect(partial?.results.deployedSource?.findings).toEqual([]);
    expect(disposition(partial).state).toBe("AWAITING_VERIFICATION");
  });

  it.each([{ ruleFiles: 2 }, { rulesRevision: sha }])("retains a deployed warning when the two scans lack rule identity or coverage (%j)", metadata => {
    const deployed = { ...cleanSource, ...metadata, checkedAt: found, findings: [sourceWarning] };
    const pilot = { checkedAt: new Date(found), repositoryUrl: repo, results: { ...empty, revision: sha, source: deployed } };
    const nightly = { successfulSha: sha, source: { ...cleanSource, ...metadata, mainRevision: sha } };
    expect(disposition(ownerSecurityReview(repo, pilot, nightly)).state).toBe("OPEN");
  });
});
