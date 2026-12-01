import { Prisma, type PrismaClient } from "@prisma/client";
import { ownerSecurityReview, withDependencyReview } from "@/features/security-review/owner-results";
import { needsAttention, reviewResults, type ReviewResults } from "@/features/security-review/results";
import type { Mailer } from "./mailer";
import { canReceiveNotificationCategory } from "./preferences";
import { isCritical, renderSecurityReviewEmail, type SecurityReviewDigestApp } from "./security-review-email";

const eventKey = "SECURITY_REVIEW_DIGEST";
const week = 7 * 24 * 60 * 60_000;
const retryDelay = 60 * 60_000;
const batchSize = 5;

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

async function claimDigest(db: PrismaClient, userId: string, apps: SecurityReviewDigestApp[], clock: () => Date) {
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
          where: { id: { in: apps.map(({ id }) => id) }, repositoryStatus: "READY" },
          select: { id: true, repositoryUrl: true },
        },
      },
    });
    if (!recipient) return null;
    const currentRepositories = new Map(recipient.appRequests.map((app) => [app.id, app.repositoryUrl]));
    const permitted = canReceiveNotificationCategory(recipient.notificationPreference, "SECURITY");
    const included = apps
      .filter((app) => currentRepositories.get(app.id) === app.repository)
      .map((app) => permitted ? app : { ...app, results: criticalFindings(app.results) })
      .filter((app) => needsAttention(app.results));
    if (!included.length) return null;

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
) {
  const summary = { sent: 0, failed: 0 };
  const ready = { repositoryStatus: "READY", repositoryUrl: { not: null } } as const;
  const owners = await db.user.findMany({
    where: { appRequests: { some: ready }, notificationDeliveries: { none: recentDelivery(clock()) } },
    orderBy: { id: "asc" },
    select: {
      id: true,
      appRequests: {
        where: ready,
        orderBy: { id: "asc" },
        select: {
          id: true, appName: true, repositoryUrl: true,
          securityReview: { select: { checkedAt: true, repositoryUrl: true, results: true } },
          dependencyReviews: { select: { repository: true, dependency: true } },
        },
      },
    },
  });
  const repositories = [...new Set(owners.flatMap(({ appRequests }) =>
    appRequests.flatMap(({ repositoryUrl }) => repositoryUrl ? [repositoryUrl.toLowerCase()] : []),
  ))];
  if (!repositories.length) return summary;
  const scans = await db.nightlyRepositoryScan.findMany({
    where: { repository: { in: repositories } },
    select: { repository: true, successfulSha: true, source: true },
  });
  const scansByRepository = new Map(scans.map((scan) => [scan.repository, scan]));

  for (const owner of owners) {
    const apps = owner.appRequests.flatMap((app): SecurityReviewDigestApp[] => {
      if (!app.repositoryUrl) return [];
      const repository = app.repositoryUrl.toLowerCase();
      const saved = ownerSecurityReview(app.repositoryUrl, app.securityReview, scansByRepository.get(repository) ?? null);
      const cached = app.dependencyReviews.find((review) => review.repository === repository);
      const parsed = reviewResults.shape.dependency.unwrap().safeParse(cached?.dependency);
      const previousCheck = saved?.results.dependency?.checkedAt;
      const review = parsed.success && (!previousCheck || Date.parse(parsed.data.checkedAt) >= Date.parse(previousCheck))
        ? withDependencyReview(saved, parsed.data)
        : saved;
      return review && needsAttention(review.results)
        ? [{ id: app.id, name: app.appName, repository: app.repositoryUrl, ...review }]
        : [];
    });
    if (!apps.length) continue;
    const claim = await claimDigest(db, owner.id, apps, clock);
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
    if (summary.sent + summary.failed >= batchSize) break;
  }
  return summary;
}
