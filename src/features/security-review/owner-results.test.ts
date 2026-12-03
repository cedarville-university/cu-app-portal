import { expect, it } from "vitest";
import { ownerSecurityReview } from "./owner-results";
import { fixInstructions } from "./results";
import { nightlyCycle } from "./nightly";

it("keeps copied dependency findings read-only when the user requests review", () => {
  const instructions = fixInstructions("App", "https://github.com/example/app", {
    revision: null, source: null, checks: [],
    dependency: { checkedAt: "2026-12-01T07:00:00Z", alerts: [
      { number: 7, severity: "high", package: "demo", advisory: "GHSA-demo", manifest: "requirements.txt" },
    ] },
  }, false);
  expect(instructions).toContain("GHSA-demo");
  expect(instructions).toMatch(/recommend.*patched versions/i);
  expect(instructions).not.toMatch(/update affected dependencies/i);
});

it("keeps deployed checks and dependency findings when main advances", () => {
  const repository = "https://github.com/example/app", deployed = "1".repeat(40), main = "2".repeat(40);
  const pilot = { checkedAt: new Date("2026-01-01"), repositoryUrl: repository, results: {
    revision: deployed, dependency: { alerts: [], checkedAt: "2026-01-01T00:00:00Z" },
    source: { checkedAt: "2026-01-01T00:00:00Z", complete: true, scannedFiles: 1,
      findings: [{ rule: "deployed-warning", severity: "WARNING", file: "live.js", line: 2 }] },
    checks: [{ rule: "login", component: "app", checkedAt: "2026-01-01T00:00:00Z", outcome: "finding" }],
  } };
  const review = ownerSecurityReview(repository, pilot, { successfulSha: main, source: {
    mainRevision: main, checkedAt: "2026-01-02T07:00:00Z", scannedFiles: 1, complete: true, findings: [],
  } });
  expect(review?.results).toMatchObject({ revision: deployed, checks: pilot.results.checks,
    dependency: pilot.results.dependency, deployedSource: pilot.results.source, source: { mainRevision: main } });
  expect(ownerSecurityReview(repository, null, { successfulSha: main, source: pilot.results.source })).toBeNull();
  const instructions = fixInstructions("App", repository, review!.results);
  expect(instructions).toContain("nightly source scan checked main at " + main);
  expect(instructions).toContain("deployed-warning · live.js line 2");
  expect(instructions).toContain("reviewed deployment was " + deployed);
});
it("catches up using the last nightly boundary and never resets at midnight", () => {
  expect(nightlyCycle(new Date("2026-01-01T06:59:59Z")).toISOString()).toBe("2025-12-31T07:00:00.000Z");
  expect(nightlyCycle(new Date("2026-01-01T07:00:00Z")).toISOString()).toBe("2026-01-01T07:00:00.000Z");
});

it("shows partial scan findings while preserving the stored fully successful scan", () => {
  const sha = "a".repeat(40), next = "b".repeat(40);
  const complete = { mainRevision: sha, checkedAt: "2026-12-01T07:00:00Z", complete: true, scannedFiles: 1, findings: [] };
  const partial = { ...complete, mainRevision: next, checkedAt: "2026-12-02T07:00:00Z", complete: false, scanErrors: 1,
    coverageWarnings: [{ file: "example.ts", line: 2, kind: "parse" }] };
  const stored = { ...complete, partialScan: partial };
  const review = ownerSecurityReview("https://github.com/example/app", null, { successfulSha: sha, source: stored });
  expect(review?.results.source).toMatchObject(partial);
  expect(stored.mainRevision).toBe(sha);
  expect(ownerSecurityReview("https://github.com/example/app", null, {
    successfulSha: null, source: { partialScan: partial },
  })?.results.source).toMatchObject(partial);
});

it("keeps the deployed warning when a partial scan follows a successful scan of another commit", () => {
  const repository = "https://github.com/example/app";
  const deployed = "a".repeat(40), completeMain = "b".repeat(40), partialMain = "c".repeat(40);
  const checkedAt = "2026-12-01T07:00:00Z";
  const warning = { file: "app.py", line: 4, rule: "deployment-warning", severity: "WARNING" };
  const deployedScan = { checkedAt, scannedFiles: 1, complete: true, findings: [warning] };
  const pilot = { repositoryUrl: repository, checkedAt: new Date(checkedAt),
    results: { revision: deployed, source: deployedScan, dependency: null, checks: [] } };
  const nightly = { successfulSha: completeMain, source: { ...deployedScan,
    mainRevision: completeMain, checkedAt: "2026-12-02T07:00:00Z", findings: [{ ...warning, rule: "main-only-warning" }],
    partialScan: { mainRevision: partialMain, checkedAt: "2026-12-03T07:00:00Z", complete: false, scannedFiles: 0,
      findings: [], coverageWarnings: [{ file: "app.py", line: 4, kind: "parse" }] },
  } };
  const review = ownerSecurityReview(repository, pilot, nightly);
  expect(review?.results).toMatchObject({ revision: deployed, deployedSource: deployedScan, source: nightly.source.partialScan });
});
