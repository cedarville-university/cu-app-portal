// @vitest-environment node
import type { PrismaClient } from "@prisma/client";
import { describe, expect, it, vi } from "vitest";
import { sendSecurityReviewDigests } from "./security-review-digest";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "./preferences";

const now = new Date("2026-12-01T08:00:00Z");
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
  appName: "Demo & Co",
  repositoryUrl: repository,
  securityReview: null,
  dependencyReviews: [{ repository, dependency }],
};
const nightly = {
  repository,
  successfulSha: sha,
  source: {
    mainRevision: sha, complete: true, checkedAt: now.toISOString(), scannedFiles: 4,
    findings: [{ severity: "WARNING", rule: "example", file: "private.ts", line: 12 }],
  },
};

function fixture({
  preference = preferences, apps = [app], scans = [nightly], alreadyClaimed = false,
  currentApps = apps,
}: {
  preference?: typeof preferences;
  apps?: (typeof app)[];
  scans?: (typeof nightly)[];
  alreadyClaimed?: boolean;
  currentApps?: (typeof app)[];
} = {}) {
  const delivery = {
    findFirst: vi.fn().mockResolvedValue(alreadyClaimed ? { id: "other-claim" } : null),
    create: vi.fn().mockResolvedValue({ id: "delivery-1" }),
    update: vi.fn().mockResolvedValue({}),
  };
  const db = {
    user: {
      findMany: vi.fn().mockResolvedValue([{ id: "owner", appRequests: apps }]),
      findUnique: vi.fn().mockResolvedValue({
        email: "owner@example.edu", displayName: "Owner", notificationPreference: preference,
        appRequests: currentApps,
      }),
    },
    $queryRaw: vi.fn().mockResolvedValue([{ id: "owner" }]),
    nightlyRepositoryScan: { findMany: vi.fn().mockResolvedValue(scans) },
    notificationDelivery: delivery,
    $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback(db)),
  };
  const send = vi.fn().mockResolvedValue({ provider: "smtp", providerMessageId: "message-1" });
  const run = () => sendSecurityReviewDigests(db as unknown as PrismaClient, { send }, "https://portal.example.edu/", () => now);
  return { delivery, send, run, db };
}

describe("security review digests", () => {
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
    expect(message.text).toContain("Check that the open project matches the GitHub repository");
    expect(message.text).toContain("Ask for my approval before committing, pushing, merging, or publishing.");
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

  it("does not send clean results or email a former owner", async () => {
    const clean = fixture({ apps: [{ ...app, dependencyReviews: [] }], scans: [] });
    const transferred = fixture({ currentApps: [] });
    await clean.run();
    await transferred.run();
    expect(clean.send).not.toHaveBeenCalled();
    expect(transferred.send).not.toHaveBeenCalled();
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
