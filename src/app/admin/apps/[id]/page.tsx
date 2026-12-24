import { AdminBackupPanel } from "@/features/database-backups/admin-panel";
import { RemovalStatus } from "@/features/collaboration-invites/removal-status";
import { pendingRevocations } from "@/features/collaboration-invites/remove-collaborator";
import { removeAndReport } from "@/features/collaboration-invites/removal-actions";
import { DependabotStatus } from "@/features/repositories/dependabot-status";
import { getAppPageMetadata } from "@/features/navigation/page-metadata";
import Link from "next/link";
import React from "react";
import {
  addAppCollaboratorAction,
  reassignAppOwnerAction,
} from "@/features/admin/actions";
import { AdminNotAuthorized, getAdminUserIdOrNull } from "@/features/admin/guard";
import { createdDate, StatusBadge, userLabel } from "@/features/admin/status";
import { deleteAppFormAction } from "@/features/app-deletion/actions";
import { azureResources, deletionSnapshot } from "@/features/app-deletion/targets";
import { ConfirmDeleteForm } from "@/features/app-deletion/confirm-delete-form";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import { PublishingRecoveryPanel } from "@/features/admin/publishing-recovery-panel";
import { LoginUpdateNotice } from "@/features/app-details/login-update-notice";
import { getLoginUpdateFramework } from "@/features/app-details/login-update";
import { getImportedLoginReview, needsImportedLoginReview } from "@/features/repository-imports/login-review";
import { buildImportedLoginReviewPrompt } from "@/features/repository-imports/import-login-guidance";
import { LoginReviewPanel } from "@/features/repository-imports/login-review-panel";
import { buildLoginUpdatePrompt } from "@/features/repositories/codex-handoff";
import { prisma } from "@/lib/db";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return getAppPageMetadata(id, "admin");
}

export default async function AdminAppDetailPage({
  params, searchParams,
}: {
  searchParams?: Promise<{ removal?: string; backupResult?: string; backupCursor?: string }>;
  params: Promise<{ id: string }>;
}) {
  const adminUserId = await getAdminUserIdOrNull();

  if (!adminUserId) {
    return <AdminNotAuthorized />;
  }

  const { id } = await params;
  const [request, users] = await Promise.all([
    prisma.appRequest.findUnique({
      where: { id },
      include: {
        template: { select: { slug: true } },
        mcpConfiguration: { select: { applicationObjectId: true } },
        repositoryImport: { select: { sourceRepositoryUrl: true } },
        publishAttempts: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 },
        user: {
          select: { id: true, displayName: true, email: true },
        },
        collaborators: {
          include: {
            user: {
              select: { id: true, displayName: true, email: true },
            },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    }),
    prisma.user.findMany({
      orderBy: [{ displayName: "asc" }, { email: "asc" }],
      select: { id: true, displayName: true, email: true },
    }),
  ]);

  if (!request) {
    return (
      <div className="empty-state">
        <h1 className="empty-state__title">App Not Found</h1>
        <p className="empty-state__desc">
          That app does not exist or has been removed.
        </p>
        <Link href="/admin/apps" className="btn btn--primary-solid">
          Back to Apps
        </Link>
      </div>
    );
  }

  const displayPublishUrl = request.publishUrl ?? request.primaryPublishUrl;
  const loginUpdateFramework = getLoginUpdateFramework(request);
  const loginReview = needsImportedLoginReview(request) ? await getImportedLoginReview({ userId: adminUserId, isAdmin: true }, request.id) : null;
  const isImportedApp = request.sourceOfTruth === "IMPORTED_REPOSITORY";
  const sourceRepositoryUrl = request.repositoryImport?.sourceRepositoryUrl;
  const collaborators = request.collaborators.map((access) => access.user);
  const canDeleteGitHub =
    request.repositoryStatus !== "DELETED" &&
    Boolean(request.repositoryUrl && request.repositoryOwner && request.repositoryName);
  const azure = azureResources(request);
  const canDeleteAzure = azure.length > 0;

  return (
    <>
      <div className="page-header">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: "1rem",
            flexWrap: "wrap",
          }}
        >
          <div>
            <h1>{request.appName}</h1>
            <p>
              Owned by {userLabel(request.user)} · Created{" "}
              {createdDate(request.createdAt)}
            </p>
          </div>
          <Link href={`/download/${request.id}`} className="btn btn--ghost btn--sm">
            App Details
          </Link>
        </div>
      </div>

      {request.repositoryUrl && loginUpdateFramework ? (
        <LoginUpdateNotice
          appRequestId={request.id}
          userId={adminUserId}
          prompt={buildLoginUpdatePrompt({ repositoryUrl: request.repositoryUrl, appName: request.appName, framework: loginUpdateFramework })}
        />
      ) : null}
      {loginReview ? <LoginReviewPanel appId={request.id} review={loginReview} prompt={buildImportedLoginReviewPrompt(request)} /> : null}

      <section className="card">
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
          <StatusBadge label="Generation" status={request.generationStatus} />
          <StatusBadge label="Repository" status={request.repositoryStatus} />
          <StatusBadge label="Published" status={request.publishStatus} />
        </div>

        <div className="status-table" style={{ marginTop: "1rem" }}>
          <div className="status-row">
            <span className="status-row__label">App type</span>
            <span>{isImportedApp ? "Imported app" : "Generated app"}</span>
          </div>
          {isImportedApp && sourceRepositoryUrl ? (
            <div className="status-row">
              <span className="status-row__label">Source repository</span>
              <a
                href={sourceRepositoryUrl}
                target="_blank"
                rel="noreferrer"
                className="meta-link"
              >
                {sourceRepositoryUrl}
              </a>
            </div>
          ) : null}
          <div className="status-row">
            <span className="status-row__label">Owner</span>
            <span>{userLabel(request.user)}</span>
          </div>
          <div className="status-row">
            <span className="status-row__label">Collaborators</span>
            <span>
              {collaborators.length > 0
                ? collaborators.map((user) => user.displayName).join(", ")
                : "None"}
            </span>
          </div>
          {request.repositoryUrl ? (
            <div className="status-row">
              <span className="status-row__label">Repository</span>
              <a
                href={request.repositoryUrl}
                target="_blank"
                rel="noreferrer"
                className="meta-link"
              >
                {request.repositoryUrl.replace("https://github.com/", "")}
              </a>
            </div>
          ) : null}
          {displayPublishUrl ? (
            <div className="status-row">
              <span className="status-row__label">Published</span>
              <a
                href={displayPublishUrl}
                target="_blank"
                rel="noreferrer"
                className="meta-link"
              >
                {displayPublishUrl}
              </a>
            </div>
          ) : null}
        </div>
      </section>

      {request.azureDatabaseName && request.azurePostgresServer && request.publishStatus !== "DELETED" && (
        <AdminBackupPanel appId={request.id} adminId={adminUserId} ownerId={request.userId}
          result={(await searchParams)?.backupResult} cursor={(await searchParams)?.backupCursor} />
      )}

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Publishing recovery</h2>
        <div className="status-table" style={{ marginBottom: "1rem" }}>
          <div className="status-row">
            Support reference:{" "}
            <Link
              href={`/admin/events?q=${encodeURIComponent(request.supportReference)}`}
              className="meta-link"
            >
              {request.supportReference}
            </Link>
          </div>
          <div className="status-row">Publishing setup: {request.publishingSetupStatus}</div>
          {request.publishAttempts?.[0] ? <>
            {request.publishAttempts[0].dispatchReviewAt ? (
              <div className="warning-box">Check GitHub for a deployment matching attempt {request.publishAttempts[0].id} before closing this attempt. CU Launch will not dispatch it again.</div>
            ) : null}
            <div className="status-row">Latest attempt: {request.publishAttempts[0].status} · {request.publishAttempts[0].stage}</div>
            <div className="status-row">Started: {request.publishAttempts[0].startedAt?.toISOString() ?? "Not started"}</div>
            <div className="status-row">Worker heartbeat: {request.publishAttempts[0].workerHeartbeatAt?.toISOString() ?? "No heartbeat recorded"}</div>
            <div className="status-row">Worker lease expires: {request.publishAttempts[0].workerLeaseExpiresAt?.toISOString() ?? "No active lease recorded"}</div>
            {request.publishAttempts[0].githubWorkflowRunUrl ? <a href={request.publishAttempts[0].githubWorkflowRunUrl} target="_blank" rel="noreferrer">View deployment run</a> : null}
          </> : null}
        </div>
        <PublishingRecoveryPanel appRequestId={request.id} />
      </section>

      {request.repositoryStatus === "READY" && <DependabotStatus checks={request.dependabotChecks} />}
      <div className="grid grid--2" style={{ gap: "1rem", marginTop: "1rem" }}>
        <section className="card">
          <h2 style={{ marginBottom: "0.75rem" }}>Collaborators</h2>
          <RemovalStatus appId={request.id} admin pending={await pendingRevocations(request.id)} outcome={(await searchParams)?.removal} />
          <form
            action={addAppCollaboratorAction.bind(null, request.id)}
            className="form-stack"
          >
            <label className="form-group">
              <span className="form-label">Add collaborator</span>
              <select className="form-control" name="userId" required>
                <option value="">Select a user</option>
                {users
                  .filter((user) => user.id !== request.userId)
                  .map((user) => (
                    <option key={user.id} value={user.id}>
                      {userLabel(user)}
                    </option>
                  ))}
              </select>
            </label>
            <div>
              <PendingSubmitButton
                idleLabel="Add Collaborator"
                pendingLabel="Adding..."
                statusText="Adding app collaborator."
                variant="secondary"
                size="sm"
              />
            </div>
          </form>

          {collaborators.length > 0 ? (
            <div className="form-stack" style={{ marginTop: "1rem" }}>
              <p className="section-title">Remove collaborators</p>
              {collaborators.map((user) => (
                <form
                  action={removeAndReport.bind(
                    null,
                    request.id,
                    user.id, true,
                  )}
                  key={user.id}
                >
                  <PendingSubmitButton
                    idleLabel={`Remove ${user.displayName}`}
                    pendingLabel="Removing..."
                    statusText="Removing collaborator."
                    variant="ghost"
                    size="sm"
                  />
                </form>
              ))}
            </div>
          ) : null}
        </section>

        <section className="card">
          <h2 style={{ marginBottom: "0.75rem" }}>Ownership</h2>
          <form
            action={reassignAppOwnerAction.bind(null, request.id)}
            className="form-stack"
          >
            <label className="form-group">
              <span className="form-label">Reassign owner</span>
              <select
                className="form-control"
                name="userId"
                required
                defaultValue=""
              >
                <option value="">Select a new owner</option>
                {users
                  .filter((user) => user.id !== request.userId)
                  .map((user) => (
                    <option key={user.id} value={user.id}>
                      {userLabel(user)}
                    </option>
                  ))}
              </select>
            </label>
            <div>
              <PendingSubmitButton
                idleLabel="Reassign Owner"
                pendingLabel="Reassigning..."
                statusText="Reassigning app owner."
                variant="secondary"
                size="sm"
              />
            </div>
          </form>
        </section>
      </div>

      <section className="card" style={{ marginTop: "1rem" }}>
        <h2 style={{ marginBottom: "0.75rem" }}>Danger Zone</h2>
        <ConfirmDeleteForm
          appName={request.appName}
          snapshot={deletionSnapshot(request)}
          github={canDeleteGitHub ? `${request.repositoryOwner}/${request.repositoryName}` : undefined}
          azure={azure}
          action={deleteAppFormAction.bind(null, request.id)}
          className="form-stack"
        >
          <details className="delete-panel">
            <summary>Delete selected resources</summary>
            <div className="delete-panel__content">
              <fieldset>
                <legend>Resources to delete</legend>
                <label>
                  <input name="deletePortal" type="checkbox" />
                  Remove this app from the portal
                </label>
                {canDeleteGitHub ? (
                  <label>
                    <input name="deleteGithub" type="checkbox" />
                    Delete GitHub repository{" "}
                    <code style={{ fontSize: "0.875em" }}>
                      {request.repositoryOwner}/{request.repositoryName}
                    </code>
                  </label>
                ) : (
                  <p
                    style={{
                      fontSize: "0.875rem",
                      color: "var(--text-muted)",
                      margin: 0,
                    }}
                  >
                    GitHub repository already deleted or not tracked.
                  </p>
                )}
                {canDeleteAzure ? (
                  <label>
                    <input name="deleteAzure" type="checkbox" />
                    <span>
                      Delete Azure deployment — {azure.join(", ")}
                  </span>
                  </label>
                ) : (
                  <p
                    style={{
                      fontSize: "0.875rem",
                      color: "var(--text-muted)",
                      margin: 0,
                    }}
                  >
                    Azure deployment already deleted or not tracked.
                  </p>
                )}
              </fieldset>
              <label>
                <input name="confirmDelete" type="checkbox" required />
                I understand that checked items will be permanently deleted.
              </label>
              <input name="returnTo" type="hidden" value="/admin/apps" />
              <PendingSubmitButton
                idleLabel="Delete Selected Resources"
                pendingLabel="Deleting..."
                statusText="Deleting selected resources."
                variant="danger"
                size="sm"
              />
            </div>
          </details>
        </ConfirmDeleteForm>
      </section>
    </>
  );
}
