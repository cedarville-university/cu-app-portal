"use client";

import React, { useActionState } from "react";
import { mcpAccessAction } from "./mcp-access-action";

export function McpAccess({ appId, shares, canGrant }: {
  appId: string;
  shares: { label: string; principalId: string; kind: string; state: string }[];
  canGrant: boolean;
}) {
  const [result, action, pending] = useActionState(mcpAccessAction.bind(null, appId), { message: "" });
  return (
    <section className="card" aria-label="MCP server access">
      <h2 className="section-title">MCP server access</h2>
      <p>Only you have access by default. People you add can use the server’s tools, including write actions.
        They cannot manage your app. Share the plugin separately in ChatGPT so each person can sign in.</p>
      <p>Security groups include direct members only. Removing an assignment leaves other user or group grants in place.</p>
      {shares.map(share => (
        <form action={action} key={share.principalId}>
          <input type="hidden" name="id" value={share.principalId} />
          <strong>{share.label}</strong> · {share.kind} · {share.state === "ACTIVE" ? "Active" :
            share.state === "REVOKING" ? "Removal pending" : "Grant pending"}{" "}
          <button className="btn btn--ghost" name="intent" value="remove" disabled={pending}
            aria-label={"Remove access for " + share.label}>{share.state === "REVOKING" ? "Retry removal" : "Remove"}</button>
        </form>
      ))}
      {canGrant && <>
        <form action={action}>
          <label className="field">Cedarville email<input name="email" type="email" required /></label>
          <button className="button" name="intent" value="user" disabled={pending}>Grant user access</button>
        </form>
        <form action={action}>
          <label className="field">Security group name<input name="query" minLength={2} maxLength={100} required /></label>
          <button className="btn btn--ghost" name="intent" value="search" disabled={pending}>Find groups</button>
        </form>
        {!!result.groups?.length && <form action={action}>
          <label className="field">Group<select name="group" required defaultValue="">
            <option value="" disabled>Choose a group</option>
            {result.groups.map(g => <option key={g.id} value={g.id}>{g.displayName} ({g.id})</option>)}
          </select></label>
          <button className="button" name="intent" value="group" disabled={pending}>Grant group access</button>
        </form>}
      </>}
      <p role="status">{pending ? "Checking access…" : result.message}</p>
    </section>
  );
}
