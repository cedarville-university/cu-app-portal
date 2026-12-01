import type { NotificationCategory } from "@prisma/client";

export type NotificationPreferenceSnapshot = {
  emailNotificationsEnabled: boolean;
  collaborationEmailsEnabled: boolean;
  appLifecycleEmailsEnabled: boolean;
  publishingEmailsEnabled: boolean;
  securityEmailsEnabled: boolean;
};

type CategoryPreferenceKey = Exclude<
  keyof NotificationPreferenceSnapshot,
  "emailNotificationsEnabled"
>;

const CATEGORY_PREFERENCE_KEYS: Record<
  NotificationCategory,
  CategoryPreferenceKey
> = {
  COLLABORATION: "collaborationEmailsEnabled",
  APP_LIFECYCLE: "appLifecycleEmailsEnabled",
  PUBLISHING: "publishingEmailsEnabled",
  SECURITY: "securityEmailsEnabled",
};

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferenceSnapshot =
  {
    emailNotificationsEnabled: true,
    collaborationEmailsEnabled: true,
    appLifecycleEmailsEnabled: true,
    publishingEmailsEnabled: true,
    securityEmailsEnabled: true,
  };

export function canReceiveNotificationCategory(
  preference: NotificationPreferenceSnapshot | null | undefined,
  category: NotificationCategory,
) {
  const effective = preference ?? DEFAULT_NOTIFICATION_PREFERENCES;

  if (!effective.emailNotificationsEnabled) {
    return false;
  }

  return effective[CATEGORY_PREFERENCE_KEYS[category]];
}

export function parseNotificationPreferenceForm(
  formData: FormData,
): NotificationPreferenceSnapshot {
  return {
    emailNotificationsEnabled:
      formData.get("emailNotificationsEnabled") === "on",
    collaborationEmailsEnabled:
      formData.get("collaborationEmailsEnabled") === "on",
    appLifecycleEmailsEnabled:
      formData.get("appLifecycleEmailsEnabled") === "on",
    publishingEmailsEnabled: formData.get("publishingEmailsEnabled") === "on",
    securityEmailsEnabled: formData.get("securityEmailsEnabled") === "on",
  };
}
