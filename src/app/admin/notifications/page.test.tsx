import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAdminUserIdOrNull } from "@/features/admin/guard";
import { prisma } from "@/lib/db";
import AdminNotificationsPage from "./page";

vi.mock("@/features/admin/guard", () => ({
  getAdminUserIdOrNull: vi.fn(),
  AdminNotAuthorized: () => <div>Not Authorized</div>,
}));
vi.mock("@/lib/db", () => ({
  prisma: { notificationDelivery: { count: vi.fn(), findMany: vi.fn() } },
}));

// Specialize the generic Prisma method to the projection used by this page.
const findDeliveries = vi.mocked(prisma.notificationDelivery.findMany<{
  select: {
    id: true;
    eventKey: true;
    status: true;
    recipientEmail: true;
    recipientUserId: true;
    createdAt: true;
    sentAt: true;
    providerMessageId: true;
    errorSummary: true;
    appRequest: { select: { id: true; appName: true } };
  };
}>);

const createdAt = new Date("2026-12-01T14:00:00Z");
const sentAt = new Date("2026-12-01T14:01:00Z");
const sent = {
  id: "delivery-1",
  eventKey: "SECURITY_REVIEW_DIGEST" as const,
  status: "SENT" as const,
  recipientEmail: "owner@cedarville.edu",
  recipientUserId: "owner-1",
  createdAt,
  sentAt,
  providerMessageId: "<test-message@example.edu>",
  errorSummary: null,
  appRequest: null,
};

describe("AdminNotificationsPage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getAdminUserIdOrNull).mockResolvedValue("admin-1");
    vi.mocked(prisma.notificationDelivery.count).mockResolvedValue(0);
    findDeliveries.mockResolvedValue([]);
  });
  afterEach(cleanup);

  it("checks the admin role before querying delivery records", async () => {
    vi.mocked(getAdminUserIdOrNull).mockResolvedValue(null);

    render(await AdminNotificationsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText("Not Authorized")).toBeInTheDocument();
    expect(prisma.notificationDelivery.count).not.toHaveBeenCalled();
    expect(prisma.notificationDelivery.findMany).not.toHaveBeenCalled();
  });

  it("renders the digest and its delivery details, including an uncertain send", async () => {
    vi.mocked(prisma.notificationDelivery.count).mockResolvedValue(2);
    findDeliveries.mockResolvedValue([
      sent,
      {
        ...sent,
        id: "delivery-2",
        eventKey: "PUBLISH_SUCCEEDED",
        status: "PENDING",
        recipientEmail: "former-owner@cedarville.edu",
        recipientUserId: null,
        appRequest: { id: "app-1", appName: "Campus Events" },
        sentAt: null,
        providerMessageId: null,
        errorSummary: "SMTP acceptance could not be confirmed.",
      },
    ]);

    render(await AdminNotificationsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByRole("heading", { name: "Notification Log" })).toBeInTheDocument();
    const digest = screen.getByRole("row", { name: /Security review digest/i });
    expect(within(digest).getByRole("link", { name: "owner@cedarville.edu" }))
      .toHaveAttribute("href", "/admin/users/owner-1");
    expect(within(digest).getByText("Sent", { exact: true })).toBeInTheDocument();
    expect(within(digest).getByText("<test-message@example.edu>")).toBeInTheDocument();
    expect(within(digest).getByText(/9:01 AM/)).toHaveAttribute("datetime", sentAt.toISOString());
    expect(screen.getByRole("link", { name: "Campus Events" })).toHaveAttribute("href", "/admin/apps/app-1");
    expect(screen.getByText("Unconfirmed", { exact: true })).toBeInTheDocument();
    expect(screen.getByText("SMTP acceptance could not be confirmed.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "former-owner@cedarville.edu" })).toBeNull();
  });

  it("filters records and preserves the filters in pagination", async () => {
    vi.mocked(prisma.notificationDelivery.count).mockResolvedValue(51);
    findDeliveries.mockResolvedValue([
      { ...sent, sentAt: null, status: "FAILED", errorSummary: "SMTP rejected the security review email." },
    ]);
    const where = {
      recipientEmail: { contains: "owner@", mode: "insensitive" },
      category: "SECURITY",
      status: "FAILED",
    };

    render(await AdminNotificationsPage({
      searchParams: Promise.resolve({ q: " owner@ ", category: "SECURITY", status: "FAILED", page: "2" }),
    }));

    expect(prisma.notificationDelivery.count).toHaveBeenCalledWith({ where });
    expect(prisma.notificationDelivery.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: 25,
      take: 25,
    }));
    expect(screen.getByRole("searchbox", { name: "Recipient email" })).toHaveValue("owner@");
    expect(screen.getByRole("combobox", { name: "Category" })).toHaveValue("SECURITY");
    expect(screen.getByRole("combobox", { name: "Delivery status" })).toHaveValue("FAILED");
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href", "/admin/notifications?q=owner%40&category=SECURITY&status=FAILED&page=3",
    );
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute("href", "/admin/notifications");
  });

  it("ignores invalid filters and clamps an out-of-range page", async () => {
    render(await AdminNotificationsPage({
      searchParams: Promise.resolve({ category: "invalid", status: ["SENT", "FAILED"], page: "100" }),
    }));

    expect(prisma.notificationDelivery.count).toHaveBeenCalledWith({ where: {} });
    expect(prisma.notificationDelivery.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0 }));
    expect(screen.getByText("No notifications have been recorded yet.")).toBeInTheDocument();
  });
});
