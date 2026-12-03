import { z } from "zod";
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
  const path = "app-portal/deployment-manifest.json";
  const files = await github.readRepositoryTextFiles({ owner, name, ref: run.headSha, paths: [path] });
  try { const capability = parseDatabaseCapability(JSON.parse(files[path]));
    return capability ? { ...capability, deploymentIdentity: `github-run:${run.id}@${run.headSha}` } : null;
  } catch { return null; }
}
