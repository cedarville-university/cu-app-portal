"use client";

import React, { useActionState } from "react";
import { registerMcpCallbackAction } from "./mcp-callback-action";

export function McpCallbackForm({ appId, repair = false }: { appId: string; repair?: boolean }) {
  const [message, action, pending] = useActionState(registerMcpCallbackAction.bind(null, appId), "");
  if (repair) return (
    <form action={action}>
      <input type="hidden" name="intent" value="repair" />
      <p>If Microsoft says you need an assignment (AADSTS50105), repair access here and retry sign-in.</p>
      <button type="submit" className="button" disabled={pending}>
        {pending ? "Checking access…" : "Repair sign-in access"}
      </button>
      <p role="status">{message}</p>
    </form>
  );
  return (
    <form action={action}>
      <label className="field">
        ChatGPT callback URL
        <input
          type="url"
          name="callbackUrl"
          maxLength={200}
          autoComplete="off"
          required
          placeholder="https://chatgpt.com/connector/oauth/…"
          aria-describedby="callback-help"
        />
      </label>
      <p id="callback-help">
        Use the URL shown in your own connection settings. Never paste a sign-in response or code.
      </p>
      <button type="submit" className="button" disabled={pending}>
        {pending ? "Registering…" : "Register callback"}
      </button>
      <p role="status">{message}</p>
    </form>
  );
}
