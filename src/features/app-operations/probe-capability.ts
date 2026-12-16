import { z } from "zod/v3";
import { parseDocument } from "yaml";
import { DATABASE_PROBE_PATH } from "./probe-auth";
import type { OwnerApp } from "./authorization";
import { createGitHubAppClient } from "@/features/repositories/github-app";
import { loadGitHubAppConfig } from "@/features/repositories/config";
import { AZURE_DEPLOY_WORKFLOW_PATH } from "@/features/publishing/workflow-triggers";

export const databaseCapabilitySchema = z.object({ protocol: z.literal("v1"), path: z.literal(DATABASE_PROBE_PATH), syntheticPersistence: z.boolean() }).strict();
export function parseDatabaseCapability(manifest: unknown) {
  const result = z.object({ diagnostics: z.object({ database: databaseCapabilitySchema }) }).safeParse(manifest);
  return result.success ? result.data.diagnostics.database : null;
}
function checkoutSource(workflow: string, sha: string, repository: string, event: string, dispatchRef?: string | null) {
  try {
    if (typeof workflow !== "string" || workflow.length > 128_000) return null;
    const document = parseDocument(workflow);
    if (document.errors.length) return null;
    const definition = document.toJS({ maxAliasCount: 0 });
    const steps = definition?.jobs?.deploy?.steps;
    if (!Array.isArray(steps)) return null;
    const checkouts = steps.filter(step => typeof step?.uses === "string" && /^actions\/checkout@/.test(step.uses));
    if (checkouts.length !== 1) return null;
    const options = checkouts[0].with;
    if (options?.repository !== undefined && options.repository !== repository) return null;
    const ref = options?.ref;
    if (ref === undefined || ref === "" || ref === sha || ref === "${{ github.sha }}") return sha;
    if (ref !== "${{ inputs.cu_launch_commit_sha || github.sha }}") return null;
    if (event === "push") return sha;
    if (event !== "workflow_dispatch" || !dispatchRef) return null;
    const input = definition?.on?.workflow_dispatch?.inputs?.cu_launch_commit_sha;
    if (input?.type !== "string") return null;
    if (/^[a-f0-9]{40}$/i.test(dispatchRef)) return dispatchRef;
    // A workflow-defined default could select another revision when the
    // portal sent no pin. Resolve only the known empty-input fallback.
    return dispatchRef === "github.sha" && !input.default ? sha : null;
  } catch { return null; }
}
// Auto-deploy runs need not have a portal PublishAttempt. Inspect the newest
// managed workflow run's immutable source, never a moving branch or older opt-in.
export async function deployedDatabaseCapability(app: OwnerApp) {
  if (!["SUCCEEDED", "FAILED"].includes(app.publishStatus) || !app.repositoryOwner || !app.repositoryName || !app.repositoryDefaultBranch) return null;
  const config = loadGitHubAppConfig(), owner = app.repositoryOwner, name = app.repositoryName;
  if (!config.allowedOrgs.includes(owner) || !config.installationIdsByOrg[owner]) return null;
  const github = createGitHubAppClient({ appId: config.appId, privateKey: config.privateKey, installationId: config.installationIdsByOrg[owner],
    fetchImpl: (url, init) => fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(5_000) }) });
  const run = await github.getLatestWorkflowRun({ owner, name, branch: app.repositoryDefaultBranch,
    workflowFileName: AZURE_DEPLOY_WORKFLOW_PATH.split("/").pop()! });
  if (!/^\d+$/.test(run.id) || run.path !== AZURE_DEPLOY_WORKFLOW_PATH || run.headBranch !== app.repositoryDefaultBranch
    || run.status !== "completed" || run.conclusion !== "success" || !run.headSha || !/^[a-f0-9]{40}$/i.test(run.headSha))
    throw new Error("The latest managed deployment is not confirmed successful.");
  const recordedDispatch = run.id === app.publishAttempts[0]?.githubWorkflowRunId && run.event === "workflow_dispatch";
  if (run.headRepositoryFullName?.toLowerCase() !== `${owner}/${name}`.toLowerCase() || run.event !== "push" && !recordedDispatch)
    throw new Error("The latest workflow is not correlated to a managed deployment.");
  const path = "app-portal/deployment-manifest.json";
  const files = await github.readRepositoryTextFiles({ owner, name, ref: run.headSha, paths: [path, AZURE_DEPLOY_WORKFLOW_PATH] });
  const checkout = checkoutSource(files[AZURE_DEPLOY_WORKFLOW_PATH], run.headSha, `${owner}/${name}`, run.event!,
    recordedDispatch ? app.publishAttempts[0].dispatchCheckoutRef : null);
  if (!checkout)
    throw new Error("The deployment checkout source could not be confirmed.");
  const source = checkout === run.headSha ? files :
    await github.readRepositoryTextFiles({ owner, name, ref: checkout, paths: [path] });
  try { const capability = parseDatabaseCapability(JSON.parse(source[path]));
    return capability ? { ...capability, deploymentIdentity: `github-run:${run.id}@${checkout}` } : null;
  } catch { return null; }
}
