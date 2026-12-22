"use client";
import {refreshMessages} from "./refresh-error";

import React, { useEffect, useState } from "react";
import type { DependencyObservation } from "./results";

type RefreshState = {
  request: { method: "GET" | "POST" } | null;
  queued: boolean;
  result: DependencyObservation | null;
  unavailable: boolean;
  reason?:string;
};

export function useGitHubReviewRefresh(appId: string, repository: string | null, autoRefresh: boolean) {
  const [state, setState] = useState<RefreshState>(() => ({
    request: autoRefresh ? { method: "GET" } : null, queued: false, result: null, unavailable: false,
  }));
  const { request } = state;

  useEffect(() => {
    if (!request || !repository) return;
    const controller = new AbortController();
    function finish(dependency: DependencyObservation | null,reason?:string) {
      if (controller.signal.aborted) return;
      setState(previous => {
        // An update can merge while a manual refresh is in flight. Read again after it finishes.
        if (previous.queued) return { ...previous, request: { method: "POST" }, queued: false };
        return { request: null, queued: false, result: dependency ?? previous.result, unavailable: !dependency,reason };
      });
    }
    async function loadReview(method: "GET" | "POST") {
      try {
        const response = await fetch(`/api/apps/${encodeURIComponent(appId)}/security-review`, {
          method,
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) {
          const key=response.headers?.get("X-Review-Error") as keyof typeof refreshMessages;
          return finish(null,Object.hasOwn(refreshMessages,key)?refreshMessages[key]:refreshMessages.UNKNOWN);
        }
        const current: { repository: string; dependency: DependencyObservation } = await response.json();
        if (current.repository !== repository) throw new Error("App repository changed");
        finish(current.dependency);
      } catch {
        finish(null);
      }
    }
    void loadReview(request.method);
    return () => controller.abort();
  }, [appId, repository, request]);

  function refresh() {
    setState(previous => previous.request
      ? { ...previous, queued: true }
      : { ...previous, request: { method: "POST" }, unavailable: false });
  }

  return { reason:state.reason,result: state.result, loading: Boolean(request), unavailable: state.unavailable, refresh };
}

export function GitHubRefreshButton({ loading, unavailable, refresh, reason }: {
  reason?:string;
  loading: boolean;
  unavailable: boolean;
  refresh: () => void;
}) {
  return <>
    {loading && <p role="status">Checking GitHub for current dependency alerts and updates…</p>}
    {unavailable && <p role="status">Live update information from GitHub is unavailable. Any displayed results are from the last saved review. {reason}</p>}
    <button type="button" className="btn btn--ghost" disabled={loading} onClick={refresh}>
      Refresh from GitHub
    </button>
  </>;
}
