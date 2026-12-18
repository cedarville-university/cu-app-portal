import { McpCallbackForm } from "./mcp-callback-form";
import React from "react";
import type { McpConnectionSummary } from "@/features/mcp-servers/connection-summary";
export function McpConnectionCard({
  ownerAppId,
  adminView,
  connection,
}: {
  ownerAppId?: string;
  adminView?: { callbackRegisteredAt: Date | null };
  connection: McpConnectionSummary | null;
}) {
  return (
    <section className="card" aria-label="MCP server connection">
      <h2 className="section-title">Connect your plugin</h2>
      <p>
        This advanced MCP server requires Cedarville sign-in. Use Plugin Creator’s existing MCP server
        workflow with the Azure endpoint below.
      </p>
      {connection?.endpointUrl ? (
        <p>
          MCP endpoint: <a href={connection.endpointUrl}>{connection.endpointUrl}</a>
        </p>
      ) : (
        <p>The connection endpoint is available after identity setup and successful publishing.</p>
      )}
      <p>Identity setup: {connection?.setupStatus ?? "NOT_STARTED"}</p>
      <p>
        Deployment check: {connection?.deploymentProbe.status ?? "NOT_CHECKED"}
        {connection?.deploymentProbe.checkedAt ? ` at ${connection.deploymentProbe.checkedAt}` : ""}. Recorded
        checks are historical.
      </p>
      {adminView ? (
        <>
          <h3>Connect to ChatGPT</h3>
          <p>Read-only admin view. Only the app owner can register a callback.</p>
          {adminView.callbackRegisteredAt ? (
            <p>
              CU Launch registered the callback on{" "}
              <time dateTime={adminView.callbackRegisteredAt.toISOString()}>
                {adminView.callbackRegisteredAt.toUTCString()}
              </time>. The owner still needs to verify the connection in ChatGPT.
            </p>
          ) : (
            <p>
              CU Launch has no recorded callback registration.{" "}
              {connection?.chatGpt
                ? "The owner can register the callback from ChatGPT here on the Overview tab."
                : "Callback registration is currently unavailable."}
            </p>
          )}
          {connection?.chatGpt ? (
            <details>
              <summary>OAuth settings</summary>
              <p>Public client ID <code>{connection.chatGpt.clientId}</code> (no client secret)</p>
              <p>Default scope <code style={{ overflowWrap: "anywhere" }}>{connection.chatGpt.defaultScope}</code></p>
              <p>Base scopes <code>{connection.chatGpt.baseScopes.join(" ")}</code></p>
            </details>
          ) : null}
        </>
      ) : ownerAppId && connection?.chatGpt ? (
        <>
          <h3>Connect to ChatGPT</h3>
          <ol>
            <li>
              In ChatGPT Work, open Plugins → Add → Add custom MCP server. Keep the connection private. Enter
              the endpoint above and choose OAuth with a predefined public client.
            </li>
            <li>
              Use client ID <code>{connection.chatGpt.clientId}</code> with no client secret. Set the default
              scope to <code style={{ overflowWrap: "anywhere" }}>{connection.chatGpt.defaultScope}</code>.
              Use <code>{connection.chatGpt.baseScopes.join(" ")}</code> for the base scopes.
            </li>
            <li>
              {connection.chatGpt.callbackRegisteredAt ? (
                <>
                  Callback registered. Return to ChatGPT and select Connect.
                  <McpCallbackForm key="repair" appId={ownerAppId} repair />
                </>
              ) : (
                <>
                  Copy the callback URL ChatGPT generates, then register it here.
                  <McpCallbackForm appId={ownerAppId} />
                </>
              )}
            </li>
            <li>
              Sign in with your Cedarville account and run <code>get_server_info</code>. Give Plugin Creator
              the registered App ID to connect your private plugin.
            </li>
          </ol>
        </>
      ) : null}
      <p>
        Authenticate in the intended host, discover its tools, and verify get_server_info. Publishing and
        plugin creation do not verify that connection. Sites is not required.
      </p>
    </section>
  );
}
