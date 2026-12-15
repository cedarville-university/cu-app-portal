import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { alertKey } from "./finding-keys";
import { SecurityReviewPanel } from "./panel";
import { LiveSecurityReview } from "./live-review";
import type { SecurityUpdate } from "./update-types";
import type { UpdateControls } from "./update-review";

const checkedAt = "2026-11-24T14:00:00Z";
const update: SecurityUpdate = { number: 12, head: "a".repeat(40), base: "b".repeat(40), branch: "main", alerts: [1,2], ready: true, checks: "passed", checkNames: ["Tests · success"] };
const alert = (number: number) => ({ number, package: "pkg-" + number, severity: "high", manifest: "package.json", advisory: "GHSA-" + number });
function show(controls: UpdateControls, overrides?: Partial<SecurityUpdate>) {
  render(<SecurityReviewPanel appName="Demo" repository="https://github.com/example/demo" controls={controls}
    review={{ checkedAt: new Date(checkedAt), results: { revision: null, source: null, checks: [], dependency: {
      checkedAt, alerts: [alert(1), alert(2), alert(3)], updates: [{ ...update, ...overrides }],
    } } }} />);
  fireEvent.click(screen.getByText("Review individual security updates (1)"));
  fireEvent.click(screen.getByRole("button", { name: "Review update" }));
  return within(screen.getByRole("article", { name: "Security update 12" }));
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("reviews one group, applies its pinned revision on explicit click and separates the remaining instructions", async () => {
  const apply = vi.fn().mockResolvedValue({ applied: true, message: "Update applied." });
  const card = show({ apply, automaticPublishing: true, live: true });
  expect(apply).not.toHaveBeenCalled();
  expect(card.getByText(/2 security issues covered/)).toBeVisible();
  expect(card.getByText(/automatically publish/)).toBeVisible();
  const prompt = new URL(screen.getByRole("link", { name: "Open in Codex" }).getAttribute("href")!).searchParams.get("prompt");
  expect(prompt).toContain("https://github.com/example/demo");
  expect(prompt).toContain("every page");
  expect(prompt).toContain("Before closing a superseded PR");
  expect(prompt).not.toContain("get_app_security_review");
  fireEvent.click(screen.getByText("Read the fix instructions"));
  const remaining = screen.getByRole("textbox", { name: "Instructions for Codex" });
  expect((remaining as HTMLTextAreaElement).value).toContain("GHSA-3");
  expect((remaining as HTMLTextAreaElement).value).not.toContain("GHSA-1");
  fireEvent.click(card.getByRole("button", { name: "Apply update" }));
  expect(await card.findByText("Update applied.")).toBeVisible();
  expect(apply).toHaveBeenCalledWith(12, update.head, update.base);
});
it.each(["failed","pending","unavailable"] as const)("offers Codex help on %s checks", (checks) => {
  const card = show({ live: true, apply: vi.fn() }, { ready: false, checks });
  expect(card.queryByRole("button", { name: "Apply update" })).toBeNull();
  expect(screen.getByRole("link", { name: "Open in Codex" })).toBeVisible();
});
it("keeps saved checks viewable without offering a live apply", () => {
  const card = show({ live: false, apply: vi.fn() });
  expect(card.getByText(/last known results/)).toBeVisible();
  expect(card.queryByRole("button", { name: "Apply update" })).toBeNull();
});

it("removes reviewed dependency updates and retains only the unreviewed alert in fix instructions", () => {
  render(<SecurityReviewPanel appName="Demo" repository="https://github.com/example/demo"
    findingControls={{ reviewed: [alertKey(alert(1)), alertKey(alert(2))] }}
    review={{ checkedAt: new Date(checkedAt), results: { revision: null, source: null, checks: [], dependency: {
      checkedAt, alerts: [alert(1), alert(2), alert(3)], updates: [update],
    } } }} />);
  expect(screen.queryByText(/Review individual security updates/)).toBeNull();
  const prompt = (screen.getByLabelText("Instructions for Codex") as HTMLTextAreaElement).value;
  expect(prompt).toContain("GHSA-3");
  expect(prompt).not.toMatch(/GHSA-1|GHSA-2/);
});

it("rechecks alerts after applying an update and keeps the prior finding until GitHub confirms it", async () => {
  const repository = "https://github.com/example/demo";
  const apply = vi.fn().mockResolvedValue({ applied: true, message: "Update applied." });
  let finishRefresh!: (value: Response) => void;
  const fetchReview = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finishRefresh = resolve; }));
  vi.stubGlobal("fetch", fetchReview);
  render(<LiveSecurityReview appId="app-1" appName="Demo" repository={repository}
    applyAction={apply} automaticPublishing={false} asOf={Date.parse(checkedAt)}
    savedReview={null} cachedDependency={{ checkedAt, alerts: [alert(1)], updates: [update] }} />);

  fireEvent.click(screen.getByText("Review individual security updates (1)"));
  fireEvent.click(screen.getByRole("button", { name: "Review update" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply update" }));
  expect(await screen.findByText(/Checking GitHub for current dependency alerts and updates/)).toBeVisible();
  expect(fetchReview).toHaveBeenCalledWith("/api/apps/app-1/security-review", expect.objectContaining({ method: "POST" }));
  expect(screen.getByRole("heading", { name: "We found security issues in your app" })).toBeVisible();

  await act(async () => { finishRefresh(new Response(null, { status: 503 })); });
  expect(screen.getByText(/Live update information from GitHub is unavailable/)).toBeVisible();
  expect(screen.getByRole("heading", { name: "We found security issues in your app" })).toBeVisible();
  expect(screen.queryByText(/all findings have been addressed/i)).not.toBeInTheDocument();

  fetchReview.mockResolvedValueOnce(Response.json({ repository, dependency: {
    checkedAt: "2026-11-24T14:05:00Z", lastFindingAt: checkedAt, alerts: [], updates: [],
  } }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh from GitHub" }));
  expect(await screen.findByRole("heading", { name: /all findings have been addressed/i })).toBeVisible();
  expect(screen.queryAllByLabelText(/instructions for Codex/i)).toHaveLength(0);
  expect(screen.queryByText("Check for other Dependabot updates")).toBeNull();
});

it("starts a new GitHub read when the update completes during a manual refresh", async () => {
  const repository = "https://github.com/example/demo";
  let finishApply!: (value: { applied: boolean; message: string }) => void;
  const apply = () => new Promise<{ applied: boolean; message: string }>(resolve => { finishApply = resolve; });
  let finishFirstRefresh!: (value: Response) => void;
  const fetchReview = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finishFirstRefresh = resolve; }))
    .mockResolvedValueOnce(Response.json({ repository, dependency: {
      checkedAt: "2026-11-24T14:05:00Z", lastFindingAt: checkedAt, alerts: [alert(3)], updates: [],
    } }));
  vi.stubGlobal("fetch", fetchReview);
  render(<LiveSecurityReview appId="app-1" appName="Demo" repository={repository}
    applyAction={apply} automaticPublishing={false} asOf={Date.parse(checkedAt)}
    savedReview={null} cachedDependency={{ checkedAt, alerts: [alert(1)], updates: [update] }} />);
  fireEvent.click(screen.getByText("Review individual security updates (1)"));
  fireEvent.click(screen.getByRole("button", { name: "Review update" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply update" }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh from GitHub" }));
  await act(async () => { finishApply({ applied: true, message: "Update applied." }); });
  await act(async () => { finishFirstRefresh(Response.json({ repository, dependency: {
    checkedAt: "2026-11-24T14:02:00Z", lastFindingAt: checkedAt, alerts: [], updates: [],
  } })); });

  expect(fetchReview).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("heading", { name: "We found security issues in your app" })).toBeVisible();
  expect(screen.queryByText(/all findings have been addressed/i)).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Review the findings"));
  expect(screen.getByText("pkg-3")).toBeVisible();
});

it("opens and copies the same owner request to check every live update and merge only its approved head", () => {
  render(<SecurityReviewPanel appName="Demo" repository="https://github.com/example/demo" ownerAppId="app-17"
    review={{ checkedAt: new Date(checkedAt), results: { revision: null, source: null, checks: [], dependency: {
      checkedAt, alerts: [alert(1), alert(2)], updates: [update, { ...update, number: 13 }],
    } } }} />);
  expect(screen.getByText("Review individual security updates (2)").closest("details")).not.toHaveAttribute("open");
  const open = screen.getByRole("link", { name: "Open in Codex" });
  fireEvent.click(screen.getByText("Read the update instructions"));
  const instructions = screen.getByRole("textbox", { name: "Update instructions for Codex" });
  const prompt = new URL(open.getAttribute("href")!).searchParams.get("prompt");
  expect(instructions).toHaveValue(prompt);
  expect(prompt).toMatch(/get_app_security_review.*app-17/);
  expect(prompt).toMatch(/every page of open GitHub pull requests/i);
  expect(prompt).toMatch(/version updates and security updates/i);
  expect(prompt).toMatch(/required checks.*for (?:that|the) exact (?:head|SHA)/i);
  expect(prompt).toMatch(/--match-head-commit|expectedHeadOid|expected.head SHA/i);
  expect(prompt).toMatch(/head.*chang.*review.*approval/i);
  expect(prompt).toMatch(/automatically publish|automatic publishing/i);
  expect(prompt).not.toMatch(/ask before using the CU Launch connector/i);
});
