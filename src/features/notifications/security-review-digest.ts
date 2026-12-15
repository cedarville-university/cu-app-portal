import { Prisma, type PrismaClient } from "@prisma/client";
import { filterFindings, reviewedFields, reviewedKeys } from "../security-review/finding-keys";
import { refreshDependencyReview } from "@/features/security-review/dependency-cache";
import { securityReviewDisposition } from "@/features/security-review/disposition";
import { ownerSecurityReview, withDependencyReview } from "@/features/security-review/owner-results";
import { hasSecurityFindings, isFreshDependencyReview, savedDependencyObservation, type ReviewResults } from "@/features/security-review/results";
import { securityReviewFields } from "@/features/security-review/saved-data";
import { enrolledRepository } from "@/features/security-review/update-service";
import type { Mailer } from "./mailer";
import { canReceiveNotificationCategory } from "./preferences";
import { isCritical, renderSecurityReviewEmail, type SecurityReviewDigestApp } from "./security-review-email";

const eventKey = "SECURITY_REVIEW_DIGEST";
const week = 7 * 24 * 60 * 60_000;
const retryDelay = 60 * 60_000;
const batchSize = 5;
const ownerPageSize = 25;
// Each GitHub read has a ten-second deadline. The recovery job also runs the nightly scanner and SMTP.
const refreshLimit = 6;
const refreshConcurrency = 2;

const appFields = {
  ...securityReviewFields,
  ...reviewedFields,
  appName: true,
  dependencyReviews: { select: { repository: true, dependency: true } },
} satisfies Prisma.AppRequestSelect;
type DigestRegistration = Prisma.AppRequestGetPayload<{ select: typeof appFields }>;
type NightlyScan = NonNullable<Parameters<typeof ownerSecurityReview>[2]>;
const ready = { repositoryStatus: "READY", repositoryUrl: { not: null } } as const;

function recentDelivery(now: Date): Prisma.NotificationDeliveryWhereInput {
  const weekAgo = new Date(now.getTime() - week);
  return {
    eventKey,
    OR: [
      { status: "SENT", sentAt: { gt: weekAgo } },
      { status: "PENDING", createdAt: { gt: weekAgo } },
      { status: "FAILED", updatedAt: { gt: new Date(now.getTime() - retryDelay) } },
    ],
  };
}

function criticalFindings(results: ReviewResults): ReviewResults {
  const { dependency, source, deployedSource } = results;
  return {
    ...results,
    dependency: dependency && { ...dependency, alerts: dependency.alerts.filter(isCritical) },
    source: source && { ...source, findings: source.findings.filter(isCritical) },
    deployedSource: deployedSource && { ...deployedSource, findings: deployedSource.findings.filter(isCritical) },
    checks: [],
  };
}

async function nightlyScans(db: Prisma.TransactionClient, apps: DigestRegistration[]) {
  const repositories = [...new Set(apps.flatMap(({ repositoryUrl }) => repositoryUrl ? [repositoryUrl.toLowerCase()] : []))];
  const scans = await db.nightlyRepositoryScan.findMany({
    where: { repository: { in: repositories } },
    select: { repository: true, successfulSha: true, source: true },
  });
  return new Map(scans.map(scan => [scan.repository, scan]));
}

function affectedApps(apps: DigestRegistration[], scans: Map<string, NightlyScan>, permitted: boolean) {
  return apps.flatMap(app => {
    if (!app.repositoryUrl) return [];
    const repository = app.repositoryUrl.toLowerCase();
    const saved = ownerSecurityReview(app.repositoryUrl, app.securityReview, scans.get(repository) ?? null, {
      lastPublishedAt: app.lastPublishedAt ?? app.publishedAt,
    });
    const cached = app.dependencyReviews.find(review => review.repository === repository);
    const review = withDependencyReview(saved, savedDependencyObservation(cached ?? null));
    if (!review) return [];
    const reviewed = new Set(reviewedKeys(app));
    const open = filterFindings(review.results, key => !reviewed.has(key));
    const results = permitted ? open : criticalFindings(open);
    const candidate = {
      id: app.id, name: app.appName, repository: app.repositoryUrl, checkedAt: review.checkedAt,
      lastPublishedAt: review.lastPublishedAt, results, github: enrolledRepository(app),
    };
    return warrantsDigest(candidate) ? [candidate] : [];
  });
}

function warrantsDigest(app: SecurityReviewDigestApp) {
  return hasSecurityFindings(app.results) && securityReviewDisposition(app).state === "OPEN";
}

type AffectedApp = ReturnType<typeof affectedApps>[number];

function staleAlerts(app: AffectedApp, now: Date) {
  const dependency = app.results.dependency;
  return dependency !== null && dependency.alerts.length > 0 && !isFreshDependencyReview(dependency, now.getTime());
}

function digestEvidence(app: AffectedApp, attempted: Set<string>, now: Date): SecurityReviewDigestApp {
  if (!staleAlerts(app, now)) return app;
  if (!app.github) return { ...app, dependencyRecheck: "unavailable" };
  if (attempted.has(app.id)) return { ...app, dependencyRecheck: "failed" };
  // The worker reached its read limit or the receipt changed since selection. Keep the app link
  // alongside other findings, but a pending check cannot trigger a digest or repeat old alerts.
  return { ...app, dependencyRecheck: "pending", results: { ...app.results, dependency: null } };
}

async function claimDigest(
  db: PrismaClient, userId: string, apps: DigestRegistration[], attempted: Set<string>, clock: () => Date,
) {
  return db.$transaction(async (tx) => {
    // Serialize digest reservations for this recipient, including across worker executions.
    const [locked] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE SKIP LOCKED`;
    if (!locked) return null;

    const previous = await tx.notificationDelivery.findFirst({
      where: { recipientUserId: userId, ...recentDelivery(clock()) },
      select: { id: true },
    });
    if (previous) return null;

    const recipient = await tx.user.findUnique({
      where: { id: userId },
      select: {
        displayName: true,
        email: true,
        notificationPreference: true,
        appRequests: {
          where: { id: { in: apps.map(({ id }) => id) }, ...ready },
          select: appFields,
        },
      },
    });
    if (!recipient) return null;
    const previousRepositories = new Map(apps.map(app => [app.id, app.repositoryUrl]));
    const current = recipient.appRequests.filter(app => previousRepositories.get(app.id) === app.repositoryUrl);
    const permitted = canReceiveNotificationCategory(recipient.notificationPreference, "SECURITY");
    const scans = await nightlyScans(tx, current);
    const now = clock();
    const included = affectedApps(current, scans, permitted).map(app => digestEvidence(app, attempted, now));
    if (!included.some(warrantsDigest)) return null;

    // Reserve before contacting SMTP. An interrupted send keeps its slot because
    // the server may have accepted the message before the worker stopped.
    const delivery = await tx.notificationDelivery.create({
      data: {
        recipientUserId: userId, recipientEmail: recipient.email, eventKey,
        category: "SECURITY", status: "PENDING", provider: "smtp", createdAt: clock(),
      },
      select: { id: true },
    });
    return { delivery, recipient, included };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

async function* eligibleOwners(db: PrismaClient, clock: () => Date) {
  let after: string | undefined;
  do {
    const page = await db.user.findMany({
      where: {
        ...(after ? { id: { gt: after } } : {}), appRequests: { some: ready },
        notificationDeliveries: { none: recentDelivery(clock()) },
      },
      take: ownerPageSize, orderBy: { id: "asc" },
      select: {
        id: true, notificationPreference: true,
        appRequests: { where: ready, orderBy: { id: "asc" }, select: appFields },
      },
    });
    if (!page.length) return;
    const scans = await nightlyScans(db, page.flatMap(owner => owner.appRequests));
    for (const owner of page) yield { owner, scans };
    after = page.length === ownerPageSize ? page[page.length - 1].id : undefined;
  } while (after);
}

function smtpRejected(error: unknown) {
  if (!error || typeof error !== "object") return false;
  return ("command" in error && error.command === "CONN") ||
    ("responseCode" in error && typeof error.responseCode === "number" &&
      error.responseCode >= 400 && error.responseCode <= 599);
}

export async function sendSecurityReviewDigests(
  db: PrismaClient,
  mailer: Mailer,
  appUrl: string,
  clock = () => new Date(),
  refresh = refreshDependencyReview,
) {
  const summary = { sent: 0, failed: 0 };
  let refreshesLeft = refreshLimit;
  for await (const { owner, scans } of eligibleOwners(db, clock)) {
    if (!refreshesLeft || summary.sent + summary.failed >= batchSize) break;
    const permitted = canReceiveNotificationCategory(owner.notificationPreference, "SECURITY");
    const apps = affectedApps(owner.appRequests, scans, permitted);
    if (!apps.length) continue;
    const now = clock();
    const rechecks = apps.flatMap(app => app.github && staleAlerts(app, now)
      ? [{ id: app.id, url: app.repository, repo: app.github }] : []).slice(0, refreshesLeft);
    refreshesLeft -= rechecks.length;
    for (let i = 0; i < rechecks.length; i += refreshConcurrency) {
      // An unavailable GitHub read leaves the last successful receipt and all other sources intact.
      await Promise.allSettled(rechecks.slice(i, i + refreshConcurrency).map(({ id, url, repo }) => refresh(id, url, repo, false)));
    }
    const claim = await claimDigest(db, owner.id, owner.appRequests, new Set(rechecks.map(app => app.id)), clock);
    if (!claim) continue;
    const { delivery, recipient, included } = claim;
    const message = renderSecurityReviewEmail(appUrl, recipient.displayName, included);
    const where = { id: delivery.id };
    let result;
    try {
      result = await mailer.send({ to: recipient.email, ...message });
    } catch (error) {
      await db.notificationDelivery.update({
        where,
        data: smtpRejected(error)
          ? { status: "FAILED", errorSummary: "SMTP rejected the security review email." }
          : { errorSummary: "SMTP acceptance could not be confirmed." },
      });
      summary.failed++;
    }
    if (result) {
      await db.notificationDelivery.update({
        where,
        data: { status: "SENT", sentAt: clock(), providerMessageId: result.providerMessageId },
      });
      summary.sent++;
    }
  }
  return summary;
}
