import React from "react";
import { dependabotChecksSchema } from "./dependabot-checks";

export function DependabotStatus({ checks }: { checks: unknown }) {
  const parsed = dependabotChecksSchema.safeParse(checks);
  if (!parsed.success) return <p>Dependabot settings have no recorded verification.</p>;
  const { alerts, updates } = parsed.data;
  return (
    <section aria-label="Dependabot settings">
      {(["alerts", "updates"] as const).map(key => {
        const { status, checkedAt } = parsed.data[key];
        return (
          <p key={key}>Dependabot {key === "alerts" ? "alerts" : "security updates"} were {status} at the last check on{" "}
            <time dateTime={checkedAt}>{new Date(checkedAt).toLocaleString("en-US", { timeZone: "America/New_York" })} ET</time>.
          </p>
        );
      })}
      {(alerts.status !== "enabled" || updates.status !== "enabled") &&
        <p role="status">Check the repository’s security settings and GitHub App permissions. You can keep using the repository.</p>}
    </section>
  );
}
