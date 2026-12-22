import { repositoryAccessForActor } from "../app-requests/get-app-summary";
import { recordAuditEvent } from "@/lib/audit";
import { prisma } from "@/lib/db";
import { PortalApiError } from "../portal-api/errors";
import { appLogProviders } from "../portal-mcp/admin/logs/service";
import { LogReadBudget } from "../portal-mcp/admin/logs/http";
import { diagnose, planning, sharing, supportDraft } from "./advice";
import { inspectImport } from "./readiness";
import { getEffectivePublishingSetupStatus } from "../publishing/setup/status";

export async function appGuide(
  actor: { userId: string; isAdmin: boolean },
  appId: string,
  draft = false,
) {
  const app = await prisma.appRequest.findFirst({
    where: {
      id: appId,
      ...(!actor.isAdmin && { userId: actor.userId }),
      publishStatus: { not: "DELETED" },
    },
    select: {
      id: true,
      repositoryAccessNote: true,
      submittedConfig: true,
      appName: true,
      supportReference: true,
      repositoryOwner: true,
      repositoryName: true,
      repositoryDefaultBranch: true,
      repositoryStatus: true,
      repositoryAccessStatus: true,
      repositoryImport: { select: { preparationStatus: true } },
      publishingSetupStatus: true,
      publishingSetupErrorSummary: true,
      publishStatus: true,
      publishSetupChecks: {
        select: {
          checkKey: true,
          status: true,
          checkedAt: true,
          metadata: true,
        },
      },
      publishAttempts: {
        take: 1,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          status: true,
          dispatchReviewAt: true,
          errorSummary: true,
          githubWorkflowRunId: true,
        },
      },
    },
  });
  if (!app) throw new PortalApiError("NOT_FOUND", "App not found.");
  const {
    repositoryOwner: owner,
    repositoryName: name,
    repositoryDefaultBranch: branch,
  } = app;
  const attempt = app.publishAttempts[0];
  const ready = app.repositoryStatus === "READY" && owner && name;
  const preparation =
    ready &&
    branch &&
    app.repositoryImport &&
    ["PENDING_USER_CHOICE", "FAILED", "BLOCKED"].includes(
      app.repositoryImport.preparationStatus,
    )
      ? await inspectImport(owner, name, branch, app.submittedConfig)
      : null;
  const access = await repositoryAccessForActor(actor, app);
  const setup = getEffectivePublishingSetupStatus(app);
  const checks = app.publishSetupChecks.map(
    ({ checkKey, status, checkedAt, metadata }) => {
      const repairable =
        !!metadata &&
        typeof metadata === "object" &&
        "repairable" in metadata &&
        metadata.repairable === true;
      const action =
        status === "PASS"
          ? "Verified"
          : repairable
            ? "Run Repair Publishing Setup once. It may restart the app."
            : checkKey.startsWith("github_workflow")
              ? "Review the workflow on the default branch with Codex."
              : "Ask IT to verify this prerequisite before retrying.";
      return {
        checkKey,
        status,
        checkedAt: checkedAt.toISOString(),
        repairable,
        action,
      };
    },
  );
  let failure = null;
  let workflowUrl = null;
  if (attempt?.dispatchReviewAt) {
    failure = {
      code: "DISPATCH_UNCERTAIN",
      action: "Ask IT to reconcile this run before another deployment.",
      retryable: false,
      ownerActionRequired: false,
      administratorActionRequired: true,
    };
  } else if (attempt?.status === "FAILED" && app.publishStatus === "FAILED") {
    const run = attempt.githubWorkflowRunId;
    let evidence = "";
    if (
      ready &&
      run &&
      /^\d+$/.test(run) &&
      /^[\w.-]+$/.test(name) &&
      /^[\w-]+$/.test(owner)
    ) {
      workflowUrl = `https://github.com/${owner}/${name}/actions/runs/${run}`;
      const budget = new LogReadBudget(fetch, { overallMs: 8000 });
      try {
        const page = await appLogProviders.readGitHub(
          { owner, repo: name, runId: run },
          { maxLines: 1200, logKind: "both" },
          budget,
        );
        evidence = page.entries
          .filter((j) => j.conclusion === "failure")
          .map((j) => j.text)
          .join("\n");
      } catch {
        /* Expired logs still leave the saved attempt. */
      } finally {
        budget.close();
      }
    }
    failure = diagnose(evidence + "\n" + (attempt.errorSummary ?? ""));
  } else if (setup === "BLOCKED" || setup === "NEEDS_REPAIR") {
    failure = diagnose(app.publishingSetupErrorSummary ?? "setup");
  }
  if (ready && (preparation || workflowUrl)) {
    const current = await prisma.appRequest.findFirst({
      where: {
        id: appId,
        ...(!actor.isAdmin && { userId: actor.userId }),
        repositoryOwner: owner,
        repositoryName: name,
        publishStatus: app.publishStatus,
      },
      select: {
        publishAttempts: {
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { id: true, githubWorkflowRunId: true },
        },
      },
    });
    if (
      !current ||
      current.publishAttempts[0]?.id !== attempt?.id ||
      current.publishAttempts[0]?.githubWorkflowRunId !==
        attempt?.githubWorkflowRunId
    )
      throw new PortalApiError(
        "CONFLICT",
        "App changed. Recheck publishing status.",
      );
  }
  const issue =
    failure?.action ??
    preparation?.action ??
    "Describe the integration, access or recovery assistance needed.";
  if (draft)
    await recordAuditEvent("SUPPORT_DRAFT_CREATED", {
      actorUserId: actor.userId,
      requestId: appId,
      category: failure?.code ?? preparation?.mode ?? "GENERAL",
    });
  return {
    appId,
    appName: app.appName,
    setup,
    checks,
    repository: app.repositoryStatus,
    githubAccess: access.status,
    preparation,
    attemptId: attempt?.id ?? null,
    publishStatus: app.publishStatus,
    workflowUrl,
    failure,
    codexPrompt: `Review CU Launch app ${appId}. ${issue} Explain the cause and test a proposed fix locally. Ask before pushing, repairing or deploying.`,
    supportDraft: draft
      ? supportDraft(app.appName, app.supportReference, issue)
      : null,
    planning,
    sharing,
  };
}

// Diagnostics must never prevent the caller from reading the recorded state.
// The guide independently checks ownership, then verifies the run after reading.
export async function latestFailure(
  actor: { userId: string; isAdmin: boolean },
  appId: string,
  attemptId: string,
) {
  try {
    const report = await appGuide(actor, appId);
    return report.attemptId === attemptId ? report.failure : null;
  } catch {
    return null;
  }
}
