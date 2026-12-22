import React from "react";
import Link from "next/link";
import {
  AdminNotAuthorized,
  getAdminUserIdOrNull,
} from "@/features/admin/guard";
import { experienceReport } from "@/features/experience/usage";

export default async function Experience() {
  if (!(await getAdminUserIdOrNull())) return <AdminNotAuthorized />;
  const report = await experienceReport({ isAdmin: true });
  return (
    <main>
      <h1>Usage and experience</h1>
      <p>
        Since {report.since.slice(0, 10)} · {report.coverage}
      </p>
      <section className="card">
        <h2>Median time to first success</h2>
        <p>
          Sign-in to first app · {report.medianMinutesToFirstApp ?? "—"} minutes
          ({report.loginSample} users)
        </p>
        <p>
          Creation to first successful publish ·{" "}
          {report.medianMinutesToPublish ?? "—"} minutes ({report.publishSample}{" "}
          apps)
        </p>
      </section>
      {report.alerts.map((ref) => (
        <p role="alert" className="warning-box" key={ref}>
          Repeated sign-in failures in one browser · {ref}
        </p>
      ))}
      <section className="card">
        <h2>Latest publish failed</h2>
        {!report.attention.length && (
          <p>No unresolved failures in this period.</p>
        )}
        {report.attention.map((a) => (
          <p key={a.appId}>
            <Link href={`/download/${a.appId}/guide`}>{a.name}</Link> ·{" "}
            {a.cohort} · {a.runId ?? a.attemptId}
          </p>
        ))}
      </section>
      {report.drafts.length > 0 && (
        <section className="card">
          <h2>IT help drafts</h2>
          {report.drafts.map((draft, index) => (
            <p key={index}>
              {draft.appId} · {draft.category}
            </p>
          ))}
        </section>
      )}
      <div className="grid grid--3">
        {Object.entries({
          ...report.segments,
          "Troubleshooting events": report.metrics,
        }).map(([label, counts]) => (
          <section className="card" key={label}>
            <h2>{label}</h2>
            {Object.entries(counts).map(([k, v]) => (
              <p key={k}>
                {k} · <strong>{v}</strong>
              </p>
            ))}
          </section>
        ))}
      </div>
    </main>
  );
}
