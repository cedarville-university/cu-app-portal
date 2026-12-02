"use client";

import React, { useActionState, useEffect, useRef, useState } from "react";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import { claimLaunchAliasAction, type ClaimLaunchAliasState } from "./actions";
import { suggestLaunchAlias } from "./links";

export function ShareLinkPanel({ appRequestId, appName, alias, shareUrl, canManage, available }: {
  appRequestId: string;
  appName: string;
  alias: string | null;
  shareUrl: string | null;
  canManage: boolean;
  available: boolean;
}) {
  const [state, action, pending] = useActionState<ClaimLaunchAliasState, FormData>(
    claimLaunchAliasAction.bind(null, appRequestId), { error: null },
  );
  const activeAlias = state.alias ?? alias;
  const activeUrl = state.shareUrl ?? shareUrl;
  const [displayUrl, setDisplayUrl] = useState(activeUrl ?? "");
  const [copyStatus, setCopyStatus] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setDisplayUrl(activeUrl ? new URL(activeUrl, window.location.origin).href : "");
  }, [activeUrl]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(displayUrl);
      setCopyStatus("Copied. You can share this link with others.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setCopyStatus("The link is selected. Copy it using your device’s Copy command.");
    }
  }

  return (
    <section className="card" aria-label="App share link">
      <h3 className="section-title">Share link</h3>
      <p>Give people an easy link to your app. The app will still use its usual sign-in requirements.</p>
      {activeAlias && activeUrl ? <>
        <label htmlFor="app-share-url">Share link</label>
        <input ref={field} id="app-share-url" className="form-control" readOnly value={displayUrl} />
        <p><button type="button" className="btn btn--secondary btn--sm" onClick={copy}>Copy share link</button></p>
        <p role="status" aria-live="polite">{copyStatus}</p>
        {!available ? <p>This link will work again when the app has a published Azure deployment.</p> : null}
      </> : !available ? <p>Publish your app to Azure to create a share link.</p> : canManage ? (
        <form action={action}>
          <label htmlFor="app-launch-alias">Link name</label>
          <input id="app-launch-alias" name="alias" className="form-control" defaultValue={suggestLaunchAlias(appName)}
            required maxLength={63} pattern="[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*" aria-describedby="app-launch-alias-help" disabled={pending} />
          <p id="app-launch-alias-help">Use letters, numbers, and hyphens. Choose carefully: this name stays the same even if you rename or remove the app.</p>
          <PendingSubmitButton idleLabel="Create share link" pendingLabel="Creating…" statusText="Creating your app’s share link." variant="secondary" size="sm" />
        </form>
      ) : <p>The app owner or an administrator can create a share link.</p>}
      {state.error ? <p role="alert">{state.error}</p> : null}
    </section>
  );
}
