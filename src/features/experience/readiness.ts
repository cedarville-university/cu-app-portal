import {
  importedFeaturesIssue,
  savedImportedFeatures,
} from "../repository-imports/features";
import {
  IMPORT_COMPATIBILITY_READ_PATHS,
  scanRepositoryCompatibility,
} from "../repository-imports/compatibility";
import { updateClient } from "../security-review/update-service";

export function readiness(
  files: Record<string, string>,
  paths: string[],
  config?: unknown,
) {
  const scan = scanRepositoryCompatibility(files);
  const features = savedImportedFeatures(config);
  const issue = features && importedFeaturesIssue(scan.runtime, features);
  const blocked =
    issue ||
    scan.findings.some(
      (f) => f.severity === "error" && f.code !== "FILE_CONFLICT",
    );
  const nested =
    !scan.runtime &&
    paths.some((p) =>
      /\/(package\.json|requirements\.txt|pyproject\.toml|main\.py|index\.html)$/.test(
        p,
      ),
    );
  const mode =
    blocked || !scan.runtime
      ? "BLOCKED"
      : scan.canDirectCommit
        ? "DIRECT_COMMIT"
        : "PULL_REQUEST";
  return {
    mode,
    status: scan.status,
    runtime: scan.runtime?.displayName ?? null,
    findings: scan.findings.map((f) => ({ code: f.code, message: f.message })),
    action:
      issue ||
      (nested
        ? "A possible application was found in a subfolder. Move the intended app to the repository root and recheck."
        : mode === "BLOCKED"
          ? "Fix the runtime requirements and push the changes before preparing."
          : mode === "PULL_REQUEST"
            ? "Use a review pull request to reconcile existing publishing files."
            : "Ready for preparation. The portal will check the current branch again before writing."),
  };
}

export async function inspectImport(
  owner: string,
  name: string,
  branch: string,
  config?: unknown,
) {
  try {
    const client = updateClient(owner, AbortSignal.timeout(9000));
    const { sha } = await client.getBranchHead({ owner, name, branch });
    const paths = await client.repositoryPaths(owner, name, sha);
    const files = await client.readRepositoryTextFiles({
      owner,
      name,
      ref: sha,
      paths: IMPORT_COMPATIBILITY_READ_PATHS.filter((p) => paths.includes(p)),
    });
    return { ...readiness(files, paths, config), sha };
  } catch {
    return {
      mode: "UNAVAILABLE",
      sha: null,
      status: null,
      runtime: null,
      findings: [],
      action:
        "Could not inspect this branch. Confirm the upload and GitHub access, then recheck.",
    };
  }
}
