"use client";

import React, { useActionState, useRef, useState } from "react";

type DeleteAppFormState = {
  error: string | null;
};

const initialDeleteAppFormState: DeleteAppFormState = {
  error: null,
};

export function ConfirmDeleteForm({
  action,
  appName,
  snapshot,
  github,
  azure = [],
  children,
  className,
}: {
  appName: string;
  snapshot: string;
  github?: string;
  azure?: string[];
  action: (
    state: DeleteAppFormState,
    formData: FormData,
  ) => Promise<DeleteAppFormState>;
  children: React.ReactNode;
  className?: string;
}) {
  const [state, formAction] = useActionState(
    action,
    initialDeleteAppFormState,
  );
  const [selection, setSelection] = useState<string[]>([]);
  function selected(form: HTMLFormElement) {
    const fields = new FormData(form);
    return [
      ...(fields.has("deletePortal") ? ["CU Launch record"] : []),
      ...(fields.has("deleteGithub") ? [`GitHub repository ${github ?? ""} and its history`] : []),
      ...(fields.has("deleteAzure") ? azure : []),
    ];
  }
  const [isConfirming, setIsConfirming] = useState(false);
  const [confirmationText, setConfirmationText] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const allowSubmitRef = useRef(false);
  const canDelete = confirmationText === "delete";

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    const resources = selected(event.currentTarget);
    if (allowSubmitRef.current && JSON.stringify(selection) === JSON.stringify(resources)) {
      allowSubmitRef.current = false;
      return;
    }

    allowSubmitRef.current = false;
    event.preventDefault();
    setSelection(resources);
    setConfirmationText("");
    setIsConfirming(true);
  }

  function cancelConfirmation() {
    setIsConfirming(false);
    setConfirmationText("");
  }

  function confirmDeletion() {
    if (!canDelete || !selection.length) return;

    allowSubmitRef.current = true;
    setIsConfirming(false);
    formRef.current?.requestSubmit();
  }

  return (
    <>
      <form
        action={formAction}
        className={className}
        onSubmit={handleSubmit}
        ref={formRef}
      >
        <input type="hidden" name="deletionSnapshot" value={snapshot} />
        {state.error ? (
          <div className="error-box" role="alert">
            {state.error}
          </div>
        ) : null}
        {children}
      </form>
      {isConfirming ? (
        <div className="modal-backdrop">
          <div
            aria-labelledby="delete-confirmation-title"
            aria-modal="true"
            className="modal"
            role="dialog"
          >
            <h2 id="delete-confirmation-title">Confirm App Deletion</h2>
            <p>Deleting from <strong>{appName}</strong></p>
            <ul>{selection.map(item => <li key={item}>{item}</li>)}</ul>
            {!selection.length ? <p role="alert">Choose at least one resource.</p> : null}
            <p>
              Type <strong>delete</strong> to confirm that you want to delete
              the selected resources.
            </p>
            <label className="form-stack">
              <span>Type delete to confirm</span>
              <input
                autoComplete="off"
                autoFocus
                className="form-control"
                onChange={(event) => setConfirmationText(event.target.value)}
                value={confirmationText}
              />
            </label>
            <div className="modal__actions">
              <button
                className="btn btn--secondary btn--sm"
                onClick={cancelConfirmation}
                type="button"
              >
                Cancel
              </button>
              <button
                className="btn btn--danger btn--sm"
                disabled={!canDelete || !selection.length}
                onClick={confirmDeletion}
                type="button"
              >
                Delete App
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
