"use client";

import React, { useActionState, useState } from "react";
import { ImportFeatureFields } from "./import-feature-fields";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import {
  addExistingAppFormAction,
  type AddExistingAppFormState,
} from "./actions";

const initialAddExistingAppFormState: AddExistingAppFormState = {
  error: null,
};

export function AddExistingAppForm({
  initialState = initialAddExistingAppFormState,
  initialValues = {},
  localKey,
}: {
  localKey?: string;
  initialState?: AddExistingAppFormState;
  initialValues?: {
    repositoryUrl?: string;
    appName?: string;
  };
}) {
  const [state, formAction, pending] = useActionState(
    addExistingAppFormAction,
    initialState,
  );

  const [repositoryUrl, setRepositoryUrl] = useState(initialValues.repositoryUrl ?? "");
  const [appName, setAppName] = useState(initialValues.appName ?? "");
  const [description, setDescription] = useState("");
  return (
    // A resolved action can still contain field errors. React's default reset
    // would clear the selected audience and its acknowledgement on that path.
    <form
      action={formAction}
      className="form-stack"
      onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        React.startTransition(() => formAction(data));
      }}
    >
      {localKey ? <>
        <input type="hidden" name="source" value="local" />
        <input type="hidden" name="idempotencyKey" value={localKey} />
      </> : <div className="form-group">
        <label htmlFor="repositoryUrl" className="form-label">
          GitHub Repository URL
        </label>
        <input
          id="repositoryUrl"
          name="repositoryUrl"
          type="url"
          required
          placeholder="https://github.com/owner/repo"
          maxLength={300}
          value={repositoryUrl}
          onChange={event => setRepositoryUrl(event.target.value)}
          className="form-control"
        />
        <p
          style={{
            fontSize: "0.8125rem",
            color: "var(--text-muted)",
            marginTop: "0.375rem",
          }}
        >
          The web address of the repository — looks like{" "}
          <code>https://github.com/your-org/your-repo</code>
        </p>
        {state.fields?.repositoryUrl && <p role="alert">{state.fields.repositoryUrl[0]}</p>}
      </div>}

      <div className="form-group">
        <label htmlFor="appName" className="form-label">
          {localKey ? "Local App Name" : "App Name"}
        </label>
        <input
          id="appName"
          name="appName"
          type="text"
          required
          minLength={2}
          maxLength={80}
          value={appName}
          onChange={event => setAppName(event.target.value)}
          className="form-control"
        />
        {state.fields?.appName && <p role="alert">{state.fields.appName[0]}</p>}
      </div>

      <div className="form-group">
        <label htmlFor="description" className="form-label">
          {localKey ? "Local App Description" : "Description"}
        </label>
        <textarea
          id="description"
          name="description"
          rows={4}
          maxLength={500}
          value={description}
          onChange={event => setDescription(event.target.value)}
          className="form-control"
        />
        {state.fields?.description && <p role="alert">{state.fields.description[0]}</p>}
      </div>

      <ImportFeatureFields />

      {state.error ? (
        <div className="error-box" role="alert" style={{ margin: 0 }}>
          {state.error}
        </div>
      ) : null}

      <div>
        <PendingSubmitButton
          pending={pending}
          idleLabel={localKey ? "Create online home" : "Start import"}
          pendingLabel={localKey ? "Creating online home..." : "Starting import..."}
          statusText={localKey ? "Creating a managed repository for your app." : "Starting your import. This can take a moment."}
          variant="primary-solid"
        />
      </div>
    </form>
  );
}
