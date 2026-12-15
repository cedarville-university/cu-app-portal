import type { Metadata } from "next";
import React from "react";
import { redirect } from "next/navigation";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "@/features/notifications/preferences";
import { updateNotificationPreferencesAction } from "@/features/settings/actions";
import { AppearanceSettings } from "@/features/settings/appearance-settings";
import { prisma } from "@/lib/db";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const userId = await getCurrentUserIdOrNull();

  if (!userId) {
    redirect("/");
  }

  const savedPreferences = await prisma.notificationPreference.findUnique({
    where: { userId },
  });
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      displayName: true,
      email: true,
      githubUsername: true,
    },
  });

  if (!user) {
    redirect("/");
  }

  const preferences = savedPreferences ?? DEFAULT_NOTIFICATION_PREFERENCES;

  return (
    <main className="settings-page">
      <div className="page-header">
        <h1>Settings</h1>
        <p>Manage account preferences for your CU Launch account.</p>
      </div>

      <AppearanceSettings />

      <section className="card settings-page__account">
        <form action={updateNotificationPreferencesAction} className="form-stack">
          <section className="form-stack" aria-labelledby="account-settings-title">
            <h2
              id="account-settings-title"
              style={{ fontSize: "1.25rem", marginBottom: "0.5rem" }}
            >
              Account
            </h2>
            <div className="status-table">
              <div className="status-row">
                <span className="status-row__label">Name</span>
                <span>{user.displayName}</span>
              </div>
              <div className="status-row">
                <span className="status-row__label">Email</span>
                <span>{user.email}</span>
              </div>
            </div>
            <label className="form-stack" style={{ gap: "0.375rem" }}>
              <span>GitHub username</span>
              <input
                className="form-control"
                name="githubUsername"
                type="text"
                defaultValue={user.githubUsername ?? ""}
                placeholder="octocat"
                autoComplete="username"
              />
            </label>
          </section>

          <section
            className="form-stack"
            aria-labelledby="notification-settings-title"
            style={{ borderTop: "1px solid var(--border)", paddingTop: "1rem" }}
          >
            <h2
              id="notification-settings-title"
              style={{ fontSize: "1.25rem", marginBottom: "0.5rem" }}
            >
              Notification Preferences
            </h2>
            <p style={{ color: "var(--text-secondary)", margin: 0 }}>
              Choose which CU Launch updates are sent to {user.email}.
            </p>

            <fieldset
              className="form-stack"
              style={{
                background: "var(--bg-light)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius)",
                padding: "1rem",
              }}
            >
              <legend>Email notification master switch</legend>

              <label style={{ fontWeight: 700 }}>
                <input
                  aria-describedby="email-notifications-help"
                  type="checkbox"
                  name="emailNotificationsEnabled"
                  defaultChecked={preferences.emailNotificationsEnabled}
                />{" "}
                CU Launch email notifications
              </label>
              <p
                id="email-notifications-help"
                style={{ color: "var(--text-secondary)", margin: 0 }}
              >
                Turns optional CU Launch email notifications on or off. Unreviewed critical
                security findings are emailed regardless of your settings.
              </p>
            </fieldset>

            <fieldset className="form-stack" style={{ border: 0, padding: 0 }}>
              <legend>Email categories</legend>
              <p
                id="email-categories-help"
                style={{ color: "var(--text-secondary)", margin: 0 }}
              >
                These only apply when CU Launch email notifications is on.
              </p>

              <label>
                <input
                  aria-describedby="email-categories-help"
                  type="checkbox"
                  name="collaborationEmailsEnabled"
                  defaultChecked={preferences.collaborationEmailsEnabled}
                />{" "}
                Collaboration emails (shared apps, collaborator changes, accepted
                invites)
              </label>

              <label>
                <input
                  aria-describedby="email-categories-help"
                  type="checkbox"
                  name="appLifecycleEmailsEnabled"
                  defaultChecked={preferences.appLifecycleEmailsEnabled}
                />{" "}
                App lifecycle emails (app created, repository ready, app deleted)
              </label>

              <label>
                <input
                  aria-describedby="email-categories-help"
                  type="checkbox"
                  name="publishingEmailsEnabled"
                  defaultChecked={preferences.publishingEmailsEnabled}
                />{" "}
                Publishing emails (publish succeeded or failed, setup needs repair)
              </label>

              <label>
                <input
                  aria-describedby="security-emails-help"
                  type="checkbox"
                  name="securityEmailsEnabled"
                  defaultChecked={preferences.securityEmailsEnabled}
                />{" "}
                Security review emails
              </label>
              <p id="security-emails-help" style={{ color: "var(--text-secondary)", margin: 0 }}>
                Get one email per week at most when you have app security findings to review.
              </p>
            </fieldset>
          </section>

          <div>
            <PendingSubmitButton
              idleLabel="Save Settings"
              pendingLabel="Saving..."
              statusText="Saving your settings."
              variant="primary-solid"
            />
          </div>
        </form>
      </section>
    </main>
  );
}
