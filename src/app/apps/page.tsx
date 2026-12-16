import { publishedUrl } from "@/features/app-requests/published-url";
import type { Metadata } from "next";
import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { LaunchRocketIcon } from "@/components/launch-rocket-icon";
import { appListWhereForUser } from "@/features/app-requests/access";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { getEffectivePublishingSetupStatus } from "@/features/publishing/setup/status";
import { getLaunchShareUrl, getLaunchTarget } from "@/features/launch-links/links";
import { AppShortUrl } from "@/features/launch-links/short-url";
import { prisma } from "@/lib/db";

function appInitials(appName: string) {
  return appName
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
}

function appStatus(publishStatus: string, publishingSetupStatus: string) {
  if (publishStatus === "DELETED") return { label: "Deployment removed", variant: "setup" } as const;
  if (publishStatus === "SUCCEEDED") {
    return { label: "Live", variant: "live" } as const;
  }

  const setupStatus = getEffectivePublishingSetupStatus({
    publishStatus,
    publishingSetupStatus,
  });

  if (
    publishStatus === "FAILED" ||
    setupStatus === "NEEDS_REPAIR" ||
    setupStatus === "BLOCKED"
  ) {
    return { label: "Needs attention", variant: "attention" } as const;
  }

  return { label: "In setup", variant: "setup" } as const;
}

function formatUpdatedDate(date: Date) {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "America/New_York",
  }).format(date);
}

function ExternalLinkIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <path d="M9 2h5v5M14 2 7 9" />
      <path d="M12 9v4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h4" />
    </svg>
  );
}

export const metadata: Metadata = { title: "My Apps" };

export default async function MyAppsPage({ searchParams }: {
  searchParams?: Promise<{ page?: string }>;
} = {}) {
  const rawPage = (await searchParams)?.page;
  const page = rawPage && /^[1-9]\d{0,5}$/.test(rawPage) ? Number(rawPage) : 1;
  const pageSize = 50;
  const userId = await getCurrentUserIdOrNull();

  if (!userId) {
    redirect("/");
  }

  const appRequests = await prisma.appRequest.findMany({
    where: appListWhereForUser(userId),
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * pageSize, take: pageSize + 1,
    select: {
      id: true, userId: true, appName: true, repositoryUrl: true, publishStatus: true, publishingSetupStatus: true, updatedAt: true,
      publishUrl: true, primaryPublishUrl: true, publishWarningSummary: true,
      lastPublishedAt: true, publishedAt: true, azureWebAppName: true, azureDefaultHostName: true,
      template: { select: { slug: true } }, launchAlias: { select: { alias: true } },
    },
  });

  return (
    <main className="my-apps-page">
      <div className="page-header my-apps-page__header">
        <div>
          <h1>My Apps</h1>
          <p>Manage and monitor your launched applications.</p>
        </div>
        <Link href="/onboarding" className="btn btn--primary-solid my-apps-page__launch">
          <LaunchRocketIcon />
          Launch Your App
        </Link>
      </div>

      {appRequests.length === 0 && page > 1 ? <p>No more apps on this page.</p> : appRequests.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state__icon">📦</div>
          <div className="empty-state__title">No apps yet</div>
          <p className="empty-state__desc">
            Start with a template, import an app from GitHub, or bring one from your computer.
          </p>
        </div>
      ) : (
        <ul className="my-apps-list">
          {appRequests.slice(0, pageSize).map((request) => {
            const publishUrl = publishedUrl(request);
            const removed = request.publishStatus === "DELETED";
            const status = appStatus(
              request.publishStatus,
              request.publishingSetupStatus,
            );
            const actionHref =
              removed || request.publishStatus === "SUCCEEDED"
                ? `/download/${request.id}`
                : `/onboarding/${request.id}`;

            return (
              <li className="my-app-row" key={request.id}>
                <span className="my-app-row__icon" aria-hidden="true">
                  {appInitials(request.appName)}
                </span>
                <div className="my-app-row__details">
                  <h2 className="my-app-row__name">
                    <Link href={`/download/${request.id}`}>{request.appName}</Link>
                  </h2>
                  {publishUrl ? (
                    <a
                      className="my-app-row__url"
                      aria-label="Published app URL"
                      href={publishUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {publishUrl}
                    </a>
                  ) : (
                    <span className="my-app-row__url my-app-row__url--empty">
                      {removed ? "No active deployment" : "App URL available after publishing"}
                    </span>
                  )}
                  {request.launchAlias && getLaunchTarget(request) ? (
                    <AppShortUrl appName={request.appName} url={getLaunchShareUrl(request.launchAlias.alias)} />
                  ) : null}
                  {request.publishStatus === "SUCCEEDED" && request.publishWarningSummary ? (
                    <p className="warning-box">{request.publishWarningSummary}</p>
                  ) : null}
                  <p className="my-app-row__updated">
                    Updated {formatUpdatedDate(request.updatedAt)} · App ID <code style={{overflowWrap: "anywhere"}}>{request.id}</code>
                  </p>
                </div>
                <span
                  className={`my-app-row__status my-app-row__status--${status.variant}`}
                  aria-label={`Status: ${status.label}`}
                >
                  <span aria-hidden="true" className="my-app-row__status-dot" />
                  {status.label}
                </span>
                <div className="my-app-row__actions">
                  {request.publishStatus === "SUCCEEDED" && publishUrl ? (
                    <a
                      className="btn btn--ghost my-app-row__open"
                      href={publishUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open app <ExternalLinkIcon />
                    </a>
                  ) : (
                    <Link
                      className="btn btn--ghost my-app-row__open"
                      href={actionHref}
                    >
                      {removed || request.publishStatus === "SUCCEEDED"
                        ? "App details"
                        : "Continue Setup"}
                    </Link>
                  )}
                  <details className="my-app-row__menu">
                    <summary aria-label={`More options for ${request.appName}`}>
                      <span aria-hidden="true">···</span>
                    </summary>
                    <div className="my-app-row__menu-items">
                      <Link href={`/download/${request.id}`}>App details</Link>
                      {request.userId === userId && <Link href={`/download/${request.id}?section=support`}>Support and deletion</Link>}
                      {request.repositoryUrl ? (
                        <a
                          aria-label="GitHub repository"
                          href={request.repositoryUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          GitHub repository
                        </a>
                      ) : null}
                    </div>
                  </details>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {(page > 1 || appRequests.length > pageSize) && <nav aria-label="App pages">
        {page > 1 && <Link className="btn btn--ghost" href={`/apps?page=${page - 1}`}>Previous apps</Link>}
        {appRequests.length > pageSize && <Link className="btn btn--ghost" href={`/apps?page=${page + 1}`}>Next apps</Link>}
      </nav>}
    </main>
  );
}
