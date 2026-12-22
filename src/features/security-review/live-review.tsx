"use client";

import type { FindingControls } from "./finding-keys";
import React from "react";
import { GitHubRefreshButton, useGitHubReviewRefresh } from "./github-refresh";
import { withDependencyReview, type SavedSecurityReview } from "./owner-results";
import { SecurityReviewPanel } from "./panel";
import { isFreshDependencyReview, type DependencyObservation } from "./results";
import { ReviewFreshness } from "./review-freshness";
import type { UpdateControls } from "./update-review";

export function LiveSecurityReview({
  appId,
  ownerAppId,
  findingControls,
  appName,
  repository,
  savedReview,
  cachedDependency,
  asOf,
  applyAction,
  automaticPublishing,
}: {
  appId: string;
  ownerAppId?: string;
  findingControls?: FindingControls;
  appName: string;
  repository: string;
  savedReview: SavedSecurityReview | null;
  cachedDependency: DependencyObservation | null;
  asOf: number;
  applyAction?: UpdateControls["apply"];
  automaticPublishing: boolean;
}) {
  const { result, loading, unavailable, refresh, reason } = useGitHubReviewRefresh(
    appId, repository, !isFreshDependencyReview(cachedDependency, asOf),
  );
  const dependency = result ?? cachedDependency;
  const cachedReview = withDependencyReview(savedReview, cachedDependency);
  const review = result ? withDependencyReview(cachedReview, result) : cachedReview;
  const applyAndRefresh: UpdateControls["apply"] = applyAction && (async (number, head, base) => {
    const outcome = await applyAction(number, head, base);
    if (outcome.applied) refresh();
    return outcome;
  });

  return (
    <>
      <div className="card">
        <ReviewFreshness
          asOf={Math.max(asOf, dependency ? Date.parse(dependency.checkedAt) : 0)}
          githubCheckedAt={dependency?.checkedAt ?? null}
          scanCheckedAt={savedReview?.scanCheckedAt}
        />
        <GitHubRefreshButton reason={reason} loading={loading} unavailable={unavailable} refresh={refresh} />
      </div>
      <SecurityReviewPanel findingControls={findingControls} ownerAppId={ownerAppId} appName={appName} repository={repository} review={review} showDate={false} controls={{
        live: review?.dependencyEvidence === "cached_github" && !loading && !unavailable,
        automaticPublishing,
        apply: applyAndRefresh,
      }} />
    </>
  );
}
