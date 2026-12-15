import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alertKey, checkKey, sourceKey } from "./finding-keys";
import { SecurityReviewPanel } from "./panel";
import type { ReviewResults } from "./results";

const checkedAt = "2026-11-24T11:00:00Z";
const repository = "https://github.com/example/demo";
function show(results: Partial<ReviewResults>, ownerAppId?: string) {
  render(<SecurityReviewPanel appName="Demo" repository={repository} ownerAppId={ownerAppId} review={{
    checkedAt: new Date(checkedAt),
    results: { revision: "abc123", dependency: null, source: null, checks: [], ...results },
  }} />);
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
describe("owner security review", () => {
  it("shows a verified all-clear and sets expectations about future findings", () => {
    const recheckedAt = "2026-11-25T11:00:00Z";
    render(<SecurityReviewPanel appName="Demo" repository={repository} review={{
      checkedAt: new Date(recheckedAt), history: { dependency: checkedAt },
      results: { revision: null, source: null, checks: [], dependency: { checkedAt: recheckedAt, alerts: [] } },
    }} />);
    expect(screen.getByRole("heading", { name: /all findings have been addressed/i })).toBeVisible();
    expect(screen.getByText(/(future|later|new).*findings|findings.*(future|later)/i)).toBeVisible();
  });

  it("shows a pending source check when a previously flagged file could not be rechecked", () => {
    const recheckedAt = "2026-11-25T11:00:00Z";
    render(<SecurityReviewPanel appName="Demo" repository={repository} review={{
      checkedAt: new Date(recheckedAt), history: { source: checkedAt }, sourceRecheckPending: true,
      results: { revision: null, dependency: null, checks: [], source: {
        mainRevision: "b".repeat(40), checkedAt: recheckedAt, complete: false, scannedFiles: 2, findings: [],
        coverageWarnings: [{ file: "example.ts", line: 7, kind: "parse" }],
      } },
    }} />);
    expect(screen.getByRole("heading", { name: /awaiting|waiting|verification|recheck|confirm|verif/i })).toBeVisible();
    expect(screen.queryByText(/all findings have been addressed/i)).not.toBeInTheDocument();
  });

  it("offers review of the last deployment's finding while the new deployment awaits verification", () => {
    render(<SecurityReviewPanel appName="Demo" repository={repository} review={{
      checkedAt: new Date(checkedAt), lastPublishedAt: "2026-11-25T11:00:00Z",
      results: { revision: "a".repeat(40), dependency: null, source: null, checks: [
        { rule: "login", component: "application", checkedAt, outcome: "finding", failedControls: ["branded-login"] },
      ] },
    }} />);
    expect(screen.getByRole("heading", { name: "Waiting for a security recheck" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy fix instructions" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy review instructions" })).toBeVisible();
  });

  it.each([true, false])("opens a read-only saved review in Codex even before a checkout (saved = %s)", (hasReview) => {
    if (hasReview) show({ dependency: { checkedAt, alerts: [] } }, "app-17");
    else render(<SecurityReviewPanel appName="Demo" repository={null} review={null} ownerAppId="app-17" />);
    const link = screen.getByRole("link", { name: "Review in Codex" });
    const prompt = new URL(link.getAttribute("href")!).searchParams.get("prompt");
    expect(link).toBeVisible();
    expect(prompt).toContain("get_app_security_review");
    expect(prompt).toContain("Demo");
    expect(prompt).toContain("app-17");
    expect(prompt).toContain("nextCursor");
    expect(prompt).toMatch(/read.only.*approval.*edit.*commit.*push.*merg.*publish/i);
    expect(prompt).not.toMatch(/verify the open project|check out the repository/i);
  });

  it("copies project-specific instructions and keeps technical findings collapsed", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    show({ dependency: { checkedAt, alerts: [{ package: "sample", number: 4, advisory: "GHSA-sample", manifest: "app/requirements.txt", severity: "high" }] } }, "app-17");
    expect(screen.getByRole("heading", { name: "We found security issues in your app" })).toBeVisible();
    expect(screen.getByText("Review the findings").closest("details")).not.toHaveAttribute("open");
    fireEvent.click(screen.getByRole("button", { name: "Copy fix instructions" }));
    expect(await screen.findByText(/Copied\. Paste/)).toBeVisible();
    const prompt = writeText.mock.calls[0][0];
    for (const detail of [repository, "Demo", "app-17", "get_app_security_review", "abc123", "GHSA-sample", "app/requirements.txt", "Stop for my review"]) expect(prompt).toContain(detail);
    expect(prompt).toMatch(/installed versions/i);
    expect(prompt).toMatch(/lockfile.*if the project uses one/i);
    expect(prompt).toMatch(/Python.*import|import.*Python/i);
    expect(prompt).not.toMatch(/check the lockfile|build the app and repeat/i);
  });

  it("distinguishes a source warning and allows manual copying", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error()) } });
    show({ source: { checkedAt, complete: false, scannedFiles: 3, findings: [{ file: "app.ts", line: 7, rule: "sample-rule", severity: "WARNING" }] } });
    expect(screen.queryByRole("link", { name: "Review in Codex" })).toBeNull();
    expect(screen.getByRole("heading", { name: "A security check needs a closer look" })).toBeVisible();
    expect(screen.getByText("Some files could not be checked.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Copy review instructions" }));
    expect(await screen.findByText(/instructions are selected/)).toBeVisible();
    const field = screen.getByRole("textbox", { name: "Instructions for Codex" }) as HTMLTextAreaElement;
    expect(field).toHaveFocus();
    expect(field.value).toContain("sample-rule · app.ts line 7");
    expect(field.value).not.toContain("get_app_security_review");
    expect(field.value).toMatch(/approval.*edit/i);
    expect(field.selectionEnd - field.selectionStart).toBe(field.value.length);
  });
  it("groups dependency alerts by advisory, filters severity, and shows the affected files and recorded patch", () => {
    const alert = { number: 1, package: "demo-lib", severity: "critical", advisory: "GHSA-example",
      summary: "Security update for example library", manifest: "package.json", patchedVersion: "2.0.1" };
    show({ dependency: { checkedAt, alerts: [alert, { ...alert, number: 2, manifest: "package-lock.json" },
      { ...alert, number: 3, severity: "low", advisory: "GHSA-older", summary: undefined }] } });
    fireEvent.click(screen.getByText("Review the findings"));
    expect(screen.getByRole("tab", { name: "Dependencies 3" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("2 alerts across 1 package advisory")).toBeVisible();
    fireEvent.click(screen.getByText(alert.summary));
    expect(screen.getByRole("link", { name: "GitHub alert #2" })).toHaveAttribute("href", repository + "/security/dependabot/2");
    expect(screen.getAllByText("2.0.1")[0]).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "All 3" }));
    expect(screen.getByText("3 alerts across 2 package advisories")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "High 0" }));
    expect(screen.getByText("0 alerts across 0 package advisories")).toBeVisible();
  });

  it("opens source details and other checks by keyboard with links to the scanned version", () => {
    const revision = "b".repeat(40);
    show({ revision, source: { checkedAt, complete: true, scannedFiles: 3, ruleFiles: 8, skippedFiles: 0, scanErrors: 0,
      version: "1.2.0", rulesRevision: "c".repeat(40), findings: [
        { rule: "html-in-template-string", file: "src/file name.ts", line: 7, severity: "WARNING" },
      ] }, healthObservationMissing: true, checks: [{ rule: "login", outcome: "finding", component: "login",
        checkedAt, failedControls: ["branded-login"] }, { rule: "secret", outcome: "coverage-gap", component: "application", checkedAt: null }] });
    fireEvent.click(screen.getByText("Review the findings"));
    const source = screen.getByRole("tab", { name: "Source warnings 1" });
    expect(source).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByText("HTML is assembled in a template string"));
    expect(screen.getByRole("link", { name: "View scanned source" })).toHaveAttribute("href", repository + "/blob/" + revision + "/src/file%20name.ts#L7");
    fireEvent.click(screen.getByText("Scan details"));
    expect(screen.getByRole("link", { name: "View pinned rules" })).toBeVisible();
    fireEvent.keyDown(source, { key: "ArrowRight" });
    const checks = screen.getByRole("tab", { name: "Other checks" });
    expect(checks).toHaveFocus();
    expect(within(screen.getByRole("tabpanel")).getByText("Custom sign-in page missing")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open App health" })).toBeVisible();
    fireEvent.keyDown(checks, { key: "Home" });
    expect(screen.getByText("No dependency alert results are available for this review.")).toBeVisible();
  });

});

it("shows parser coverage gaps even when the parsed code has no findings", () => {
  show({ source: { checkedAt, complete: false, scannedFiles: 2, scanErrors: 1, findings: [],
    coverageWarnings: [{ file: "example.ts", line: 7, kind: "parse" }] } });
  expect(screen.getByRole("heading", { name: "A security check needs a closer look" })).toBeVisible();
  expectNoRemediation();
  fireEvent.click(screen.getByText("Review the findings"));
  fireEvent.click(screen.getByRole("tab", { name: /Source warnings/ }));
  expect(screen.getByText("Semgrep could not fully check parts of these files.")).toBeVisible();
  expect(screen.getByText("example.ts")).toBeVisible();
});

function expectNoRemediation() {
  expect(screen.queryByText(/Check for other Dependabot updates|Handle all updates together|Review individual security updates/)).toBeNull();
  expect(screen.queryByText(/Paste the instructions|How to fix this|How to review this|Findings that need your help/)).toBeNull();
  expect(screen.queryAllByLabelText(/instructions for Codex/i)).toHaveLength(0);
  expect(screen.queryByText("Open in Codex")).toBeNull();
}

it("shows no remediation for an empty dependency check", () => {
  show({ dependency: { checkedAt, alerts: [], updates: [] } }, "app-17");
  expectNoRemediation();
  expect(screen.getByText("The completed checks found no issues")).toBeVisible();
});

it("keeps evidence and restore controls without suggesting fixes for reviewed findings", () => {
  const alert = { number: 1, package: "pkg", advisory: "GHSA-1", manifest: "package.json", severity: "critical" };
  const warning = { file: "main.ts", line: 7, rule: "test", severity: "warning" };
  const check = { rule: "access", component: "app", outcome: "finding" as const, checkedAt };
  const source = { checkedAt, complete: true, findings: [warning], scannedFiles: 2 };
  const results: ReviewResults = {
    revision: "a".repeat(40), checks: [check], source: { ...source, mainRevision: "b".repeat(40) },
    deployedSource: source, dependency: { checkedAt, alerts: [alert], updates: [{
      number: 5, head: "c".repeat(40), base: "b".repeat(40), branch: "main", alerts: [1], ready: true, checks: "passed", checkNames: [],
    }] },
  };
  const reviewed = [alertKey(alert), sourceKey(warning, true), checkKey(check)];
  const panel = (keys: string[]) => <SecurityReviewPanel appName="Demo" repository={repository} ownerAppId="app-17"
    findingControls={{ reviewed: keys, setReviewed: vi.fn() }} review={{ checkedAt: new Date(checkedAt), results }} />;
  const { rerender } = render(panel([...reviewed, sourceKey(warning, false)]));
  expectNoRemediation();
  expect(screen.getByText("All current findings have been reviewed")).toBeVisible();
  expect(screen.queryByText(/addressed|needs attention|inspect the flagged line/i)).toBeNull();
  expect(screen.getAllByText("Restore reminders")).toHaveLength(4);
  rerender(panel(reviewed));
  expect(screen.queryByText(/Dependabot updates|Review individual security updates/)).toBeNull();
  expect(screen.getByText("How to review this")).toBeVisible();
  const prompt = (screen.getByLabelText("Instructions for Codex") as HTMLTextAreaElement).value;
  expect(prompt).toContain("main.ts line 7");
  expect(prompt).not.toMatch(/GHSA-1|access controls|also had these source warnings/i);
});
