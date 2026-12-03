"use client";

import React, { useActionState, useEffect, useRef, useState } from "react";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import { claimLaunchAliasAction, type ClaimLaunchAliasState } from "./actions";
import { normalizeLaunchAlias, suggestLaunchAlias } from "./links";

type ShareLinkPanelProps = {
  appRequestId: string;
  appName: string;
  alias: string | null;
  shareUrl: string | null;
  canManage: boolean;
  available: boolean;
};

export function ShareLinkPanel(props: ShareLinkPanelProps) {
  // A refreshed stored alias supersedes any earlier action result and draft.
  return <ShareLinkPanelContent key={props.alias ?? ""} {...props} />;
}

function ShareLinkPanelContent({ appRequestId, appName, alias, shareUrl, canManage, available }: ShareLinkPanelProps) {
  const [state, action, pending] = useActionState<ClaimLaunchAliasState, FormData>(
    claimLaunchAliasAction.bind(null, appRequestId), { error: null },
  );
  const activeAlias = state.alias ?? alias;
  const activeUrl = state.shareUrl ?? shareUrl;
  const [displayUrl, setDisplayUrl] = useState(activeUrl ?? "");
  const [copyStatus, setCopyStatus] = useState("");
  const [editing, setEditing] = useState(false);
  const [draftAlias, setDraftAlias] = useState(alias ?? suggestLaunchAlias(appName));
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setDisplayUrl(activeUrl ? new URL(activeUrl, window.location.origin).href : "");
    setCopyStatus("");
  }, [activeUrl]);
  useEffect(() => {
    if (state.alias) setEditing(false);
  }, [state]);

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
        <div className="app-details__actions">
          <button type="button" className="btn btn--secondary btn--sm" onClick={copy}>Copy share link</button>
          {canManage && available && !editing ? <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setDraftAlias(activeAlias); setEditing(true); }}>Change share link</button> : null}
        </div>
        <p role="status" aria-live="polite">{copyStatus || (state.alias ? "Share link saved." : "")}</p>
        {!available ? <p>This link will work again when the app has a published Azure deployment.</p> : null}
      </> : !available ? <p>Publish your app to Azure to create a share link.</p> : !canManage ? <p>The app owner or an administrator can create a share link.</p> : null}
      {canManage && available && (!activeAlias || editing) ? (
        <form action={action} key={activeAlias ?? "new"}>
          {activeAlias ? <input type="hidden" name="currentAlias" value={activeAlias} /> : null}
          <label htmlFor="app-launch-alias">Link name</label>
          <input id="app-launch-alias" name="alias" className="form-control" value={draftAlias} onChange={event => setDraftAlias(event.currentTarget.value)} autoFocus={Boolean(activeAlias)}
            required maxLength={63} pattern="[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*" aria-describedby="app-launch-alias-help" disabled={pending} />
          <p id="app-launch-alias-help">Use letters, numbers, and hyphens. Renaming your app does not change this link.</p>
          {activeAlias ? <>
            <p id="app-launch-alias-warning"><strong>Changing this share link will break the old link.</strong> Anyone using it will need the new link.</p>
            <label className="share-link-confirmation">
              <input type="checkbox" name="confirmChange" required={normalizeLaunchAlias(draftAlias) !== activeAlias} disabled={pending} aria-describedby="app-launch-alias-warning" />
              <span>I understand that the old share link will stop working.</span>
            </label>
          </> : null}
          <div className="app-details__actions">
            <PendingSubmitButton idleLabel={activeAlias ? "Save share link" : "Create share link"} pendingLabel="Saving…" statusText="Saving your app’s share link." variant="secondary" size="sm" />
            {activeAlias ? <button type="button" className="btn btn--ghost btn--sm" disabled={pending} onClick={() => setEditing(false)}>Cancel</button> : null}
          </div>
        </form>
      ) : null}
      {state.error && (!activeAlias || editing) ? <p role="alert">{state.error}</p> : null}
    </section>
  );
}
