import {latestFailure} from "@/features/experience/guide";
import { inspectImport } from "@/features/experience/readiness";
import { Readiness } from "@/features/experience/panels";
import { AppHealthPanel } from "@/features/app-details/app-health-panel";
import { ImportServicesHandoff } from "@/features/repository-imports/import-services-handoff";
import { savedImportedFeatures } from "@/features/repository-imports/features";
import { getImportedLoginReview, needsImportedLoginReview } from "@/features/repository-imports/login-review";
import { buildImportedLoginReviewPrompt } from "@/features/repository-imports/import-login-guidance";
import { LoginReviewPanel } from "@/features/repository-imports/login-review-panel";
import { getAppPageMetadata } from "@/features/navigation/page-metadata";
import React from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Prisma } from "@prisma/client";
import { appAccessWhere, userHasAdminRole } from "@/features/app-requests/access";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { PendingSubmitButton } from "@/features/forms/pending-submit-button";
import {
  deriveOnboardingState,
  type OnboardingPathChoice,
  type OnboardingStateInput,
} from "@/features/onboarding/state";
import { OnboardingProgressRefresh } from "@/features/onboarding/progress-refresh";
import { OnboardingStepShell } from "@/features/onboarding/step-shell";
import {
  publishToAzureAction,
  retryPublishAction,
} from "@/features/publishing/actions";
import {
  getPublishEligibility,
  getPublishingSetupRepairEligibility,
} from "@/features/publishing/eligibility";
import { repairPublishingSetupAction } from "@/features/publishing/setup/actions";
import {
  retryRepositoryBootstrapAction,
  saveGitHubUsernameAndGrantAccessAction,
} from "@/features/repositories/actions";
import { resolveRepositoryAccessForActor } from "@/features/repositories/actor-access";
import {
  prepareExistingAppAction,
  retryRepositoryImportAction,
  retryLocalUploadAction,
  verifyExistingAppPreparationAction,
} from "@/features/repository-imports/actions";
import {
  buildCodexHandoffPrompt,
  buildLocalCodexGitSetupPrompt,
  LOCAL_REPAIR_CONFIRMATION_LABEL,
  LOCAL_UPLOAD_CONFIRMATION_LABEL,
} from "@/features/repositories/codex-handoff";
import { CopyCodexHandoffButton } from "@/features/repositories/copy-codex-handoff-button";
import { CodexPreparationChecklist } from "@/features/repositories/codex-preparation-checklist";
import { prisma } from "@/lib/db";

function isLocalSource(config: unknown) {
  return Boolean(
    config &&
      typeof config === "object" &&
      "localOnlySource" in config &&
      config.localOnlySource === true,
  );
}

function parsePathChoice(
  value: string | string[] | undefined,
): OnboardingPathChoice {
  return value === "starter" || value === "customize" ? value : null;
}

function parseAccountChoice(value: string | string[] | undefined) {
  return value === "existing" || value === "new" ? value : null;
}

function accountChoiceHref(
  requestId: string,
  pathChoice: OnboardingPathChoice,
  accountChoice: "existing" | "new",
) {
  const query = new URLSearchParams();
  if (pathChoice) query.set("path", pathChoice);
  query.set("account", accountChoice);
  return `/onboarding/${requestId}?${query.toString()}`;
}

function PublishForm({
  requestId,
  label = "Publish to Azure",
}: {
  requestId: string;
  label?: string;
}) {
  return (
    <form action={publishToAzureAction.bind(null, requestId)}>
      <PendingSubmitButton
        idleLabel={label}
        pendingLabel="Publishing to Azure..."
        statusText="Creating the Azure home for your app and starting publication."
        variant="primary-solid"
      />
    </form>
  );
}

function PublishingSetupForm({
  requestId,
  label,
}: {
  requestId: string;
  label: "Finish publishing setup" | "Fix publishing setup";
}) {
  return (
    <form action={repairPublishingSetupAction.bind(null, requestId)}>
      <PendingSubmitButton
        idleLabel={label}
        pendingLabel="Checking publishing setup..."
        statusText="Refreshing the protected settings that connect this app to Cedarville publishing."
        variant="primary-solid"
      />
    </form>
  );
}

function RetryPublishForm({ requestId }: { requestId: string }) {
  return (
    <form action={retryPublishAction.bind(null, requestId)}>
      <PendingSubmitButton
        idleLabel="Try publishing again"
        pendingLabel="Starting another publish..."
        statusText="Starting a new publishing attempt and checking its protected setup."
        variant="primary-solid"
      />
    </form>
  );
}

function formatTechnicalValue(value: unknown) {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

function PublishingTechnicalDetails({
  supportReference,
  checks,
  summaries = [],
  showProviderDiagnostics = false,
}: {
  supportReference: string;
  checks: Array<{
    checkKey: string;
    status: string;
    message: string;
    metadata: unknown;
  }>;
  summaries?: Array<string | null | undefined>;
  showProviderDiagnostics?: boolean;
}) {
  const technicalSummaries = showProviderDiagnostics
    ? ([...new Set(summaries.filter(Boolean))] as string[])
    : [];

  return (
    <details className="onboarding-step-shell__support">
      <summary>Technical details for support</summary>
      <p>
        If you need help, share this support reference:{" "}
        <code>{supportReference}</code>
      </p>
      {technicalSummaries.length ? (
        <>
          <h3>Recorded system details</h3>
          <ul>
            {technicalSummaries.map((summary) => (
              <li key={summary}>{summary}</li>
            ))}
          </ul>
        </>
      ) : null}
      {checks.length ? (
        <ul>
          {checks.map((check) => {
            const metadata =
              check.metadata &&
              typeof check.metadata === "object" &&
              !Array.isArray(check.metadata)
                ? Object.entries(check.metadata)
                : [];

            return (
              <li key={check.checkKey}>
                <p>
                  Check key: <code>{check.checkKey}</code>
                </p>
                <p>
                  Result: {check.status === "PASS" ? "Passed" : "Needs attention"}
                </p>
                {showProviderDiagnostics ? <p>{check.message}</p> : null}
                {showProviderDiagnostics && metadata.length ? (
                  <ul>
                    {metadata.map(([key, value]) => (
                      <li key={key}>
                        <code>{key}</code>: {formatTechnicalValue(value)}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </details>
  );
}

function PreparationForm({
  requestId,
  mode,
  reviewHead,
  label,
  pendingLabel,
  statusText,
}: {
  requestId: string;
  reviewHead?:string|null;
  mode: "DIRECT_COMMIT" | "PULL_REQUEST";
  label: string;
  pendingLabel: string;
  statusText: string;
}) {
  return (
    <form action={prepareExistingAppAction.bind(null, requestId)}>
      {reviewHead && <input type="hidden" name="reviewHead" value={reviewHead}/>}
      <input type="hidden" name="preparationMode" value={mode} />
      <PendingSubmitButton
        idleLabel={label}
        pendingLabel={pendingLabel}
        statusText={statusText}
        variant="primary-solid"
      />
    </form>
  );
}

function GitHubUsernameForm({
  requestId,
  githubUsername,
  label = "Send repository invite",
}: {
  requestId: string;
  githubUsername: string | null;
  label?: string;
}) {
  return (
    <form
      action={saveGitHubUsernameAndGrantAccessAction.bind(null, requestId)}
      className="wizard-inline-form"
    >
      <label>
        GitHub username
        <input
          className="form-control"
          name="githubUsername"
          required
          autoComplete="username"
          defaultValue={githubUsername ?? ""}
        />
      </label>
      <p className="form-help">
        Enter the username you chose for GitHub, not your email address or
        display name. You can find it by opening your GitHub profile: it
        appears after github.com/ in your profile address.
      </p>
      <PendingSubmitButton
        idleLabel={label}
        pendingLabel="Sending invite..."
        statusText="Requesting access to your app's private code home."
        variant="primary-solid"
      />
    </form>
  );
}

function ConfirmGitHubInvitationForm({
  requestId,
  githubUsername,
}: {
  requestId: string;
  githubUsername: string | null;
}) {
  return (
    <form action={saveGitHubUsernameAndGrantAccessAction.bind(null, requestId)}>
      <input type="hidden" name="accessPurpose" value="confirmation" />
      <input
        type="hidden"
        name="githubUsername"
        value={githubUsername ?? ""}
      />
      <PendingSubmitButton
        idleLabel="I've accepted the invitation"
        pendingLabel="Checking GitHub access..."
        statusText="Asking GitHub to confirm your repository access."
        variant="primary-solid"
      />
    </form>
  );
}

function stateInputForApp(
  app: Prisma.AppRequestGetPayload<{
    include: {
      repositoryImport: true;
      publishAttempts: true;
      publishSetupChecks: true;
    };
  }>,
  pathChoice: OnboardingPathChoice,
  repositoryAccessStatus: OnboardingStateInput["repositoryAccessStatus"],
): OnboardingStateInput {
  return {
    sourceOfTruth: app.sourceOfTruth,
    repositoryStatus: app.repositoryStatus,
    repositoryUrl: app.repositoryUrl,
    repositoryAccessStatus,
    importStatus: app.repositoryImport?.importStatus ?? null,
    preparationStatus: app.repositoryImport?.preparationStatus ?? null,
    preparationMode: app.repositoryImport?.preparationMode ?? null,
    compatibilityStatus: app.repositoryImport?.compatibilityStatus ?? null,
    publishingSetupStatus: app.publishingSetupStatus,
    publishStatus: app.publishStatus,
    isLocalSource: isLocalSource(app.submittedConfig),
    pathChoice,
  };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ requestId: string }>;
}) {
  const { requestId } = await params;
  return getAppPageMetadata(requestId, "setup");
}

export default async function AppOnboardingPage({
  params,
  searchParams,
}: {
  params: Promise<{ requestId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { requestId } = await params;
  const query = (await searchParams) ?? {};
  const userId = await getCurrentUserIdOrNull();
  if (!userId) notFound();

  const isAdmin = await userHasAdminRole(userId);
  const app = await prisma.appRequest.findFirst({
    where: appAccessWhere(requestId, userId, isAdmin),
    include: {
      repositoryImport: true,
      publishAttempts: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
      publishSetupChecks: {
        orderBy: { checkedAt: "desc" },
        take: 7,
      },
    },
  });
  if (!app) notFound();

  const currentActor = await prisma.user.findUnique({
    where: { id: userId },
    select: { githubUsername: true, email: true },
  });
  if (!currentActor) notFound();

  if (app.sourceOfTruth === "IMPORTED_REPOSITORY" && isLocalSource(app.submittedConfig)
      && (app.repositoryStatus === "PENDING" || app.repositoryStatus === "FAILED")) {
    const busy = app.maintenanceLeaseExpiresAt && app.maintenanceLeaseExpiresAt > new Date();
    return (
      <main>
        <h1>{app.appName}</h1>
        <p>{busy ? "GitHub setup is in progress. Refresh this page to check its status."
          : "GitHub setup is incomplete. Resume this upload to continue with the same app and repository."}</p>
        {!busy && (isAdmin || app.userId === userId) && (
          <form action={retryLocalUploadAction.bind(null, app.id)}>
            <button type="submit" className="button button--primary">Resume upload</button>
          </form>
        )}
        <a href={`/onboarding/${app.id}`}>Check setup status</a>
      </main>
    );
  }
  const pathChoice = parsePathChoice(query.path);
  const accountChoice = parseAccountChoice(query.account);
  const actorRepositoryAccess = await resolveRepositoryAccessForActor({
    requestId: app.id,
    actorUserId: userId,
    githubUsername: currentActor.githubUsername,
    legacyStatus: app.repositoryAccessStatus,
    legacyNote: app.repositoryAccessNote,
  });
  const repositoryAccessStatus = actorRepositoryAccess.status;
  const stateInput = stateInputForApp(
    app,
    pathChoice,
    repositoryAccessStatus,
  );
  const derivedState = deriveOnboardingState(stateInput);
  const failedPublishEligibility = getPublishEligibility(stateInput, {
    allowedPublishStatuses: ["FAILED"],
    allowFailedSetupRetry: true,
  });
  const setupActionEligibility =
    getPublishingSetupRepairEligibility(stateInput);
  const state =
    derivedState.kind === "PUBLISH_FAILED" &&
    !failedPublishEligibility.eligible &&
    failedPublishEligibility.reason === "PREPARATION_NOT_COMMITTED"
      ? deriveOnboardingState({ ...stateInput, publishStatus: "NOT_STARTED" })
      : derivedState;
  const importFeatures = savedImportedFeatures(app.submittedConfig);
  const loginReview = needsImportedLoginReview(app) && ["READY_TO_PUBLISH", "PUBLISH_FAILED"].includes(state.kind)
    ? await getImportedLoginReview({ userId, isAdmin }, app.id) : null;
  const loginReviewPanel = loginReview ? <LoginReviewPanel appId={app.id} review={loginReview} prompt={buildImportedLoginReviewPrompt(app)} /> : null;
  const showImportHandoff = [
    "PREPARATION_READY", "PREPARATION_FAILED", "PREPARATION_CONFLICT",
    "PREPARATION_REVIEW_OPEN", "PUBLISHING_SETUP_NOT_STARTED",
    "PUBLISHING_SETUP_REPAIR_REQUIRED", "READY_TO_PUBLISH", "PUBLISH_FAILED",
  ].includes(state.kind);
  const importHandoff = app.sourceOfTruth === "IMPORTED_REPOSITORY" &&
    !isLocalSource(app.submittedConfig) && showImportHandoff &&
    app.repositoryStatus === "READY" && app.publishingSetupStatus !== "REPAIRING" &&
    app.repositoryUrl ? (
    repositoryAccessStatus === "GRANTED" ? (
      <ImportServicesHandoff repositoryUrl={app.repositoryUrl} appName={app.appName}
        sourceRepositoryUrl={app.repositoryImport?.sourceRepositoryUrl ?? app.repositoryUrl}
        requestId={app.id} defaultBranch={app.repositoryDefaultBranch}
        features={importFeatures} gitAuthor={currentActor}
        preparationErrorSummary={app.repositoryImport?.compatibilityStatus === "UNSUPPORTED"
          ? app.repositoryImport.preparationErrorSummary : null} />
    ) : (
      <section className="info-box" aria-label="Codex handoff">
        <h2>Continue with Codex</h2>
        <p>
          Codex needs access to your private managed code home before it can
          work on your imported app. Complete the
          GitHub invitation below; the handoff instructions will appear here
          when access is confirmed.
        </p>
        {repositoryAccessStatus === "INVITED" ? (
          <>
            <a href={app.repositoryUrl} target="_blank" rel="noreferrer">
              Open your GitHub invitation
            </a>
            <ConfirmGitHubInvitationForm requestId={app.id}
              githubUsername={currentActor.githubUsername} />
          </>
        ) : (
          <GitHubUsernameForm requestId={app.id}
            githubUsername={currentActor.githubUsername} />
        )}
      </section>
    )) : null;
  const attempt=app.publishAttempts[0];
  const diagnosis=state.kind==="PUBLISH_FAILED" && (app.userId===userId || isAdmin) && attempt?.id && !attempt.dispatchReviewAt
    ? await latestFailure({userId,isAdmin},app.id,attempt.id):null;
  const onboardingHelp = (
    <>
      {query.resumed === "1" && <p role="status">Resuming an existing CU Launch app. Your new import choices were not applied.</p>}
      {(app.userId === userId || isAdmin) && <p><Link prefetch={false} href={`/download/${app.id}/guide`}>Check publishing readiness and get help</Link></p>}
      {diagnosis && <p className="warning-box">Suggested next step · {diagnosis.action}</p>}
      {importHandoff}
      {app.publishStatus === "FAILED" ? (
        <div className="info-box">
          <p>Open app details to add environment variables or delete this app.</p>
          <Link className="btn btn--secondary" href={`/download/${app.id}`}>
            Open app details
          </Link>
        </div>
      ) : null}
    </>
  );
  const repositoryDetails = app.repositoryUrl ? (
    <>
      <p>
        <a href={app.repositoryUrl} target="_blank" rel="noreferrer">
          Open your private code home on GitHub
        </a>
      </p>
    </>
  ) : undefined;
  const publishingTechnicalDetails = (
    <>
      <PublishingTechnicalDetails
        supportReference={app.supportReference}
        checks={app.publishSetupChecks}
        summaries={[
          app.publishErrorSummary,
          app.publishingSetupErrorSummary,
          app.publishAttempts[0]?.errorSummary,
        ]}
        showProviderDiagnostics={isAdmin}
      />
    </>
  );

  if (state.kind === "IMPORT_PENDING") {
    const isQueued = state.phase === "QUEUED";
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title={
            isQueued
              ? "Your app is queued to be copied"
              : "Your app is being copied"
          }
          explanation={
            isQueued
              ? "The saved import is waiting for a protected worker. No action is needed while it waits."
              : "The protected worker is copying the repository history into its managed Cedarville code home."
          }
          next="This page will move to preparation automatically when the managed copy is ready."
          details={publishingTechnicalDetails}
        >
          <OnboardingProgressRefresh statusText="The portal checks import progress automatically. You can leave this page open." />
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "REPOSITORY_PENDING") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title="The portal is creating your app's code home"
          explanation="The portal is creating a private online home for your app's code. This usually finishes within a few minutes, and no action is needed while it runs."
          next="This page will move to the next safe code step automatically when the code home is ready."
          details={publishingTechnicalDetails}
        >
          <OnboardingProgressRefresh statusText="The portal checks the code home automatically while setup continues. You can leave this page open." />
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "REPOSITORY_FAILED") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title="The app's code home needs another try"
          explanation="The portal could not finish the protected code-home setup. Try again to have the portal create or reconnect that private code home using the saved starter."
          next="When the code home is ready, this page moves to the next safe code step automatically. If the same message returns, share the support reference with the portal support team."
          details={publishingTechnicalDetails}
        >
          <div className="wizard-actions">
            <p role="alert">
              The code-home setup did not finish. Your starter and saved request
              are safe. Trying again does not publish your app or delete its
              saved work.
            </p>
            <form action={retryRepositoryBootstrapAction.bind(null, app.id)}>
              <PendingSubmitButton
                idleLabel="Try code-home setup again"
                pendingLabel="Trying code-home setup again..."
                statusText="The portal is retrying the protected code-home setup without publishing the app."
                variant="primary-solid"
              />
            </form>
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "IMPORT_FAILED" && app.repositoryImport) {
    const canRetryImport = app.userId === userId || isAdmin;

    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title="We couldn't copy your app yet"
          explanation="The portal did not finish making a managed Cedarville copy. It left this request unchanged so it will not overwrite or delete any repository files."
          next={
            canRetryImport
              ? "Try the saved import again. The portal records a new attempt and safely resumes the same managed target."
              : "Ask the app owner or a portal administrator to retry the saved import."
          }
          supportReference={app.supportReference}
        >
          <div className="wizard-actions">
            {app.repositoryImport.importErrorSummary ? (
              <p role="alert">
                {isAdmin
                  ? app.repositoryImport.importErrorSummary
                  : "The managed copy did not finish. Start again from the saved source repository."}
              </p>
            ) : null}
            {canRetryImport ? (
              <form action={retryRepositoryImportAction.bind(null, app.id)}>
                <PendingSubmitButton
                  idleLabel="Try import again"
                  pendingLabel="Starting another import..."
                  statusText="Creating a new protected import attempt without deleting the saved request."
                  variant="primary-solid"
                />
              </form>
            ) : null}
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "GENERATED_PATH_CHOICE") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title="Your starter app is ready"
          explanation="You can publish the starter exactly as it is, or customize it first with Codex, an assistant that can make app changes for you. Publishing the starter does not require an account for the private code home."
          next="Choose whether to put this starter online as-is or make changes before publishing."
          supportReference={app.supportReference}
        >
          <div className="wizard-actions">
            <div>
              <p>I want to publish my app online without changing this starter.</p>
              <PublishForm requestId={app.id} label="Publish the starter now" />
            </div>
            <div>
              <p>I want to customize my app with Codex before publishing it.</p>
              <Link
                className="btn btn--secondary"
                href={`/onboarding/${app.id}?path=customize`}
              >
                Customize it with Codex first
              </Link>
            </div>
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "GITHUB_ACCOUNT_REQUIRED") {
    let accountAction: React.ReactNode;

    if (currentActor.githubUsername || accountChoice === "existing") {
      accountAction = (
        <>
          {repositoryAccessStatus === "FAILED" && actorRepositoryAccess.note ? (
            <p role="alert">{actorRepositoryAccess.note}</p>
          ) : null}
          <GitHubUsernameForm
            requestId={app.id}
            githubUsername={currentActor.githubUsername}
            label={
              repositoryAccessStatus === "FAILED"
                ? "Try GitHub access again"
                : "Send repository invite"
            }
          />
        </>
      );
    } else if (accountChoice === "new") {
      accountAction = (
        <div className="wizard-actions">
          <ol>
            <li>Open GitHub account creation using the button below.</li>
            <li>
              Follow GitHub&apos;s prompts and choose a GitHub username. Save
              that username—you will enter it in the portal next.
            </li>
            <li>Complete GitHub&apos;s verification and sign in to the new account.</li>
            <li>Return to this portal tab and select I created my account.</li>
          </ol>
          <a
            className="btn btn--primary-solid"
            href="https://github.com/signup"
            target="_blank"
            rel="noreferrer"
          >
            Create a GitHub account
          </a>
          <Link
            className="btn btn--secondary"
            href={accountChoiceHref(app.id, pathChoice, "existing")}
          >
            I created my account
          </Link>
        </div>
      );
    } else {
      accountAction = (
        <div className="wizard-actions">
          <Link
            className="btn btn--secondary"
            href={accountChoiceHref(app.id, pathChoice, "existing")}
          >
            I already have a GitHub account
          </Link>
          <Link
            className="btn btn--primary-solid"
            href={accountChoiceHref(app.id, pathChoice, "new")}
          >
            I need to create one
          </Link>
        </div>
      );
    }

    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title="Give Codex access to your app code"
          explanation="GitHub is the private online home for your app's code. The portal needs your GitHub username so it can invite your signed-in account to that private home."
          next="After access is ready, the portal will give you one prompt to paste into Codex."
          supportReference={app.supportReference}
        >
          {accountAction}
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "GITHUB_INVITATION_PENDING") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title="Accept your invitation to the app code"
          explanation="GitHub sent your signed-in account an invitation to this app's private online code home. Open GitHub, accept the invitation, and then ask the portal to check again."
          next="When GitHub confirms access, the portal will give you the Codex customization prompt."
          supportReference={app.supportReference}
        >
          <div className="wizard-actions">
            {app.repositoryUrl ? (
              <a
                className="btn btn--secondary"
                href={app.repositoryUrl}
                target="_blank"
                rel="noreferrer"
              >
                Open your GitHub invitation
              </a>
            ) : null}
            <p>Accept the invitation on GitHub before continuing.</p>
            <ConfirmGitHubInvitationForm
              requestId={app.id}
              githubUsername={currentActor.githubUsername}
            />
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "CODEX_CUSTOMIZATION" && app.repositoryUrl) {
    const isAlreadyPublished = app.publishStatus === "SUCCEEDED";
    const prompt = buildCodexHandoffPrompt(
      app.repositoryUrl,
      app.appName,
      app.id,
      { defaultBranch: app.repositoryDefaultBranch, gitAuthor: currentActor },
    );

    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title="Customize your app with Codex"
          explanation={
            isAlreadyPublished
              ? "Your app is already online. Codex can make and verify later changes for you. Create a local Codex project first, then use the prompt below from inside that project so Codex works in the correct folder."
              : "Codex is an assistant that can make and verify app changes for you. Create a local Codex project first, then use the prompt below from inside that project so Codex works in the correct folder."
          }
          next={
            isAlreadyPublished
              ? "After Codex says the finished changes were pushed successfully, open app details to publish those changes when you are ready."
              : "After Codex says the finished changes were pushed successfully, return here and publish the app to Azure."
          }
          supportReference={app.supportReference}
          details={repositoryDetails}
        >
          <div className="wizard-actions">
            <CodexPreparationChecklist
              appName={app.appName}
              folderKind="new"
            />
            <pre className="wizard-prompt">
              <code>{prompt}</code>
            </pre>
            <CopyCodexHandoffButton prompt={prompt} />
            <p>
              Follow only the sign-in or invitation steps Codex cannot complete
              for you. Do not share passwords or secret values.
            </p>
            {isAlreadyPublished ? (
              <>
                {app.publishUrl ?? app.primaryPublishUrl ? (
                  <a
                    className="btn btn--primary-solid"
                    href={app.publishUrl ?? app.primaryPublishUrl ?? undefined}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open your app
                  </a>
                ) : null}
                <Link className="btn btn--secondary" href={`/download/${app.id}`}>
                  Open app details
                </Link>
              </>
            ) : (
              <PublishForm requestId={app.id} />
            )}
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (
    (state.kind === "LOCAL_CODE_UPLOAD" ||
      state.kind === "LOCAL_CODE_REPAIR") &&
    app.repositoryUrl
  ) {
    const isRepair = state.kind === "LOCAL_CODE_REPAIR";
    const uploaded=app.repositoryOwner && app.repositoryName && app.repositoryDefaultBranch && app.repositoryImport?.preparationStatus==="PENDING_USER_CHOICE"
      ? await inspectImport(app.repositoryOwner,app.repositoryName,app.repositoryDefaultBranch,app.submittedConfig):null;
    const prompt = buildLocalCodexGitSetupPrompt({
      repositoryUrl: app.repositoryUrl,
      appName: app.appName,
      requestId: app.id,
      defaultBranch: app.repositoryDefaultBranch,
      gitAuthor: currentActor,
      importFeatures: savedImportedFeatures(app.submittedConfig),
      preparationErrorSummary: isRepair
        ? isAdmin
          ? app.repositoryImport?.preparationErrorSummary
          : "The uploaded app needs repair before publishing."
        : null,
    });

    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title={
            isRepair
              ? "Repair and upload your local app with Codex"
              : "Upload your local app with Codex"
          }
          explanation={
            isRepair
              ? "The portal found that this app's current runtime cannot be prepared for publishing. Repair the app before confirming another upload. Paste the instructions into Codex so it can explain the portal feedback, update the app safely, test it, and upload the repaired code."
              : "Codex is an assistant that can connect the app folder on your computer to its private GitHub code home. Create a local Codex project from the existing app folder first, then use this prompt inside that project."
          }
          next={
            isRepair
              ? "Wait until Codex says the repair, tests, and upload all succeeded. Then confirm here so the portal can inspect the changed code again."
              : "Wait until Codex says the upload succeeded. Then return here and confirm the upload so the portal can check and prepare the app for publishing."
          }
          supportReference={app.supportReference}
          details={repositoryDetails}
        >
          <div className="wizard-actions">
            {isRepair && app.repositoryImport?.preparationErrorSummary ? (
              <p role="alert">
                {isAdmin
                  ? app.repositoryImport.preparationErrorSummary
                  : "The uploaded app needs repair before publishing. Use the Codex instructions below, then upload the repaired code."}
              </p>
            ) : null}
            <CodexPreparationChecklist
              appName={app.appName}
              folderKind="existing"
            />
            <pre className="wizard-prompt">
              <code>{prompt}</code>
            </pre>
            <CopyCodexHandoffButton prompt={prompt} />
            <p>
              Do not select the confirmation until Codex reports that the push
              to the managed repository succeeded.
            </p>
            {uploaded?.sha && <Readiness report={uploaded}/>}
            <PreparationForm
              requestId={app.id}
              reviewHead={uploaded?.sha}
              mode={uploaded?.mode==="PULL_REQUEST"?"PULL_REQUEST":"DIRECT_COMMIT"}
              label={uploaded?.mode==="PULL_REQUEST"?"Open publishing review":
                isRepair
                  ? LOCAL_REPAIR_CONFIRMATION_LABEL
                  : LOCAL_UPLOAD_CONFIRMATION_LABEL
              }
              pendingLabel="Checking my uploaded code..."
              statusText="Checking the uploaded app and adding the files needed for Azure publishing."
            />
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PREPARATION_READY") {
    const report = app.repositoryOwner && app.repositoryName && app.repositoryDefaultBranch
      ? await inspectImport(app.repositoryOwner,app.repositoryName,app.repositoryDefaultBranch,app.submittedConfig) : null;
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Prepare"
          title="Prepare your app for publishing"
          explanation="The portal will inspect your app and add Cedarville's Azure publishing files. It will not overwrite publishing files that are already there."
          next="If there are no conflicts, the portal will finish publishing setup automatically and show Publish to Azure. If existing files need a decision, it will guide you through a safe GitHub review first."
          supportReference={app.supportReference}
          details={repositoryDetails}
        >
          {report && <Readiness report={report}/>}
          {report?.mode === "BLOCKED" ? <a href={`/onboarding/${app.id}`}>Recheck updated branch</a> : <PreparationForm
            requestId={app.id}
            reviewHead={report?.sha}
            mode={report?.mode === "PULL_REQUEST" ? "PULL_REQUEST" : "DIRECT_COMMIT"}
            label={report?.mode === "PULL_REQUEST" ? "Open publishing review" : "Prepare my app for publishing"}
            pendingLabel="Preparing my app..."
            statusText="Preparing your app files and completing publishing setup automatically."
          />}
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PREPARATION_RUNNING") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Prepare"
          title="The portal is preparing your app"
          explanation="The portal is checking the app and adding the files Azure needs. No action is needed while this work is running."
          next="This page will move to the next safe step as soon as preparation finishes."
          supportReference={app.supportReference}
          details={repositoryDetails}
        >
          <OnboardingProgressRefresh statusText="The portal is checking your app automatically while preparation continues. You can leave this page open." />
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PREPARATION_FAILED") {
    const isUnsupportedCompatibility =
      app.repositoryImport?.compatibilityStatus === "UNSUPPORTED";

    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Prepare"
          title={
            isUnsupportedCompatibility
              ? "This repository is not compatible with managed publishing"
              : "Preparation needs another try"
          }
          explanation={
            isUnsupportedCompatibility
              ? "The repository copy is safe, but CU Launch cannot add its managed Azure publishing files until the app uses a supported structure."
              : "The app is still safe. The portal saved the preparation method you chose and will use that same method for this retry."
          }
          next={
            isUnsupportedCompatibility
              ? "Update the repository to address the compatibility issue, then try preparation again. If you need help, share the support reference with the portal support team."
              : "Try again once. If the same message returns, share the support reference with the portal support team."
          }
          supportReference={app.supportReference}
          details={repositoryDetails}
        >
          <div className="wizard-actions">
            {isUnsupportedCompatibility ? (
              <section
                className="error-box compatibility-error"
                role="alert"
                aria-labelledby="compatibility-error-heading"
              >
                <h2 id="compatibility-error-heading">
                  Publishing compatibility issue
                </h2>
                <p>
                  {app.repositoryImport?.preparationErrorSummary ??
                    "This repository does not match a supported managed publishing runtime."}
                </p>
                <p>
                  Change the repository before trying preparation again. CU
                  Launch has not overwritten or deleted any repository files.
                </p>
              </section>
            ) : app.repositoryImport?.preparationErrorSummary ? (
              <p role="alert">
                {isAdmin
                  ? app.repositoryImport.preparationErrorSummary
                  : "Publishing preparation did not finish. Your repository files remain safe."}
              </p>
            ) : null}
            <PreparationForm
              requestId={app.id}
              mode={state.retryMode}
              label="Try preparation again"
              pendingLabel="Trying preparation again..."
              statusText="Retrying the same safe preparation method used before."
            />
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PREPARATION_CONFLICT") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Prepare"
          title="Review existing publishing files safely"
          explanation="Your app already has publishing files, so the portal will not replace them directly. It can open a pull request, which is a proposed set of changes you can review on GitHub before anything is merged into the app."
          next="Open the safe review, compare the proposed files on GitHub, and merge them only when they look right. The wizard will then check that the approved files reached the app."
          supportReference={app.supportReference}
          details={repositoryDetails}
        >
          <div className="wizard-actions">
            {app.repositoryImport?.preparationErrorSummary ? (
              <p role="alert">
                {isAdmin
                  ? app.repositoryImport.preparationErrorSummary
                  : "Existing publishing files need a safe review before the portal can continue."}
              </p>
            ) : null}
            <PreparationForm
              requestId={app.id}
              mode="PULL_REQUEST"
              label="Open a safe review on GitHub"
              pendingLabel="Opening the GitHub review..."
              statusText="Creating a proposed set of publishing changes for you to review on GitHub."
            />
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PREPARATION_REVIEW_OPEN") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Prepare"
          title="Review and approve the publishing changes"
          explanation="A pull request is a GitHub review page for proposed changes. Open it, review the files, approve the changes, and merge them into the app's main code before returning here."
          next="After you merge the pull request on GitHub, ask the portal to confirm that the publishing files are now part of the app."
          supportReference={app.supportReference}
          details={repositoryDetails}
        >
          <div className="wizard-actions">
            {app.repositoryImport?.preparationPullRequestUrl ? (
              <a
                className="btn btn--secondary"
                href={app.repositoryImport.preparationPullRequestUrl}
                target="_blank"
                rel="noreferrer"
              >
                Open the GitHub review
              </a>
            ) : null}
            {app.repositoryImport?.preparationErrorSummary ? (
              <p role="alert">
                {isAdmin
                  ? app.repositoryImport.preparationErrorSummary
                  : "The publishing changes still need to be reviewed and merged on GitHub."}
              </p>
            ) : null}
            <form
              action={verifyExistingAppPreparationAction.bind(null, app.id)}
            >
              <PendingSubmitButton
                idleLabel="I've approved the changes"
                pendingLabel="Checking the approved changes..."
                statusText="Checking that the reviewed publishing files were merged into the app."
                variant="primary-solid"
              />
            </form>
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "READY_TO_PUBLISH") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title="Your app is ready to publish"
          explanation="Azure is Cedarville's online hosting service for this app. Publishing creates its online home and starts the first release. This usually takes several minutes, and you can safely leave the progress page open."
          next="The portal will check progress automatically and tell you when the app is online or when it needs your help."
          details={publishingTechnicalDetails}
        >
          {importFeatures && (importFeatures.databaseProvider === "postgresql" || importFeatures.entraLogin) ? (
            <p className="info-box">Before publishing, confirm that Codex connected and tested your selected database and login. Publishing setup supplies the services; your app code must use them.</p>
          ) : null}
          {loginReviewPanel}
          {!loginReview || (!loginReview.publishingUpdateRequired && ["REVIEWED", "NOT_REQUIRED"].includes(loginReview.status)) ? <PublishForm requestId={app.id} /> : null}
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PUBLISHING_SETUP_NOT_STARTED") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title="Finish the last check before publishing"
          explanation="The portal needs to confirm the protected connections used to publish this app. This check does not change your app code, start publishing, or delete anything, and it usually takes one or two minutes."
          next="When the connections are ready, this page will offer the button that puts your app online."
          details={publishingTechnicalDetails}
        >
          {setupActionEligibility.eligible ? (
            <PublishingSetupForm
              requestId={app.id}
              label="Finish publishing setup"
            />
          ) : (
            <Link className="btn btn--primary-solid" href="/apps">
              Return to My Apps
            </Link>
          )}
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PUBLISHING_SETUP_CHECKING") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title="The portal is checking publishing setup"
          explanation="The portal is confirming the protected connections that will put your app online. No action is needed; this often finishes within one or two minutes."
          next="This page will move to publishing or show a safe repair step as soon as the check finishes."
          details={publishingTechnicalDetails}
        >
          <OnboardingProgressRefresh statusText="The portal checks this page automatically while publishing setup continues. You can leave it open." />
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PUBLISHING_SETUP_REPAIR_REQUIRED") {
    const isFirstImportedSetup = app.sourceOfTruth === "IMPORTED_REPOSITORY" &&
      app.publishStatus === "NOT_STARTED";
    const setupLabel = isFirstImportedSetup ? "Finish publishing setup" : "Fix publishing setup";
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title={isFirstImportedSetup ? "Finish publishing setup" : "Fix publishing setup before publishing"}
          explanation={isFirstImportedSetup
            ? "The portal still needs to complete the protected connections for your app's first publish. Completing setup does not change your app code, delete resources, or start a publish."
            : "One protected connection needs to be refreshed before the app can go online. The portal can safely refresh it without deleting app code, removing online resources, or starting a publish."}
          next="Setup usually takes one or two minutes. If the same message returns, share the support reference with the portal support team."
          details={publishingTechnicalDetails}
        >
          <div className="wizard-actions">
            <p role="alert">
              Publishing setup needs attention. Your app code and existing
              online resources are safe. Choose {setupLabel} to complete
              the protected connections.
            </p>
            {setupActionEligibility.eligible ? (
              <PublishingSetupForm
                requestId={app.id}
                label={setupLabel}
              />
            ) : (
              <Link className="btn btn--primary-solid" href="/apps">
                Return to My Apps
              </Link>
            )}
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PUBLISHING" && app.publishAttempts[0]?.dispatchReviewAt) {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title="This deployment needs review"
          explanation="GitHub may have accepted the deployment. CU Launch will keep checking for the matching run."
          next={`Contact support with reference ${app.supportReference} to verify the run before retrying.`}
          details={publishingTechnicalDetails}
        >
          <Link className="btn btn--secondary" href="/apps">Return to My Apps</Link>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PUBLISHING") {
    const progressExplanation =
      app.publishStatus === "QUEUED"
        ? "Your app is waiting for Cedarville's publishing service to begin."
        : app.publishStatus === "PROVISIONING"
          ? "The portal is creating the protected online home your app needs."
          : "The portal is sending the app to its online home and checking that it starts correctly.";

    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title="Your app is being published"
          explanation={`${progressExplanation} Publishing often takes several minutes, and no action is needed while it runs.`}
          next="This page will check automatically and show the app details when publishing succeeds. If it stops, the portal will explain the safest next step."
          details={publishingTechnicalDetails}
        >
          <div className="wizard-actions">
            <OnboardingProgressRefresh statusText="The portal checks publishing progress automatically. You can leave this page open." />
            {app.publishAttempts[0]?.githubWorkflowRunUrl ? (
              <a
                className="btn btn--secondary"
                href={app.publishAttempts[0].githubWorkflowRunUrl}
                target="_blank"
                rel="noreferrer"
              >
                Open deployment log
              </a>
            ) : null}
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PUBLISH_FAILED") {
    if (
      !failedPublishEligibility.eligible &&
      failedPublishEligibility.reason === "REPOSITORY_NOT_READY"
    ) {
      if (app.repositoryStatus === "PENDING") {
        return (
          <main>
            <OnboardingStepShell
          beforeAction={onboardingHelp}
              appName={app.appName}
              currentStage="Develop"
              title="Your app's code home is still being prepared"
              explanation="The portal is still creating the protected code home needed before publishing can be tried again. Your app code and saved work are safe, and no repair or publish will start while this finishes."
              next="This page checks repository progress automatically. Preparation often finishes within a few minutes, and the next safe action will appear here."
              details={publishingTechnicalDetails}
            >
              <OnboardingProgressRefresh statusText="The portal checks repository progress automatically. You can leave this page open." />
            </OnboardingStepShell>
          </main>
        );
      }

      return (
        <main>
          <OnboardingStepShell
          beforeAction={onboardingHelp}
            appName={app.appName}
            currentStage="Develop"
            title="Your app's code home needs support"
            explanation="The portal could not confirm the protected code home required for publishing. Your saved request is safe, and no repair or publish will start from this page."
            next="Return to My Apps and share the support reference with the portal support team. They can check the code home without asking you to repeat publishing setup."
            details={publishingTechnicalDetails}
          >
            <Link className="btn btn--primary-solid" href="/apps">
              Return to My Apps
            </Link>
          </OnboardingStepShell>
        </main>
      );
    }

    if (
      !failedPublishEligibility.eligible &&
      failedPublishEligibility.reason === "PUBLISHING_SETUP_IN_PROGRESS"
    ) {
      return (
        <main>
          <OnboardingStepShell
          beforeAction={onboardingHelp}
            appName={app.appName}
            currentStage="Publish"
            title="The portal is finishing a publishing check"
            explanation="The portal is already checking or refreshing the protected publishing connection. Your app code and saved work are safe, and another publish will not start while this check runs."
            next="This page checks every few seconds. The next safe recovery action will appear when the check finishes, usually within one or two minutes."
            details={publishingTechnicalDetails}
          >
            <OnboardingProgressRefresh statusText="The portal checks this page automatically while publishing setup continues. You can leave it open." />
          </OnboardingStepShell>
        </main>
      );
    }

    if (!failedPublishEligibility.eligible) {
      return (
        <main>
          <OnboardingStepShell
          beforeAction={onboardingHelp}
            appName={app.appName}
            currentStage="Publish"
            title="Publishing needs support before another try"
            explanation="The portal cannot safely start another publish from the current saved state. Your app code and saved work are safe, and nothing will be changed from this page."
            next="Return to My Apps and share the support reference with the portal support team so they can identify the next safe recovery step."
            details={publishingTechnicalDetails}
          >
            <Link className="btn btn--primary-solid" href="/apps">
              Return to My Apps
            </Link>
          </OnboardingStepShell>
        </main>
      );
    }

    const canOfferSetupRepair = setupActionEligibility.eligible;

    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title="Your app did not finish publishing"
          explanation="CU Launch recorded a publishing failure. If you completed deployment on GitHub, check app health to refresh its status."
          next={
            canOfferSetupRepair
              ? "If you reran deployment on GitHub, choose Check Health. To start another deployment, choose Try publishing again. Refresh publishing setup if the same problem returns."
              : "If you reran deployment on GitHub, choose Check Health. Choose Try publishing again only when you want another deployment."
          }
          details={publishingTechnicalDetails}
        >
          <AppHealthPanel app={app} />
          <div className="wizard-actions">
            <p role="alert">
              Publishing did not complete. Your app code and saved work are
              still safe. Check Health can recognize a successful GitHub rerun; Try publishing again starts a fresh attempt.
            </p>
            {loginReviewPanel}
            {!loginReview || (!loginReview.publishingUpdateRequired && ["REVIEWED", "NOT_REQUIRED"].includes(loginReview.status)) ? <RetryPublishForm requestId={app.id} /> : null}
            {canOfferSetupRepair ? (
              <form action={repairPublishingSetupAction.bind(null, app.id)}>
                <PendingSubmitButton
                  idleLabel="Fix publishing setup"
                  pendingLabel="Checking publishing setup..."
                  statusText="Refreshing the protected settings used for publishing without starting a deployment."
                  variant="secondary"
                />
              </form>
            ) : null}
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PUBLISHED") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title="Your app is online"
          explanation="Publishing finished successfully. The full app page now lets you open the app, invite coworkers, manage settings, and publish future changes."
          next="Open app details now. You can return there later from My Apps whenever you need to manage this app."
          details={publishingTechnicalDetails}
        >
          {app.publishWarningSummary ? (
            <div className="warning-box" role="status">{app.publishWarningSummary}</div>
          ) : null}
          <div className="wizard-actions">
            {app.publishUrl ?? app.primaryPublishUrl ? (
              <a
                className="btn btn--primary-solid"
                href={app.publishUrl ?? app.primaryPublishUrl ?? undefined}
                target="_blank"
                rel="noreferrer"
              >
                Open your app
              </a>
            ) : null}
            <Link className="btn btn--secondary" href={`/download/${app.id}`}>
              Open app details
            </Link>
          </div>
        </OnboardingStepShell>
      </main>
    );
  }

  if (state.kind === "PUBLISH_DELETED") {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Publish"
          title="This app is no longer published"
          explanation="The app's online deployment was removed. The portal will not recreate or change anything from this screen."
          next="Open App details to manage any remaining resources or contact support."
          details={publishingTechnicalDetails}
        >
          <Link className="btn btn--secondary" href={`/download/${app.id}`}>App details</Link>
          <Link className="btn btn--primary-solid" href="/apps">
            Return to My Apps
          </Link>
        </OnboardingStepShell>
      </main>
    );
  }

  if (
    state.kind === "IMPORT_FAILED" ||
    state.kind === "CODEX_CUSTOMIZATION" ||
    state.kind === "LOCAL_CODE_UPLOAD" ||
    state.kind === "LOCAL_CODE_REPAIR"
  ) {
    return (
      <main>
        <OnboardingStepShell
          beforeAction={onboardingHelp}
          appName={app.appName}
          currentStage="Develop"
          title="This code step needs support"
          explanation="The portal could not load the saved repository details required for this step. Your saved request is safe, and no repository, setup, or publishing action will start from this page."
          next="Return to My Apps and share the support reference with the portal support team so they can restore the missing code-home details."
          details={publishingTechnicalDetails}
        >
          <Link className="btn btn--primary-solid" href="/apps">
            Return to My Apps
          </Link>
        </OnboardingStepShell>
      </main>
    );
  }

  state satisfies never;
  throw new Error("Unhandled onboarding state.");
}
