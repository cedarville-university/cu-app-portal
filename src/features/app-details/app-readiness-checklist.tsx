import React from "react";

type AppAudience = "cedarville" | "public" | "not-recorded";

export function AppReadinessChecklist({
  repositoryReady,
  publishingReady,
  publishStatus,
  lastPublishedAt,
  audience,
}: {
  repositoryReady: boolean;
  publishingReady: boolean;
  publishStatus: string;
  lastPublishedAt?: Date | null;
  audience: AppAudience;
}) {
  const publishingMessage = (() => {
    switch (publishStatus) {
      case "SUCCEEDED": return "The last publish succeeded. Check the app to confirm it is still online.";
      case "FAILED": return "The last publish did not complete.";
      case "DELETED": return "The deployment has been removed.";
      case "QUEUED": return "Publishing is queued.";
      case "PROVISIONING":
      case "DEPLOYING": return "Publishing is in progress.";
      default: return publishingReady ? "Publishing setup is ready." : "Publishing still needs to be set up.";
    }
  })();

  const audienceMessage =
    audience === "cedarville"
      ? "Cedarville sign-in was requested. Test the app to confirm it requires sign-in."
      : audience === "public"
        ? "Public access was requested. Check whether anyone who knows or discovers its address can use it."
        : "The app audience was not recorded for this earlier app.";

  return (
    <section aria-label="App readiness" className="card">
      <h3 className="section-title">App readiness</h3>
      <ul className="checklist" style={{ marginBottom: 0 }}>
        <li>
          {repositoryReady
            ? "Your code repository is ready."
            : "Your code repository is unavailable."}
        </li>
        <li>{audienceMessage}</li>
        <li>{publishingMessage}</li>
        {lastPublishedAt && <li>Last successful publish on {new Date(lastPublishedAt).toLocaleString("en-US", { timeZone: "America/New_York" })} ET.</li>}
      </ul>
    </section>
  );
}
