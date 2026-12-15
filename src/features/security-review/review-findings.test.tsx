import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { alertKey, checkKey, sourceKey } from "./finding-keys";
import { ReviewFindings } from "./review-findings";
import type { ReviewResults } from "./results";

const checkedAt = "2026-12-15T12:00:00Z";
const alert = { package: "pkg", advisory: "GHSA-test", manifest: "a.json", severity: "high", number: 1 };
const second = { ...alert, manifest: "b.json", number: 2 };
const warning = { file: "demo.ts", line: 4, rule: "test", severity: "warning" };
const check = { rule: "access", component: "app", outcome: "finding" as const, checkedAt };
const results: ReviewResults = {
  revision: null, dependency: { checkedAt, alerts: [alert, second] },
  source: { scannedFiles: 1, complete: true, checkedAt, findings: [warning], mainRevision: "a".repeat(40) },
  checks: [check, { ...check, rule: "login", outcome: "pass" }],
};
afterEach(cleanup);

it("allows independent actions within one advisory and reports failed saves", async () => {
  const setReviewed = vi.fn().mockResolvedValue(false);
  render(<ReviewFindings repository="repo" results={results} controls={{ reviewed: [alertKey(alert)], setReviewed }} />);
  fireEvent.click(screen.getByText("Review the findings"));
  fireEvent.click(screen.getByText("GHSA-test"));
  fireEvent.click(screen.getByRole("button", { name: "Restore reminders" }));
  expect(setReviewed).toHaveBeenCalledWith(alertKey(alert), false);
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t save");
  fireEvent.click(screen.getByRole("button", { name: "Mark reviewed" }));
  expect(setReviewed).toHaveBeenCalledWith(alertKey(second), true);
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
});

it("shows reviewed status for warnings and checks without giving viewers write access", () => {
  render(<ReviewFindings repository="repo" results={results}
    controls={{ reviewed: [sourceKey(warning, false), checkKey(check)] }} />);
  fireEvent.click(screen.getByText("Review the findings"));
  fireEvent.click(screen.getByRole("tab", { name: /Source warnings/ }));
  expect(screen.getByText("Reviewed")).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: /Other checks/ }));
  expect(screen.getAllByText(/Email reminders off/)).toHaveLength(2);
  expect(screen.queryByText("Restore reminders")).toBeNull();
  expect(screen.queryByText("Mark reviewed")).toBeNull();
});
