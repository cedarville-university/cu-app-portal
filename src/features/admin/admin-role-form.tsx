"use client";
import { useActionState } from "react";
import { changeAdminRoleAction, type AdminRoleFormState } from "./actions";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
export function AdminRoleForm({
  userId,
  isAdmin,
}: {
  userId: string;
  isAdmin: boolean;
}) {
  const [state, action, pending] = useActionState<AdminRoleFormState, FormData>(
    changeAdminRoleAction,
    {},
  );
  return (
    <form action={action}>
      <input type="hidden" name="userId" value={userId} />
      <input
        type="hidden"
        name="operation"
        value={isAdmin ? "remove" : "grant"}
      />
      <PendingSubmitButton
        idleLabel={isAdmin ? "Remove Admin" : "Make Admin"}
        pendingLabel={isAdmin ? "Removing..." : "Granting..."}
        statusText={
          isAdmin
            ? "Removing administrator role."
            : "Granting administrator role."
        }
        variant={isAdmin ? "danger" : "secondary"}
        size="sm"
        pending={pending}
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
