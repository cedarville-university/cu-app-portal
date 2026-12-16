"use client";

import React, { useActionState, useEffect, useState } from "react";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import { renameAppAction } from "./rename-action";

export function RenameAppPanel({ appRequestId, appName }: { appRequestId: string; appName: string }) {
  const [state, action, pending] = useActionState(renameAppAction.bind(null, appRequestId), { error: null, savedName: null });
  const [name, setName] = useState(appName);
  useEffect(() => setName(appName), [appName]);

  return (
    <section className="card" aria-label="CU Launch display name">
      <h3 className="section-title">CU Launch name</h3>
      <p>This changes the name shown in CU Launch. It does not update the branding or text inside your app.</p>
      <p>Your app’s links, data, and access stay the same.</p>
      <form action={action}>
        <label htmlFor="app-display-name">CU Launch display name</label>
        <input id="app-display-name" name="appName" className="form-control" required maxLength={100}
          value={name} onChange={event => setName(event.target.value)} disabled={pending} />
        <div><PendingSubmitButton idleLabel="Save name" pendingLabel="Saving…" statusText="Saving the CU Launch name." variant="secondary" size="sm" /></div>
      </form>
      {state.error ? <p role="alert">{state.error}</p> : state.savedName ? <p role="status">Name updated.</p> : null}
    </section>
  );
}
