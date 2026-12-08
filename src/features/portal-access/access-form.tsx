"use client";
import { useActionState, type ReactNode } from "react";
import { managePortalAccessAction, type AccessFormState } from "./actions";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
export function AccessForm({
  children,
  label,
  danger = false,
}: {
  children: ReactNode;
  label: string;
  danger?: boolean;
}) {
  const [state, action, pending] = useActionState<AccessFormState, FormData>(
    managePortalAccessAction,
    {},
  );
  return (
    <form action={action} className="form-stack">
      {children}
      <PendingSubmitButton
        idleLabel={label}
        pendingLabel="Saving…"
        statusText="Saving access changes."
        pending={pending}
        variant={danger ? "danger" : "secondary"}
        size="sm"
      />
      {state.error ? (
        <p role="alert" className="error-box">
          {state.error}
        </p>
      ) : null}
      {state.message ? <p role="status">{state.message}</p> : null}
    </form>
  );
}
