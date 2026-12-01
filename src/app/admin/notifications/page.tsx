import type { Metadata } from "next";
import Link from "next/link";
import React from "react";
import type { NotificationCategory, NotificationDeliveryStatus, NotificationEventKey, Prisma } from "@prisma/client";
import { AdminNotAuthorized, getAdminUserIdOrNull } from "@/features/admin/guard";
import { Pagination } from "@/features/admin/pagination";
import { ADMIN_PAGE_SIZE, clampPage, parsePage, parseSearch } from "@/features/admin/query-params";
import { formatDateTime, type BadgeVariant } from "@/features/admin/status";
import { prisma } from "@/lib/db";
import styles from "./notification-log.module.css";

const basePath = "/admin/notifications";
const eastern = "America/New_York";
const categories: Record<NotificationCategory, string> = {
  SECURITY: "Security review",
  COLLABORATION: "Collaboration",
  APP_LIFECYCLE: "App lifecycle",
  PUBLISHING: "Publishing",
};

const statuses: Record<NotificationDeliveryStatus, { label: string; variant: BadgeVariant }> = {
  SENT: { label: "Sent", variant: "success" },
  FAILED: { label: "Failed", variant: "error" },
  PENDING: { label: "Pending", variant: "warning" },
  SKIPPED: { label: "Skipped", variant: "default" },
};

const eventLabels: Record<NotificationEventKey, string> = {
  SECURITY_REVIEW_DIGEST: "Security review digest",
  COLLABORATION_INVITE_SENT: "Collaboration invitation",
  COLLABORATION_INVITE_ACCEPTED: "Collaboration invitation accepted",
  COLLABORATION_INVITE_REVOKED: "Collaboration invitation revoked",
  APP_SHARED: "App shared",
  COLLABORATOR_REMOVED: "Collaborator removed",
  APP_CREATED: "App created",
  EXISTING_APP_IMPORTED: "Existing app imported",
  REPOSITORY_READY: "Repository ready",
  REPOSITORY_FAILED: "Repository setup failed",
  APP_DELETED: "App deleted",
  PUBLISHING_SETUP_NEEDS_REPAIR: "Publishing setup needs repair",
  PUBLISHING_SETUP_BLOCKED: "Publishing setup blocked",
  PUBLISH_SUCCEEDED: "Publish succeeded",
  PUBLISH_FAILED: "Publish failed",
  OWNER_REASSIGNED: "App owner changed",
};

function filterValue<Key extends string>(value: string | string[] | undefined, options: Record<Key, unknown>) {
  return typeof value === "string" && Object.hasOwn(options, value) ? value as Key : undefined;
}

export const metadata: Metadata = { title: "Admin Notification Log" };

export default async function AdminNotificationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await getAdminUserIdOrNull())) return <AdminNotAuthorized />;

  const params = await searchParams;
  const q = parseSearch(params.q);
  const category = filterValue(params.category, categories);
  const status = filterValue(params.status, statuses);
  const filters = { ...(q && { q }), ...(category && { category }), ...(status && { status }) };
  const hasFilters = Boolean(q || category || status);
  const where: Prisma.NotificationDeliveryWhereInput = {
    ...(q && { recipientEmail: { contains: q, mode: "insensitive" } }),
    ...(category && { category }),
    ...(status && { status }),
  };
  const totalCount = await prisma.notificationDelivery.count({ where });
  const page = clampPage(parsePage(params.page), totalCount);
  const deliveries = await prisma.notificationDelivery.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * ADMIN_PAGE_SIZE,
    take: ADMIN_PAGE_SIZE,
    select: {
      id: true,
      eventKey: true,
      status: true,
      recipientEmail: true,
      recipientUserId: true,
      createdAt: true,
      sentAt: true,
      providerMessageId: true,
      errorSummary: true,
      appRequest: { select: { id: true, appName: true } },
    },
  });

  return (
    <>
      <div className="page-header">
        <h1>Notification Log</h1>
        <p>Track CU Launch email notifications. Sent means the mail server accepted the message.</p>
      </div>

      <form
        method="get"
        action={basePath}
        className="card"
        style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", gap: "0.75rem", marginBottom: "1rem" }}
      >
        <label className="form-group" style={{ flex: "1 1 14rem" }}>
          <span className="form-label">Recipient email</span>
          <input className="form-control" type="search" name="q" defaultValue={q ?? ""} />
        </label>
        <label className="form-group">
          <span className="form-label">Category</span>
          <select className="form-control" name="category" defaultValue={category ?? ""}>
            <option value="">All categories</option>
            {Object.entries(categories).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label className="form-group">
          <span className="form-label">Delivery status</span>
          <select className="form-control" name="status" defaultValue={status ?? ""}>
            <option value="">All statuses</option>
            {Object.entries(statuses).map(([value, { label }]) => (
              <option key={value} value={value}>{value === "PENDING" ? "Pending or unconfirmed" : label}</option>
            ))}
          </select>
        </label>
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
          <button className="btn btn--secondary btn--sm" type="submit">Apply filters</button>
          {hasFilters ? <Link href={basePath} className="btn btn--ghost btn--sm">Clear</Link> : null}
        </div>
      </form>

      {deliveries.length === 0 ? (
        <div className="empty-state">
          <p className="empty-state__desc">
            {hasFilters ? "No notifications match your filters." : "No notifications have been recorded yet."}
          </p>
        </div>
      ) : (
        <div className="card" role="region" aria-label="Email delivery history" tabIndex={0} style={{ overflowX: "auto" }}>
          <table role="table" className={`data-table ${styles.table}`}>
            <thead>
              <tr>
                <th scope="col">Recorded (Eastern)</th>
                <th scope="col">Recipient</th>
                <th scope="col">Notification</th>
                <th scope="col">Status</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {deliveries.map((delivery) => {
                const { variant, label } = statuses[delivery.status];
                const unconfirmed = delivery.status === "PENDING" && delivery.errorSummary;
                const hasDetails = delivery.sentAt || delivery.providerMessageId || delivery.errorSummary;

                return (
                  <tr key={delivery.id} role="row">
                    <td role="cell" className={styles.recorded}>
                      <time dateTime={delivery.createdAt.toISOString()}>{formatDateTime(delivery.createdAt, eastern)}</time>
                    </td>
                    <td role="cell" className={styles.recipient}>
                      {delivery.recipientUserId ? (
                        <Link href={`/admin/users/${delivery.recipientUserId}`} className="meta-link">
                          {delivery.recipientEmail}
                        </Link>
                      ) : delivery.recipientEmail}
                    </td>
                    <td role="cell" className={styles.notification}>
                      {eventLabels[delivery.eventKey]}
                      {delivery.appRequest ? (
                        <div>
                          <Link href={`/admin/apps/${delivery.appRequest.id}`} className="meta-link">
                            {delivery.appRequest.appName}
                          </Link>
                        </div>
                      ) : null}
                    </td>
                    <td role="cell" className={styles.status}>
                      <span className={`badge badge--${variant}`}>{unconfirmed ? "Unconfirmed" : label}</span>
                    </td>
                    <td role="cell" className={styles.detailsCell}>
                      {hasDetails ? (
                        <details className={styles.details}>
                          <summary>View details</summary>
                          {delivery.sentAt ? (
                            <div>
                              Accepted at{" "}
                              <time dateTime={delivery.sentAt.toISOString()}>{formatDateTime(delivery.sentAt, eastern)}</time>
                            </div>
                          ) : null}
                          {delivery.providerMessageId ? <div>Message ID <code>{delivery.providerMessageId}</code></div> : null}
                          {delivery.errorSummary ? <div>{delivery.errorSummary}</div> : null}
                        </details>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Pagination page={page} totalCount={totalCount} basePath={basePath} params={filters} />
    </>
  );
}
