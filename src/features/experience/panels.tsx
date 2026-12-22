import React from "react";
import Link from "next/link";
import { planning, sharing } from "./advice";
import type { inspectImport } from "./readiness";

export function Planning() {
  return (
    <section className="card" id="planning">
      <h2>Can CU Launch support my project?</h2>
      {planning.map(([topic, detail]) => (
        <details key={topic}>
          <summary>{topic}</summary>
          <p>{detail}</p>
        </details>
      ))}
    </section>
  );
}

export function Sharing({ appId }: { appId: string }) {
  return (
    <section className="card">
      <h2>Share and manage access</h2>
      {sharing.map(([title, detail, section]) => (
        <p key={title}>
          <Link href={`/download/${appId}?section=${section}`}>{title}</Link> —{" "}
          {detail}
        </p>
      ))}
    </section>
  );
}

export function Readiness({
  report,
}: {
  report: Awaited<ReturnType<typeof inspectImport>>;
}) {
  return (
    <section className="card">
      <h3>Publishing readiness</h3>
      <p>{report.runtime ?? "Runtime unconfirmed"}</p>
      <ul>
        {report.findings.map((f, i) => (
          <li key={i}>{f.message}</li>
        ))}
      </ul>
      <p>{report.action}</p>
    </section>
  );
}
