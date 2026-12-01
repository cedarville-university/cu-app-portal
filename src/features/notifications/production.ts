import { prisma } from "@/lib/db";
import { loadSmtpConfig } from "./config";
import { createSmtpMailer } from "./mailer";
import {
  sendAppNotification,
  sendDeletedAppNotificationSnapshot,
  type DeletedAppNotificationRecipientSnapshot,
} from "./service";
import { sendSecurityReviewDigests } from "./security-review-digest";
import type { AppNotificationEventKey } from "./types";

export async function notifyOwnersOfSecurityReviews() {
  if (process.env.NODE_ENV !== "production" && !process.env.SMTP_HOST) {
    return { sent: 0, failed: 0 };
  }
  const config = loadSmtpConfig();
  const mailer = createSmtpMailer({
    config,
    timeouts: {
      connectionTimeout: 10_000, greetingTimeout: 10_000,
      socketTimeout: 10_000, dnsTimeout: 10_000,
    },
  });
  return sendSecurityReviewDigests(prisma, mailer, config.appUrl);
}

export async function notifyAppEvent({
  appRequestId,
  eventKey,
  actorUserId,
  directRecipientUserIds,
}: {
  appRequestId: string;
  eventKey: AppNotificationEventKey;
  actorUserId?: string;
  directRecipientUserIds?: string[];
}) {
  const smtpConfig = loadSmtpConfig();
  const mailer = createSmtpMailer({ config: smtpConfig });

  await sendAppNotification({
    appRequestId,
    eventKey,
    actorUserId,
    directRecipientUserIds,
    mailer,
    appUrl: smtpConfig.appUrl,
  });
}

export async function notifyDeletedAppEventSnapshot({
  appRequestId,
  appName,
  actorUserId,
  recipients,
}: {
  appRequestId: string;
  appName: string;
  actorUserId?: string;
  recipients: DeletedAppNotificationRecipientSnapshot[];
}) {
  const smtpConfig = loadSmtpConfig();
  const mailer = createSmtpMailer({ config: smtpConfig });

  await sendDeletedAppNotificationSnapshot({
    appRequestId,
    appName,
    actorUserId,
    recipients,
    mailer,
    appUrl: smtpConfig.appUrl,
  });
}
