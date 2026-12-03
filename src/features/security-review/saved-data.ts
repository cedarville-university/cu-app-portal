import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getDependencyReviewRecord, getDependencyReviewTime } from "@/features/security-review/dependency-cache";
import { ownerSecurityReview } from "@/features/security-review/owner-results";
import { savedDependencyObservation } from "@/features/security-review/results";
import { enrolledRepository } from "@/features/security-review/update-service";

export const securityReviewFields = {
  id: true,
  repositoryUrl: true,
  repositoryStatus: true,
  repositoryOwner: true,
  repositoryName: true,
  lastPublishedAt: true,
  publishedAt: true,
  securityReview: { select: { checkedAt: true, repositoryUrl: true, results: true, findingHistory: true } },
} satisfies Prisma.AppRequestSelect;

export async function getAppSecurityData(
  app: Prisma.AppRequestGetPayload<{ select: typeof securityReviewFields }>,
  section: "overview" | "security",
) {
  const repository = app.repositoryUrl;
  const canRefresh = Boolean(repository && enrolledRepository(app));
  const [nightly, cached, cachedTime] = await Promise.all([
    repository && app.repositoryStatus === "READY"
      ? prisma.nightlyRepositoryScan.findUnique({
        where: { repository: repository.toLowerCase() },
        select: { successfulSha: true, source: true, lastFindingAt: true, targetSha: true, lease: true, lastError: true },
      })
      : null,
    repository && section === "security" ? getDependencyReviewRecord(app.id, repository) : null,
    repository && section === "overview" ? getDependencyReviewTime(app.id, repository) : null,
  ]);
  const dependency = savedDependencyObservation(cached);
  return {
    canRefresh,
    dependency,
    githubCheckedAt: dependency?.checkedAt ?? cachedTime,
    savedReview: ownerSecurityReview(repository, app.securityReview, nightly, {
      dependencyLastFindingAt: cached?.lastFindingAt?.toISOString(),
      lastPublishedAt: app.lastPublishedAt ?? app.publishedAt,
    }),
  };
}
