import React from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getAppDetailsHeader } from "@/features/app-details/data";
import { appGuide } from "@/features/experience/guide";
import { Planning, Readiness, Sharing } from "@/features/experience/panels";
import { PortalApiError } from "@/features/portal-api/errors";

export default async function Guide({
  params,
  searchParams,
}: {
  params: Promise<{ requestId: string }>;
  searchParams: Promise<{ draft?: string }>;
}) {
  const { requestId } = await params;
  const actor = await getAppDetailsHeader(requestId);
  if (!actor) notFound();
  const report = await appGuide(
    actor,
    requestId,
    (await searchParams).draft === "1",
  ).catch((error) => {
    if (error instanceof PortalApiError && error.code === "NOT_FOUND")
      notFound();
    throw error;
  });
  return (
    <main>
      <Link href={`/download/${requestId}`}>Back to {report.appName}</Link>
      <h1>Publishing and access guide</h1>
      <section className="card">
        <h2>Deployment · {report.publishStatus}</h2>
        {report.failure && (
          <p className="warning-box">{report.failure.action}</p>
        )}
        {report.workflowUrl && (
          <p>
            <a href={report.workflowUrl}>View GitHub run</a>
          </p>
        )}
        <p>
          Repository · {report.repository} · GitHub access ·{" "}
          {report.githubAccess}
        </p>
        <h3>Publishing setup · {report.setup}</h3>
        {!report.checks.length && <p>No prerequisite checks recorded yet.</p>}
        {report.checks.map((c) => (
          <p key={c.checkKey}>
            <strong>
              {c.checkKey.replaceAll("_", " ")} · {c.status}
            </strong>{" "}
            — {c.action} <small>{c.checkedAt.slice(0, 10)}</small>
          </p>
        ))}
        <Link href={`/download/${requestId}?section=deployment`}>
          Open publishing controls
        </Link>
      </section>
      {report.preparation && <Readiness report={report.preparation} />}
      <Sharing appId={requestId} />
      <Planning />
      <section className="card" id="help">
        <h2>Get help</h2>
        <label>
          Copy into Codex
          <textarea
            className="form-control"
            rows={4}
            readOnly
            value={report.codexPrompt}
          />
        </label>
        {report.supportDraft ? (
          <label>
            Draft for TeamDynamix
            <textarea
              className="form-control"
              rows={8}
              defaultValue={report.supportDraft}
            />
          </label>
        ) : (
          <form action="#help">
            <button name="draft" value="1" className="btn btn--secondary">
              Prepare an IT request draft
            </button>
          </form>
        )}
        <p>
          Review and copy the draft into a new IT request. Nothing has been
          submitted.
        </p>
      </section>
    </main>
  );
}
