// @vitest-environment node
import { alertKey, sourceKey, checkKey } from "../security-review/finding-keys";
import type { PrismaClient } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendSecurityReviewDigests } from "./security-review-digest";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "./preferences";

const now = new Date("2026-12-01T08:00:00Z");
const lastWeek = "2026-11-20T08:00:00.000Z";
const repository = "https://github.com/example/demo";
const sha = "a".repeat(40);
const preferences = DEFAULT_NOTIFICATION_PREFERENCES;
const dependency = {
  checkedAt: now.toISOString(),
  alerts: [
    { number: 1, package: "demo-lib", advisory: "GHSA-critical", manifest: "package.json", severity: "CRITICAL", patchedVersion: "2.1.0" },
    { number: 2, package: "other-lib", advisory: "GHSA-high", manifest: "package.json", severity: "high" },
  ],
};
const app = {
  id: "app-1",
  userId: "owner",
  reviewedFindings: [] as { ownerId: string; repository: string; findingKey: string }[],
  appName: "Demo & Co",
  repositoryUrl: repository,
  repositoryOwner: "example",
  repositoryName: "demo",
  repositoryStatus: "READY",
  securityReview: null,
  dependencyReviews: [{ repository, dependency }],
};
type DigestFixtureApp = Omit<typeof app, "securityReview"> & {
  securityReview: { repositoryUrl: string; checkedAt: Date; results: unknown } | null;
  lastPublishedAt?: Date | null;
  publishedAt?: Date | null;
};
const nightly = {
  repository,
  successfulSha: sha,
  source: {
    mainRevision: sha, complete: true, checkedAt: now.toISOString(), scannedFiles: 4, rulesRevision: "c".repeat(40), ruleFiles: 2,
    findings: [{ severity: "WARNING", rule: "example", file: "private.ts", line: 12 }],
  },
};

function fixture({
  preference = preferences, apps = [app], scans = [nightly], alreadyClaimed = false,
  currentApps = apps, currentScans = scans,
}: {
  preference?: typeof preferences;
  apps?: DigestFixtureApp[];
  scans?: (typeof nightly)[];
  alreadyClaimed?: boolean;
  currentApps?: DigestFixtureApp[];
  currentScans?: (typeof nightly)[];
} = {}) {
  let listed = apps;
  let current = currentApps;
  const delivery = {
    findFirst: vi.fn().mockResolvedValue(alreadyClaimed ? { id: "other-claim" } : null),
    create: vi.fn().mockResolvedValue({ id: "delivery-1" }),
    update: vi.fn().mockResolvedValue({}),
  };
  const db = {
    user: {
      findMany: vi.fn(async (_page: { take: number; where: { id?: { gt?: string } } }) =>
        [{ id: "owner", notificationPreference: preference, appRequests: listed }]),
      findUnique: vi.fn(async () => ({
        email: "owner@example.edu", displayName: "Owner", notificationPreference: preference,
        appRequests: current,
      })),
    },
    $queryRaw: vi.fn().mockResolvedValue([{ id: "owner" }]),
    nightlyRepositoryScan: { findMany: vi.fn().mockResolvedValue(scans) },
    notificationDelivery: delivery,
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({
      ...db, nightlyRepositoryScan: { findMany: async () => currentScans },
    })),
  };
  const refresh = vi.fn(async (id: string, url: string, _repo: { owner: string; name: string }, _force: boolean) => {
    const clean = { checkedAt: now.toISOString(), alerts: [] };
    const save = (row: DigestFixtureApp) => row.id === id && row.repositoryUrl === url
      ? { ...row, dependencyReviews: [{ repository: url.toLowerCase(), dependency: clean }] } : row;
    listed = listed.map(save);
    current = current.map(save);
    return clean;
  });
  const send = vi.fn().mockResolvedValue({ provider: "smtp", providerMessageId: "message-1" });
  const run = () => sendSecurityReviewDigests(db as unknown as PrismaClient, { send }, "https://portal.example.edu/", () => now, refresh);
  return { delivery, send, run, db, refresh };
}

describe("security review digests", () => {
  beforeEach(() => vi.stubEnv("DEPENDABOT_REVIEW_REPOSITORIES", undefined));
  afterEach(() => vi.unstubAllEnvs());

  const marked = (findingKey: string) => ({ ownerId: "owner", repository, findingKey });
  it("omits reviewed alerts even when critical while retaining unrelated findings", async () => {
    const { run, send } = fixture({ apps: [{ ...app, reviewedFindings: [
      marked(alertKey(dependency.alerts[0])), marked(sourceKey(nightly.source.findings[0], false)),
    ] }] });
    await run();
    const { text, html } = send.mock.calls[0][0];
    expect(text).toContain("other-lib");
    expect(text + html).not.toMatch(/demo-lib|App code|GHSA-critical/);
  });

  it("rechecks review decisions before reserving delivery and skips fully reviewed apps", async () => {
    const check = { rule: "login", component: "app", outcome: "finding" as const, checkedAt: lastWeek };
    const current = { ...app, securityReview: { checkedAt: now, repositoryUrl: repository,
      results: { revision: sha, dependency: null, source: null, checks: [check] } },
      reviewedFindings: [...dependency.alerts.map(a => marked(alertKey(a))),
        marked(sourceKey(nightly.source.findings[0], false)), marked(checkKey(check))] };
    const { run, send, delivery, db } = fixture({ currentApps: [current] });
    await run();
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
    expect(delivery.create).not.toHaveBeenCalled();
  });

  it("honors explicit review for critical-only email without carrying it to another owner", async () => {
    const reviewedFindings = [marked(alertKey(dependency.alerts[0]))];
    const preference = { ...preferences, emailNotificationsEnabled: false };
    const muted = fixture({ preference, apps: [{ ...app, reviewedFindings }] });
    await muted.run();
    expect(muted.send).not.toHaveBeenCalled();
    const transferred = fixture({ preference, apps: [{ ...app, reviewedFindings, userId: "new" }] });
    await transferred.run();
    expect(transferred.send).toHaveBeenCalledOnce();
  });

  it("rechecks the chosen stale dependency observation before reserving a reminder", async () => {
    const pilot = { checkedAt: now, repositoryUrl: repository, results: { revision: sha, source: null, checks: [],
      dependency: { ...dependency, checkedAt: lastWeek } } };
    const olderCache = { checkedAt: "2026-11-01T08:00:00.000Z", alerts: [] };
    const { run, refresh, send, delivery } = fixture({ scans: [], apps: [{ ...app, securityReview: pilot,
      dependencyReviews: [{ repository, dependency: olderCache }] }] });
    await run();
    expect(refresh).toHaveBeenCalledWith("app-1", repository, { owner: "example", name: "demo" }, false);
    expect(send).not.toHaveBeenCalled();
    expect(delivery.create).not.toHaveBeenCalled();
  });

  it("emails independent code and deployment warnings when GitHub confirms a software fix", async () => {
    const oldDependency = { ...dependency, checkedAt: lastWeek };
    const deployedSource = { ...nightly.source, checkedAt: "2026-11-17T12:00:00.000Z" };
    const pilot = { checkedAt: now, repositoryUrl: repository, results: { revision: sha, source: deployedSource,
      dependency: null, checks: [{ rule: "access", component: "app", outcome: "finding", checkedAt: lastWeek }] } };
    const newerSha = "b".repeat(40);
    const { run, send } = fixture({ apps: [{ ...app, securityReview: pilot,
      dependencyReviews: [{ repository, dependency: oldDependency }] }],
      scans: [{ ...nightly, successfulSha: newerSha, source: { ...nightly.source, mainRevision: newerSha } }] });
    await run();
    const { text } = send.mock.calls[0][0];
    expect(text).not.toMatch(/demo-lib|other-lib|software concerns/);
    expect(text).toMatch(/App code · 1 concern[^\n]*December 1, 2026/);
    expect(text).toMatch(/Last reviewed deployment · 1 concern[^\n]*November 17, 2026[^\n]*review/i);
    expect(text).toMatch(/Access controls[^\n]*November 20, 2026/);
  });

  it.each(["unavailable", "paused"])("dates the saved software warning when the GitHub check is %s", async (reason) => {
    const old = { ...dependency, checkedAt: lastWeek };
    const { run, refresh, send } = fixture({ apps: [{ ...app, dependencyReviews: [{ repository, dependency: old }] }] });
    if (reason === "paused") vi.stubEnv("DEPENDABOT_REVIEW_REPOSITORIES", "");
    else refresh.mockRejectedValueOnce(new Error("private provider details"));
    await run();
    expect(refresh).toHaveBeenCalledTimes(reason === "paused" ? 0 : 1);
    const { text, html } = send.mock.calls[0][0];
    for (const body of [text, html]) {
      expect(body).toMatch(/November 20, 2026/);
      expect(body).toMatch(/demo-lib/);
      expect(body).toMatch(reason === "paused" ? /check.*GitHub.*alerts/i : /refresh.*GitHub/i);
      expect(body).toMatch(/couldn.t recheck|could not recheck|automatic recheck.*unavailable|automatic checks.*unavailable/i);
      expect(body).not.toContain("private provider details");
      expect(body).toContain("App code · 1 concern");
    }
  });

  it("tells an opted-out owner when a critical reminder rests only on a previously reported alert", async () => {
    vi.stubEnv("DEPENDABOT_REVIEW_REPOSITORIES", "");
    const { run, send } = fixture({ preference: { ...preferences, emailNotificationsEnabled: false }, scans: [],
      apps: [{ ...app, dependencyReviews: [{ repository, dependency: { ...dependency, checkedAt: lastWeek } }] }] });
    await run();
    const { text } = send.mock.calls[0][0];
    expect(text.split("What to do")[0]).toMatch(/previous.*check[^\n]*confirm.*still open/i);
    expect(text).toMatch(/1 software concern \(1 critical\)/);
    expect(text).not.toContain("other-lib");
  });

  it("uses the newest saved software and code checks at the reservation even when the first read was fresh", async () => {
    const { run, refresh, send, delivery } = fixture({
      currentApps: [{ ...app, dependencyReviews: [{ repository, dependency: { ...dependency, alerts: [] } }] }],
      currentScans: [{ ...nightly, source: { ...nightly.source, findings: [] } }],
    });
    await run();
    expect(refresh).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(delivery.create).not.toHaveBeenCalled();
  });

  it("links an older deployed source finding to a deployment recheck when no nightly receipt exists", async () => {
    const { mainRevision: _mainRevision, ...source } = nightly.source;
    const { run, send } = fixture({ scans: [], apps: [{ ...app, dependencyReviews: [],
      securityReview: { repositoryUrl: repository, checkedAt: now, results: { revision: sha, checks: [], dependency: null,
        source: { ...source, checkedAt: lastWeek } } } }] });
    await run();
    expect(send.mock.calls[0][0].text).toMatch(/Last reviewed deployment · 1 concern[^\n]*November 20, 2026[^\n]*rerun the deployment review/i);
  });

  it("does not repeat a deployed code warning after a newer complete scan clears the same commit", async () => {
    const { mainRevision: _mainRevision, ...source } = nightly.source;
    const { run, delivery } = fixture({
      apps: [{ ...app, dependencyReviews: [], securityReview: { repositoryUrl: repository, checkedAt: new Date(lastWeek),
        results: { revision: sha, checks: [], dependency: null, source: { ...source, checkedAt: lastWeek } } } }],
      currentScans: [{ ...nightly, source: { ...nightly.source, findings: [] } }],
    });
    await run();
    expect(delivery.create).not.toHaveBeenCalled();
  });

  it.each(["lastPublishedAt", "publishedAt"])("does not use findings predating %s as grounds for a reminder", async field => {
    const deployed = { ...app, dependencyReviews: [], [field]: new Date("2026-11-28T11:00:00.000Z"),
      securityReview: { repositoryUrl: repository, checkedAt: new Date(lastWeek), results: { revision: sha, source: null,
        dependency: null, checks: [{ rule: "login", component: "app", checkedAt: lastWeek, outcome: "finding" }] } } };
    const oldOnly = fixture({ apps: [deployed], scans: [] });
    await oldOnly.run();
    expect(oldOnly.delivery.create).not.toHaveBeenCalled();
    const mixed = fixture({ apps: [deployed] });
    await mixed.run();
    const { text } = mixed.send.mock.calls[0][0];
    expect(text).toMatch(/App code · 1 concern/);
    expect(text).toMatch(/November 20, 2026[^\n]*November 28, 2026/);
  });

  it("reaches an owner with findings after a full page of clean reviews", async () => {
    const { run, db, send, delivery } = fixture({ scans: [] });
    db.user.findMany.mockImplementation(async ({ take, where }) => {
      if (where.id?.gt) {
        expect(where.id.gt).toBe("clean-" + String(take - 1).padStart(3, "0"));
        return [{ id: "owner", notificationPreference: preferences, appRequests: [app] }];
      }
      return Array.from({ length: take }, (_, i) => ({
        id: "clean-" + String(i).padStart(3, "0"), notificationPreference: preferences, appRequests: [{ ...app, dependencyReviews: [] }],
      }));
    });
    await run();
    expect(send).toHaveBeenCalledOnce();
    expect(delivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ recipientUserId: "owner" }),
    }));
  });

  it("limits external rechecks per run and keeps working through a large owner whose saved alerts all resolve", async () => {
    const apps = Array.from({ length: 31 }, (_, i) => {
      const name = "demo-" + i;
      const url = "https://github.com/example/" + name;
      return { ...app, id: name, repositoryName: name, repositoryUrl: url,
        dependencyReviews: [{ repository: url, dependency: { ...dependency, checkedAt: lastWeek } }] };
    });
    const { run, refresh, delivery } = fixture({ apps, scans: [] });
    await run();
    expect(refresh.mock.calls.length).toBeGreaterThan(0);
    expect(refresh.mock.calls.length).toBeLessThan(apps.length);
    for (let tick = 1; tick < apps.length && refresh.mock.calls.length < apps.length; tick++) await run();
    expect(new Set(refresh.mock.calls.map(([id]) => id)).size).toBe(apps.length);
    expect(refresh).toHaveBeenCalledTimes(apps.length);
    expect(delivery.create).not.toHaveBeenCalled();
  });
  it("sends one branded email with all affected apps and corrective actions", async () => {
    const secondRepository = "http://github.com/example/second-app";
    const secondApp = {
      ...app, id: "app-2", appName: "Second app", repositoryUrl: secondRepository,
      dependencyReviews: [{ repository: secondRepository, dependency }],
    };
    const { run, send, delivery } = fixture({ apps: [app, secondApp] });
    await run();

    expect(send).toHaveBeenCalledOnce();
    const message = send.mock.calls[0][0];
    expect(message.to).toBe("owner@example.edu");
    expect(message.subject).toBe("Please review your CU Launch security check");
    expect(message.text).toContain("Please start with anything marked critical.");
    expect(message.text).toContain("A routine security check found potential vulnerabilities");
    expect(message.text).toContain("help keep your apps and CU Launch secure");
    expect(message.text).toContain("Most fixes are small and straightforward");
    expect(message.text).toContain("What to do");
    expect(message.text).toContain("paste this entire email");
    expect(message.text).toContain("Instructions for Codex");
    expect(message.text).toMatch(/choose one app/i);
    const requests: string[] = message.text.split("\n").filter((line: string) => /read the saved security review/i.test(line));
    expect(requests).toHaveLength(2);
    for (const [name, id] of [["Demo & Co", "app-1"], ["Second app", "app-2"]]) {
      const request = requests.find(line => line.includes(name));
      expect(request).toContain(id);
      expect(request).toMatch(/CU Launch.*read the saved security review/i);
      expect(request).toMatch(/read.only.*approval.*edit.*commit.*push.*merg.*publish/i);
    }
    expect(message.text).toMatch(/if Codex cannot read.*Security review link/i);
    expect(message.text).not.toMatch(/signed.in browser|permission.*before using the CU Launch connector/i);
    expect(message.html).toMatch(/<h2[^>]*>What to do<\/h2>/);
    expect(message.html).toMatch(/<h2[^>]*>Instructions for Codex<\/h2>/);
    expect(message.text).toContain("demo-lib (update to 2.1.0)");
    expect(message.text).toContain("App code · 1 concern");
    expect(message.text).not.toMatch(/dependabot|lockfile|affected revision/i);
    expect(message.html).not.toMatch(/dependabot/i);
    for (const [id, repositoryUrl] of [
      ["app-1", repository],
      ["app-2", "https://github.com/example/second-app"],
    ]) {
      const reviewUrl = `https://portal.example.edu/download/${id}?section=security`;
      expect(message.text).toContain(`Security review: ${reviewUrl}`);
      expect(message.text).toContain(`GitHub repository: ${repositoryUrl}`);
      expect(message.html).toContain(`>${reviewUrl}</a>`);
      expect(message.html).toContain(`>${repositoryUrl}</a>`);
    }
    expect(message.text).not.toContain(secondRepository);
    expect(message.html).toContain("Demo &amp; Co");
    expect(message.text).not.toContain("private.ts");
    expect(delivery.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "PENDING", recipientUserId: "owner", eventKey: "SECURITY_REVIEW_DIGEST" }),
    }));
    expect(delivery.update).toHaveBeenCalledWith({
      where: { id: "delivery-1" },
      data: { status: "SENT", sentAt: now, providerMessageId: "message-1" },
    });
  });

  it("gives a single owner a ready-to-paste request before they open an app project", async () => {
    const { run, send } = fixture();
    await run();
    const { text, html } = send.mock.calls[0][0];
    expect(text).toMatch(/new Codex chat/i);
    expect(text).toMatch(/before opening.*app.*project/i);
    expect(text).toMatch(/read the saved security review.*Demo & Co.*app-1/i);
    expect(html).toMatch(/read the saved security review.*Demo &amp; Co.*app-1/i);
    expect(text).not.toMatch(/choose one app|which app to start with/i);
  });

  it("sends only critical findings when both preferences are off", async () => {
    const { run, send } = fixture({
      preference: { ...preferences, emailNotificationsEnabled: false, securityEmailsEnabled: false },
    });
    await run();
    expect(send).toHaveBeenCalledOnce();
    const message = send.mock.calls[0][0];
    expect(message.text).toContain("demo-lib (update to 2.1.0)");
    expect(message.text).not.toMatch(/App code|other-lib/);
  });

  it("honors the security opt-out for a source-only review", async () => {
    const { run, send, delivery } = fixture({
      preference: { ...preferences, securityEmailsEnabled: false },
      apps: [{ ...app, dependencyReviews: [] }],
    });
    await run();
    expect(send).not.toHaveBeenCalled();
    expect(delivery.create).not.toHaveBeenCalled();
  });

  it.each([true, false])("keeps a partial scan with only a coverage gap out of finding emails (enabled=%s)", async enabled => {
    const scanned = { ...nightly.source, findings: [] };
    const partialScan = { ...scanned, mainRevision: "b".repeat(40), checkedAt: "2026-12-02T07:00:00Z",
      complete: false, coverageWarnings: [{ file: "example.py", line: 4, kind: "parse" }] };
    const scan = { ...nightly, source: { ...scanned, partialScan } };
    const { run, send, delivery } = fixture({ apps: [{ ...app, dependencyReviews: [] }], scans: [scan],
      preference: { ...preferences, securityEmailsEnabled: enabled } });
    await run();
    expect(send).not.toHaveBeenCalled();
    expect(delivery.create).not.toHaveBeenCalled();
  });

  it("still emails a warning from the reviewed deployment when a newer partial scan has only a coverage gap", async () => {
    const partialScan = { ...nightly.source, mainRevision: "b".repeat(40), checkedAt: "2026-12-02T07:00:00Z",
      complete: false, findings: [], coverageWarnings: [{ file: "main.py", line: 3, kind: "parse" }] };
    const deployed = { ...app, dependencyReviews: [], securityReview: { checkedAt: now, repositoryUrl: repository,
      results: { revision: sha, source: nightly.source, checks: [], dependency: null } } };
    const scan = { ...nightly, source: { ...nightly.source, partialScan } };
    const { run, send } = fixture({ apps: [deployed], scans: [scan] });
    await run();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].text).toContain("Last reviewed deployment · 1 concern");
  });

  it("does not send clean results or email a former owner", async () => {
    const clean = fixture({ apps: [{ ...app, dependencyReviews: [] }], scans: [] });
    const transferred = fixture({ currentApps: [] });
    const moved = fixture({ currentApps: [{ ...app, repositoryUrl: "https://github.com/example/replacement" }] });
    await clean.run();
    await transferred.run();
    await moved.run();
    expect(clean.send).not.toHaveBeenCalled();
    expect(transferred.send).not.toHaveBeenCalled();
    expect(moved.send).not.toHaveBeenCalled();
  });

  it("checks the seven-day limit again when claiming, even for critical findings", async () => {
    const { run, send, delivery } = fixture({ alreadyClaimed: true });
    await run();
    expect(send).not.toHaveBeenCalled();
    expect(delivery.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        recipientUserId: "owner",
        eventKey: "SECURITY_REVIEW_DIGEST",
        OR: expect.arrayContaining([
          { status: "SENT", sentAt: { gt: new Date("2026-11-24T08:00:00Z") } },
          { status: "PENDING", createdAt: { gt: new Date("2026-11-24T08:00:00Z") } },
        ]),
      }),
      select: { id: true },
    });
    expect(delivery.create).not.toHaveBeenCalled();
  });

  it("holds the weekly slot when SMTP acceptance is unknown", async () => {
    const { run, send, delivery } = fixture();
    send.mockRejectedValueOnce(new Error("Connection closed"));
    await run();
    expect(delivery.update).toHaveBeenCalledWith({
      where: { id: "delivery-1" },
      data: { errorSummary: "SMTP acceptance could not be confirmed." },
    });
  });
});
