import { expect, it } from "vitest";
import { trackOccurrences } from "./nightly";
import { sourceKey } from "./finding-keys";

const finding = { rule: "rule", file: "index.ts", severity: "warning", line: 8, fingerprint: "a".repeat(64) };
const scan = { checkedAt: "2026-12-01T01:00:00Z", complete: true, scannedFiles: 1, findings: [finding] };
const previous = trackOccurrences(scan, null);
const key = sourceKey(previous.findings[0], false);
const later = { ...scan, checkedAt: "2026-12-02T01:00:00Z" };

it("preserves identical matches across line movement but isolates scopes and different code", () => {
  const moved = trackOccurrences({ ...later, findings: [{ ...finding, line: 9 }] }, previous);
  expect(sourceKey(moved.findings[0], false)).toEqual(key);
  expect(sourceKey(moved.findings[0], true)).not.toEqual(key);
  expect(sourceKey({ ...finding, fingerprint: "b".repeat(64), occurrence: scan.checkedAt }, false)).not.toEqual(key);
});
it("requires another decision after a clean scan while partial evidence keeps the previous decision", () => {
  const partial = { ...previous, partialScan: { ...later, complete: false, findings: [] } };
  expect(sourceKey(trackOccurrences(later, partial).findings[0], false)).toEqual(key);
  expect(sourceKey(trackOccurrences(later, { ...previous, findings: [] }).findings[0], false)).not.toEqual(key);
});

it("scopes new deployment receipts without a scanner fingerprint to their own observation", () => {
  const legacy = { rule: "rule", file: "index.ts", severity: "warning", line: 8 };
  const initial = trackOccurrences({ ...scan, findings: [legacy] }, null);
  const repeated = trackOccurrences({ ...later, findings: [legacy] }, initial);
  expect(sourceKey(initial.findings[0], true)).not.toBe(sourceKey(repeated.findings[0], true));
});
it("keeps a first observation from a partial scan on the next complete scan", () => {
  const partialScan = trackOccurrences({ ...scan, complete: false }, null);
  const completed = trackOccurrences(later, { partialScan });
  expect(sourceKey(completed.findings[0], false)).toBe(sourceKey(partialScan.findings[0], false));
});
