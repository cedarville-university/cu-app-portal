import React from "react";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import type { pendingRevocations } from "./remove-collaborator";
import { retryAndReport } from "./removal-actions";

const messages = {
  revoked: "Portal access removed. GitHub access revoked.",
  skipped: "Portal access removed. No recorded GitHub access was available to revoke.",
  failed: "Portal access removed. GitHub access removal still needs attention.",
  unchanged: "This user was no longer a portal collaborator. GitHub access was unchanged.",
  "retry-revoked": "GitHub access revoked. Portal access was unchanged.",
  "retry-failed": "GitHub removal could not be confirmed. Try again.",
  "retry-skipped": "This GitHub removal is no longer pending.",
};

export function RemovalStatus({ appId, pending, outcome, admin = false }: {
  appId: string;
  pending: Awaited<ReturnType<typeof pendingRevocations>>;
  outcome?: string;
  admin?: boolean;
}) {
  return <>
    {outcome && Object.hasOwn(messages, outcome) &&
      <p role="status">{messages[outcome as keyof typeof messages]}</p>}
    {pending.map(grant => (
      <form key={grant.id} action={retryAndReport.bind(null, appId, grant.id, admin)} className="error-box">
        <p>GitHub access removal for @{grant.githubUsername} is pending.</p>
        <PendingSubmitButton idleLabel="Retry GitHub removal" pendingLabel="Removing..."
          statusText="Retrying GitHub access removal." variant="danger" size="sm" />
      </form>
    ))}
  </>;
}
