import type { DependabotChecks } from "./dependabot-checks";
import { DispatchRejected } from "../publishing/dispatch";
import { dependabotUpdates } from "./dependabot-updates";
import { createSign } from "node:crypto";
import sodium from "libsodium-wrappers";
import type { GitHubRepoVisibility } from "./config";

type FetchLike = typeof fetch;

type GitHubAppClientOptions = {
  appId: string;
  privateKey: string;
  installationId: string;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
};

type CreateRepositoryInput = {
  owner: string;
  name: string;
  visibility: GitHubRepoVisibility;
  files: Record<string, string>;
  defaultBranch: string;
  autoInit?: boolean;
  reuseIfAlreadyExists?: boolean;
  ownershipMarker?: {
    description: string;
    path?: string;
    content?: string;
  };
};

type UpdateRepositoryDefaultBranchInput = {
  owner: string;
  name: string;
  defaultBranch: string;
};

type AddRepositoryCollaboratorInput = {
  owner: string;
  name: string;
  username: string;
  permission: "pull" | "triage" | "push" | "maintain" | "admin";
};

type RemoveRepositoryCollaboratorInput = {
  owner: string;
  name: string;
  username: string;
};

type DeleteRepositoryInput = {
  owner: string;
  name: string;
  authorizeMutation?: () => Promise<void>;
};

type SetActionsSecretInput = {
  owner: string;
  name: string;
  secretName: string;
  secretValue: string;
};

type GetActionsSecretInput = {
  owner: string;
  name: string;
  secretName: string;
};

type DeleteActionsSecretInput = {
  owner: string;
  name: string;
  secretName: string;
};

type DispatchWorkflowInput = {
  owner: string;
  name: string;
  workflowFileName: string;
  ref: string;
  inputs?: Record<string, string>;
};

type GetLatestWorkflowRunInput = {
  attemptId?: string;
  owner: string;
  name: string;
  workflowFileName: string;
  branch: string;
};

type GetWorkflowRunInput = {
  owner: string;
  name: string;
  runId: string;
};

type GetRepositoryInput = {
  owner: string;
  name: string;
};

type GetRepositoryOidcIdentityInput = GetRepositoryInput;

type ReadRepositoryTextFilesInput = {
  owner: string;
  name: string;
  ref: string;
  paths: string[];
};

type GetBranchHeadInput = {
  owner: string;
  name: string;
  branch: string;
};

type CommitFilesInput = {
  owner: string;
  name: string;
  branch: string;
  message: string;
  expectedHeadSha?: string;
  files: Record<string, string>;
};

type CreatePullRequestWithFilesInput = {
  owner: string;
  name: string;
  baseBranch: string;
  branch: string;
  title: string;
  body: string;
  message: string;
  expectedHeadSha?: string;
  files: Record<string, string>;
};

type GitHubBlobResponse = {
  sha: string;
};

type GitHubCommitResponse = {
  sha: string;
  tree?: {
    sha: string;
  };
};

type GitHubTreeResponse = {
  sha: string;
};

type GitHubRepositoryResponse = {
  id?: number;
  html_url: string;
  default_branch: string;
  name: string;
  description?: string | null;
  created_at?: string;
  owner: {
    id?: number;
    login: string;
  };
};

type GitHubOidcSubjectConfigurationResponse = {
  use_default?: boolean;
  use_immutable_subject?: boolean;
};

type GitHubContentResponse = {
  content: string;
  encoding?: string;
};

type GitHubCreateContentResponse = {
  commit: {
    sha: string;
  };
};

type GitHubPullRequestResponse = {
  html_url: string;
};

type GitHubRefResponse = {
  object: {
    sha: string;
  };
};

type GitHubActionsPublicKeyResponse = {
  key_id: string;
  key: string;
};

type GitHubActionsSecretResponse = {
  name: string;
};

type GitHubWorkflowRunsResponse = {
  workflow_runs: Array<{
    display_title?: string;
    id: number;
    html_url: string;
    status: string;
    conclusion: string | null;
    head_sha?: string;
    head_branch?: string;
    path?: string;
    created_at?: string;
    event?: string;
    head_repository?: { full_name?: string } | null;
  }>;
};

type GitHubWorkflowRunResponse = {
  id: number;
  html_url: string;
  status: string;
  conclusion: string | null;
  head_sha?: string;
  head_branch?: string;
  path?: string;
};

type GitHubApiError = Error & {
  status?: number;
  errors?: unknown;
};

const GIT_REPO_INIT_RETRY_DELAYS_MS = [250, 500, 1000];
const DEPENDABOT_VERIFICATION_DELAYS_MS = [250, 500, 1000];
const STALE_REPOSITORY_HEAD_ERROR =
  "Repository changed while preparing Azure publishing additions. Please retry.";
const IMMUTABLE_OIDC_DEFAULT_STARTED_AT = Date.parse("2026-07-15T00:00:00Z");

function base64UrlJson(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function createGitHubAppJwt(appId: string, privateKey: string) {
  const now = Math.floor(Date.now() / 1000);
  const encodedHeader = base64UrlJson({
    alg: "RS256",
    typ: "JWT",
  });
  const encodedPayload = base64UrlJson({
    iat: now - 60,
    exp: now + 600,
    iss: appId,
  });
  const signer = createSign("RSA-SHA256");
  const body = `${encodedHeader}.${encodedPayload}`;
  signer.update(body);
  signer.end();
  const signature = signer.sign(privateKey).toString("base64url");

  return `${body}.${signature}`;
}

async function readJson<T>(response: Response): Promise<T> {
  const responseText = await response.text();
  const responseJson = responseText ? (JSON.parse(responseText) as T) : null;

  if (!response.ok) {
    const error = new Error(
      `GitHub API request failed: ${response.status} ${response.statusText}${
        responseJson &&
        typeof responseJson === "object" &&
        responseJson !== null &&
        "message" in responseJson &&
        typeof responseJson.message === "string"
          ? ` - ${responseJson.message}`
          : ""
      }`,
    ) as GitHubApiError;
    error.status = response.status;
    if (
      responseJson &&
      typeof responseJson === "object" &&
      responseJson !== null &&
      "errors" in responseJson
    ) {
      error.errors = responseJson.errors;
    }

    throw error;
  }

  return responseJson as T;
}

async function requireGitHubStatus(response: Response, expectedStatuses: number[]) {
  if (expectedStatuses.includes(response.status)) {
    return;
  }

  if (!response.ok) {
    await readJson<unknown>(response);
    return;
  }

  const statusText = response.statusText ? ` ${response.statusText}` : "";

  throw new Error(
    `GitHub API request returned unexpected status: ${response.status}${statusText}.`,
  );
}

function githubPathSegment(value: string) {
  return encodeURIComponent(value);
}

function githubRefPath(...segments: string[]) {
  return segments
    .flatMap((segment) => segment.split("/"))
    .map(githubPathSegment)
    .join("/");
}

function decodeGitHubBase64Content(data: GitHubContentResponse) {
  return Buffer.from(data.content.replaceAll(/\s/g, ""), "base64").toString("utf8");
}

function toRepositoryMetadata(repository: GitHubRepositoryResponse) {
  return {
    owner: repository.owner.login,
    name: repository.name,
    url: repository.html_url,
    defaultBranch: repository.default_branch,
  };
}

function isRetriableGitHubConflict(error: unknown) {
  return (
    error instanceof Error &&
    "status" in error &&
    error.status === 409
  );
}

function isRepositoryAlreadyExistsError(error: unknown) {
  if (!(error instanceof Error) || !("status" in error) || error.status !== 422) {
    return false;
  }

  const validationErrors = "errors" in error ? error.errors : null;

  return (
    Array.isArray(validationErrors) &&
    validationErrors.some((validationError) => {
      if (!validationError || typeof validationError !== "object") {
        return false;
      }

      const resource =
        "resource" in validationError ? validationError.resource : null;
      const field = "field" in validationError ? validationError.field : null;
      const code = "code" in validationError ? validationError.code : null;
      const message =
        "message" in validationError ? validationError.message : null;

      return (
        resource === "Repository" &&
        field === "name" &&
        (code === "already_exists" ||
          (code === "custom" &&
            typeof message === "string" &&
            message.toLowerCase().includes("already exists")))
      );
    })
  );
}

function isExistingReferenceError(error: unknown) {
  return (
    error instanceof Error &&
    "status" in error &&
    error.status === 422 &&
    error.message.includes("Reference already exists")
  );
}

function defaultSleep(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function encryptGitHubSecret(publicKey: string, secretValue: string) {
  await sodium.ready;
  const binaryKey = sodium.from_base64(
    publicKey,
    sodium.base64_variants.ORIGINAL,
  );
  const binarySecret = sodium.from_string(secretValue);
  const encrypted = sodium.crypto_box_seal(binarySecret, binaryKey);

  return sodium.to_base64(encrypted, sodium.base64_variants.ORIGINAL);
}

async function createCommitFromFiles({
  fetchImpl,
  headers,
  owner,
  name,
  branch,
  message,
  expectedHeadSha,
  files,
  parentSha: initialParentSha,
}: CommitFilesInput & {
  fetchImpl: FetchLike;
  headers: Record<string, string>;
  parentSha?: string;
}) {
  const encodedOwner = githubPathSegment(owner);
  const encodedName = githubPathSegment(name);
  const parentSha =
    initialParentSha ??
    (
      await readJson<GitHubRefResponse>(
        await fetchImpl(
          `https://api.github.com/repos/${encodedOwner}/${encodedName}/git/ref/${githubRefPath("heads", branch)}`,
          { method: "GET", headers },
        ),
      )
    ).object.sha;

  if (!initialParentSha && expectedHeadSha && parentSha !== expectedHeadSha) {
    throw new Error(STALE_REPOSITORY_HEAD_ERROR);
  }

  const parentCommit = await readJson<GitHubCommitResponse & { tree: { sha: string } }>(
    await fetchImpl(
      `https://api.github.com/repos/${encodedOwner}/${encodedName}/git/commits/${githubPathSegment(parentSha)}`,
      { method: "GET", headers },
    ),
  );
  const tree = [];

  for (const [filePath, content] of Object.entries(files)) {
    const blob = await readJson<GitHubBlobResponse>(
      await fetchImpl(
        `https://api.github.com/repos/${encodedOwner}/${encodedName}/git/blobs`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ content, encoding: "utf-8" }),
        },
      ),
    );
    tree.push({ path: filePath, mode: "100644", type: "blob", sha: blob.sha });
  }

  const createdTree = await readJson<GitHubTreeResponse>(
    await fetchImpl(`https://api.github.com/repos/${encodedOwner}/${encodedName}/git/trees`, {
      method: "POST",
      headers,
      body: JSON.stringify({ base_tree: parentCommit.tree.sha, tree }),
    }),
  );
  const commit = await readJson<GitHubCommitResponse>(
    await fetchImpl(`https://api.github.com/repos/${encodedOwner}/${encodedName}/git/commits`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        message,
        tree: createdTree.sha,
        parents: [parentSha],
      }),
    }),
  );

  if (expectedHeadSha) {
    const currentHead = await readJson<GitHubRefResponse>(
      await fetchImpl(
        `https://api.github.com/repos/${encodedOwner}/${encodedName}/git/ref/${githubRefPath("heads", branch)}`,
        { method: "GET", headers },
      ),
    );

    if (currentHead.object.sha !== expectedHeadSha) {
      throw new Error(STALE_REPOSITORY_HEAD_ERROR);
    }
  }

  try {
    await readJson<{ ref: string }>(
      await fetchImpl(
        `https://api.github.com/repos/${encodedOwner}/${encodedName}/git/refs/${githubRefPath("heads", branch)}`,
        {
          method: "PATCH",
          headers,
          body: JSON.stringify({ sha: commit.sha, force: false }),
        },
      ),
    );
  } catch (error) {
    if (
      expectedHeadSha &&
      error instanceof Error &&
      "status" in error &&
      error.status === 422
    ) {
      throw new Error(STALE_REPOSITORY_HEAD_ERROR);
    }

    throw error;
  }

  return { commitSha: commit.sha };
}

async function createInitialCommitFromFiles({
  fetchImpl,
  headers,
  owner,
  name,
  branch,
  files,
}: {
  fetchImpl: FetchLike;
  headers: Record<string, string>;
  owner: string;
  name: string;
  branch: string;
  files: Record<string, string>;
}) {
  const encodedOwner = githubPathSegment(owner);
  const encodedName = githubPathSegment(name);
  const [[firstPath, firstContent], ...remainingFiles] = Object.entries(files);

  if (!firstPath) {
    throw new Error("At least one file is required to initialize a repository.");
  }

  const initialContent = await readJson<GitHubCreateContentResponse>(
    await fetchImpl(
      `https://api.github.com/repos/${encodedOwner}/${encodedName}/contents/${firstPath.split("/").map(githubPathSegment).join("/")}`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({
          message: "Initialize portal guidance",
          content: Buffer.from(firstContent).toString("base64"),
          branch,
        }),
      },
    ),
  );

  if (remainingFiles.length > 0) {
    await createCommitFromFiles({
      fetchImpl,
      headers,
      owner,
      name,
      branch,
      message: "Complete managed repository initialization",
      parentSha: initialContent.commit.sha,
      files: Object.fromEntries(remainingFiles),
    });
  }
}

export function createGitHubAppClient({
  appId,
  privateKey,
  installationId,
  fetchImpl = fetch,
  sleepImpl = defaultSleep,
}: GitHubAppClientOptions) {
  type TokenScope = { repositories: string[]; permissions: Record<string, string> };
  async function createInstallationToken(scope?: TokenScope, signal?: AbortSignal) {
    const response = await fetchImpl(
      `https://api.github.com/app/installations/${installationId}/access_tokens`,
      {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${createGitHubAppJwt(appId, privateKey)}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
        ...(scope ? { body: JSON.stringify(scope) } : {}),
        ...(signal ? { signal } : {}),
      },
    );

    const data = await readJson<{ token: string }>(response);

    return data.token;
  }

  async function withInstallationHeaders(scope?: TokenScope, signal?: AbortSignal) {
    const token = await createInstallationToken(scope, signal);

    return {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  async function checkDependabotSettings(
    { owner, name }: GetRepositoryInput, installationHeaders?: HeadersInit,
  ): Promise<DependabotChecks> {
    const base = `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}`;
    let headers = installationHeaders;
    async function check(key: keyof DependabotChecks): Promise<DependabotChecks["alerts"]> {
      const alerts = key === "alerts";
      const url = `${base}/${alerts ? "vulnerability-alerts" : "automated-security-fixes"}`;
      let status: DependabotChecks["alerts"]["status"] = "unconfirmed";
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const signal = AbortSignal.timeout(8_000);
          headers ??= await withInstallationHeaders({
            repositories: [name], permissions: { administration: "write" },
          }, signal);
          const options = { headers, signal, redirect: "error" } as const;
          async function read() {
            const response = await fetchImpl(url, options);
            await requireGitHubStatus(response, alerts ? [204, 404] : [200, 404]);
            if (response.status === 404) return "unconfirmed";
            if (alerts) return "enabled";
            const data = await readJson<{ enabled: boolean; paused: boolean }>(response);
            if (data.paused === true) return "paused";
            return data.enabled === true ? "enabled" : "unconfirmed";
          }
          status = await read();
          if (status !== "enabled") {
            await requireGitHubStatus(await fetchImpl(url, { ...options, method: "PUT" }), alerts ? [202, 204] : [204]);
            for (const delay of [0, ...DEPENDABOT_VERIFICATION_DELAYS_MS]) {
              if (delay) await sleepImpl(delay);
              status = await read();
              if (status === "enabled") break;
            }
          }
          break;
        } catch (error) {
          const code = (error as GitHubApiError | null)?.status;
          if (code === 401 || code === 403) {
            status = "denied";
            break;
          }
          if (attempt || (code && code < 500 && code !== 408 && code !== 429)) break;
          await sleepImpl(250);
        }
      }
      if (status !== "enabled") {
        console.warn("Could not verify Dependabot setting for managed repository.", { owner, name, key, status });
      }
      return { status, checkedAt: new Date().toISOString() };
    }
    // Updates can be checked independently even when the alerts read was denied.
    return { alerts: await check("alerts"), updates: await check("updates") };
  }

  return {
    ...dependabotUpdates(fetchImpl, (name, permissions) => withInstallationHeaders({ repositories: [name], permissions })),
    checkDependabotSettings,
    async enableDependabotAlerts({ owner, name }: GetRepositoryInput) {
      const headers = await withInstallationHeaders({ repositories: [name], permissions: { administration: "write" } });
      const url = `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/vulnerability-alerts`;
      await requireGitHubStatus(await fetchImpl(url, { method: "PUT", headers }), [204]);
      await requireGitHubStatus(await fetchImpl(url, { headers }), [204]);
    },
    async readOpenDependabotAlerts({ owner, name }: GetRepositoryInput) {
      const headers = await withInstallationHeaders({ repositories: [name], permissions: { vulnerability_alerts: "read" } });
      const base = new URL(`https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/dependabot/alerts`);
      let url: URL | null = new URL(base);
      url.search = "state=open&per_page=100";
      const seen = new Set<string>();
      const alerts = new Map<number, { number: number; severity: string; package: string; manifest: string; advisory: string; summary?: string; patchedVersion?: string }>();
      while (url) {
        if (url.origin !== base.origin || url.pathname !== base.pathname || seen.has(url.href)) {
          throw new Error("Unexpected Dependabot pagination link.");
        }
        seen.add(url.href);
        const response: Response = await fetchImpl(url.href, { headers, redirect: "error" });
        const page = await readJson<Array<{
          number: number; security_advisory: { ghsa_id: string; summary?: string };
          security_vulnerability: { severity: string; first_patched_version?: { identifier: string } | null };
          dependency: { package: { name: string }; manifest_path: string };
        }>>(response);
        for (const alert of page) {
          alerts.set(alert.number, { number: alert.number, severity: alert.security_vulnerability.severity,
            package: alert.dependency.package.name, manifest: alert.dependency.manifest_path, advisory: alert.security_advisory.ghsa_id,
            summary: alert.security_advisory.summary || undefined, patchedVersion: alert.security_vulnerability.first_patched_version?.identifier || undefined });
        }
        const next: string | undefined = response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
        url = next ? new URL(next) : null;
        if (url && url.origin === base.origin && /^\/repositories\/\d+\/dependabot\/alerts$/.test(url.pathname)) {
          // GitHub sometimes uses its numeric repository route in pagination links.
          url.pathname = base.pathname;
        }
      }
      return [...alerts.values()];
    },
    async repositoryPaths(owner: string, name: string, sha: string) {
      const headers = await withInstallationHeaders({repositories:[name], permissions:{contents:"read"}});
      const tree = await readJson<{truncated:boolean;tree:{path:string}[]}>(await fetchImpl(
        `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/git/trees/${githubPathSegment(sha)}?recursive=1`, {headers}));
      if (tree.truncated) throw new Error("Incomplete tree");
      return tree.tree.map(entry=>entry.path);
    },
    async createSourceReadToken(name: string) {
      return createInstallationToken({ repositories: [name], permissions: { contents: "read" } });
    },
    async createInstallationTokenForGit() {
      return createInstallationToken();
    },
    async getRepository({ owner, name }: GetRepositoryInput) {
      const headers = await withInstallationHeaders();
      const repository = await readJson<GitHubRepositoryResponse & { private?: boolean }>(
        await fetchImpl(
          `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}`,
          { method: "GET", headers },
        ),
      );

      return {
        owner: repository.owner.login,
        name: repository.name,
        url: repository.html_url,
        defaultBranch: repository.default_branch,
        description: repository.description ?? null,
        private: Boolean(repository.private),
      };
    },
    async getRepositoryOidcIdentity({
      owner,
      name,
    }: GetRepositoryOidcIdentityInput) {
      const headers = await withInstallationHeaders();
      const encodedOwner = githubPathSegment(owner);
      const encodedName = githubPathSegment(name);
      const repository = await readJson<GitHubRepositoryResponse>(
        await fetchImpl(
          `https://api.github.com/repos/${encodedOwner}/${encodedName}`,
          { method: "GET", headers },
        ),
      );
      const oidcConfiguration =
        await readJson<GitHubOidcSubjectConfigurationResponse>(
          await fetchImpl(
            `https://api.github.com/repos/${encodedOwner}/${encodedName}/actions/oidc/customization/sub`,
            {
              method: "GET",
              headers: {
                ...headers,
                "X-GitHub-Api-Version": "2026-03-10",
              },
            },
          ),
        );
      const createdAt = repository.created_at
        ? Date.parse(repository.created_at)
        : Number.NaN;
      const useImmutableSubject =
        oidcConfiguration.use_immutable_subject === true ||
        (Number.isFinite(createdAt) &&
          createdAt >= IMMUTABLE_OIDC_DEFAULT_STARTED_AT);

      if (repository.id === undefined || repository.owner.id === undefined) {
        throw new Error(
          "GitHub repository metadata did not include immutable owner and repository IDs.",
        );
      }

      return {
        owner: repository.owner.login,
        ownerId: String(repository.owner.id),
        repository: repository.name,
        repositoryId: String(repository.id),
        useImmutableSubject,
      };
    },
    async readRepositoryTextFiles({
      owner,
      name,
      ref,
      paths,
    }: ReadRepositoryTextFilesInput) {
      const headers = await withInstallationHeaders();
      const encodedOwner = githubPathSegment(owner);
      const encodedName = githubPathSegment(name);
      const files: Record<string, string> = {};

      for (const path of paths) {
        const response = await fetchImpl(
          `https://api.github.com/repos/${encodedOwner}/${encodedName}/contents/${path.split("/").map(githubPathSegment).join("/")}?ref=${encodeURIComponent(ref)}`,
          { method: "GET", headers },
        );

        if (response.status === 404) {
          continue;
        }

        const content = await readJson<GitHubContentResponse>(response);
        files[path] = decodeGitHubBase64Content(content);
      }

      return files;
    },
    async getBranchHead({ owner, name, branch }: GetBranchHeadInput) {
      const headers = await withInstallationHeaders();
      const encodedOwner = githubPathSegment(owner);
      const encodedName = githubPathSegment(name);
      const ref = await readJson<GitHubRefResponse>(
        await fetchImpl(
          `https://api.github.com/repos/${encodedOwner}/${encodedName}/git/ref/${githubRefPath("heads", branch)}`,
          { method: "GET", headers },
        ),
      );

      return { sha: ref.object.sha };
    },
    async commitFiles(input: CommitFilesInput) {
      const headers = await withInstallationHeaders();

      return createCommitFromFiles({ ...input, fetchImpl, headers });
    },
    async createPullRequestWithFiles(input: CreatePullRequestWithFilesInput) {
      const headers = await withInstallationHeaders();
      const encodedOwner = githubPathSegment(input.owner);
      const encodedName = githubPathSegment(input.name);
      const baseRef = await readJson<GitHubRefResponse>(
        await fetchImpl(
          `https://api.github.com/repos/${encodedOwner}/${encodedName}/git/ref/${githubRefPath("heads", input.baseBranch)}`,
          { method: "GET", headers },
        ),
      );

      if (
        input.expectedHeadSha &&
        baseRef.object.sha !== input.expectedHeadSha
      ) {
        throw new Error(STALE_REPOSITORY_HEAD_ERROR);
      }

      let parentSha = baseRef.object.sha;

      try {
        await readJson<{ ref: string }>(
          await fetchImpl(`https://api.github.com/repos/${encodedOwner}/${encodedName}/git/refs`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              ref: `refs/heads/${input.branch}`,
              sha: baseRef.object.sha,
            }),
          }),
        );
      } catch (error) {
        if (!isExistingReferenceError(error)) {
          throw error;
        }

        const existingBranchRef = await readJson<GitHubRefResponse>(
          await fetchImpl(
            `https://api.github.com/repos/${encodedOwner}/${encodedName}/git/ref/${githubRefPath("heads", input.branch)}`,
            { method: "GET", headers },
          ),
        );
        parentSha = existingBranchRef.object.sha;
      }

      const commit = await createCommitFromFiles({
        owner: input.owner,
        name: input.name,
        branch: input.branch,
        message: input.message,
        files: input.files,
        fetchImpl,
        headers,
        parentSha,
      });
      const pullRequest = await readJson<GitHubPullRequestResponse>(
        await fetchImpl(`https://api.github.com/repos/${encodedOwner}/${encodedName}/pulls`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            title: input.title,
            body: input.body,
            head: input.branch,
            base: input.baseBranch,
          }),
        }),
      );

      return {
        commitSha: commit.commitSha,
        pullRequestUrl: pullRequest.html_url,
      };
    },
    async createRepository({
      owner,
      name,
      visibility,
      files,
      defaultBranch,
      autoInit = true,
      reuseIfAlreadyExists = false,
      ownershipMarker,
    }: CreateRepositoryInput) {
      const headers = await withInstallationHeaders();
      const createRepoResponse = await fetchImpl(
        `https://api.github.com/orgs/${owner}/repos`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name,
            visibility,
            auto_init: autoInit,
            ...(ownershipMarker
              ? { description: ownershipMarker.description }
              : {}),
          }),
        },
      );
      let repository: GitHubRepositoryResponse;

      try {
        repository = await readJson<GitHubRepositoryResponse>(
          createRepoResponse,
        );
      } catch (error) {
        if (
          !reuseIfAlreadyExists ||
          !ownershipMarker ||
          !isRepositoryAlreadyExistsError(error)
        ) {
          throw error;
        }

        try {
          repository = await readJson<GitHubRepositoryResponse>(
            await fetchImpl(
              `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}`,
              {
                method: "GET",
                headers,
              },
            ),
          );
        } catch {
          throw error;
        }

        if (repository.description !== ownershipMarker.description) {
          throw new Error(
            "The existing managed repository does not belong to this app request.",
          );
        }
      }

      if (!autoInit) {
        const sourceFiles = ownershipMarker?.path && ownershipMarker.content !== undefined
          ? {
              ...files,
              [ownershipMarker.path]: ownershipMarker.content,
            }
          : files;

        if (Object.keys(sourceFiles).length > 0) {
          await createInitialCommitFromFiles({
            owner,
            name,
            branch: defaultBranch,
            files: sourceFiles,
            fetchImpl,
            headers,
          });

          const dependabotChecks = await checkDependabotSettings({ owner, name }, headers);
          return {
            dependabotChecks,
            ...toRepositoryMetadata(repository),
            defaultBranch,
          };
        }

        return { ...toRepositoryMetadata(repository), dependabotChecks: await checkDependabotSettings({ owner, name }, headers) };
      }

      let updatedRepository: GitHubRepositoryResponse | null = null;

      for (let attempt = 0; attempt <= GIT_REPO_INIT_RETRY_DELAYS_MS.length; attempt += 1) {
        try {
          const defaultBranchRef = await readJson<GitHubRefResponse>(
            await fetchImpl(
              `https://api.github.com/repos/${owner}/${name}/git/ref/heads/${repository.default_branch}`,
              {
                method: "GET",
                headers,
              },
            ),
          );

          const sourceFiles = ownershipMarker?.path && ownershipMarker.content !== undefined
            ? {
                ...files,
                [ownershipMarker.path]: ownershipMarker.content,
              }
            : files;
          await createCommitFromFiles({
            owner,
            name,
            branch: repository.default_branch,
            message: "Initial portal app source",
            expectedHeadSha: defaultBranchRef.object.sha,
            files: sourceFiles,
            fetchImpl,
            headers,
            parentSha: defaultBranchRef.object.sha,
          });

          const updateRepoResponse = await fetchImpl(
            `https://api.github.com/repos/${owner}/${name}`,
            {
              method: "PATCH",
              headers,
              body: JSON.stringify({
                default_branch: defaultBranch,
              }),
            },
          );
          updatedRepository = await readJson<GitHubRepositoryResponse>(
            updateRepoResponse,
          );
          break;
        } catch (error) {
          if (
            !isRetriableGitHubConflict(error) ||
            attempt === GIT_REPO_INIT_RETRY_DELAYS_MS.length
          ) {
            throw error;
          }

          await sleepImpl(GIT_REPO_INIT_RETRY_DELAYS_MS[attempt]);
        }
      }

      if (!updatedRepository) {
        throw new Error("GitHub repository initialization did not complete.");
      }

      return { ...toRepositoryMetadata(updatedRepository), dependabotChecks: await checkDependabotSettings({ owner, name }, headers) };
    },
    async updateRepositoryDefaultBranch({
      owner,
      name,
      defaultBranch,
    }: UpdateRepositoryDefaultBranchInput) {
      const headers = await withInstallationHeaders();
      const repository = await readJson<GitHubRepositoryResponse>(
        await fetchImpl(
          `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}`,
          {
            method: "PATCH",
            headers,
            body: JSON.stringify({ default_branch: defaultBranch }),
          },
        ),
      );

      return toRepositoryMetadata(repository);
    },
    async addRepositoryCollaborator({
      owner,
      name,
      username,
      permission,
    }: AddRepositoryCollaboratorInput) {
      const headers = await withInstallationHeaders();
      const response = await fetchImpl(
        `https://api.github.com/repos/${owner}/${name}/collaborators/${username}`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({ permission }),
        },
      );

      if (response.status === 204) {
        return { status: "GRANTED" as const };
      }

      const invitation = await readJson<{ id?: number }>(response);

      return {
        status: "INVITED" as const,
        invitationId: invitation?.id ?? null,
      };
    },
    async removeRepositoryCollaborator({
      owner,
      name,
      username,
    }: RemoveRepositoryCollaboratorInput) {
      const signal = AbortSignal.timeout(15_000);
      const headers = await withInstallationHeaders(undefined, signal);
      const response = await fetchImpl(
        `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/collaborators/${githubPathSegment(username)}`,
        {
          method: "DELETE",
          signal,
          headers,
        },
      );

      await requireGitHubStatus(response, [204, 404]);
    },
    async deleteRepository({ owner, name, authorizeMutation }: DeleteRepositoryInput) {
      const headers = await withInstallationHeaders();
      await authorizeMutation?.();
      const response = await fetchImpl(
        `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}`,
        {
          method: "DELETE",
          headers,
        },
      );

      await requireGitHubStatus(response, [204, 404]);
    },
    async setActionsSecret({
      owner,
      name,
      secretName,
      secretValue,
    }: SetActionsSecretInput) {
      const headers = await withInstallationHeaders();
      const encodedOwner = githubPathSegment(owner);
      const encodedName = githubPathSegment(name);
      const key = await readJson<GitHubActionsPublicKeyResponse>(
        await fetchImpl(
          `https://api.github.com/repos/${encodedOwner}/${encodedName}/actions/secrets/public-key`,
          {
            method: "GET",
            headers,
          },
        ),
      );

      const response = await fetchImpl(
        `https://api.github.com/repos/${encodedOwner}/${encodedName}/actions/secrets/${githubPathSegment(secretName)}`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            encrypted_value: await encryptGitHubSecret(key.key, secretValue),
            key_id: key.key_id,
          }),
        },
      );

      await requireGitHubStatus(response, [201, 204]);
    },
    async getActionsSecret({
      owner,
      name,
      secretName,
    }: GetActionsSecretInput) {
      const headers = await withInstallationHeaders();
      const response = await fetchImpl(
        `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/actions/secrets/${githubPathSegment(secretName)}`,
        {
          method: "GET",
          headers,
        },
      );

      if (response.status === 404) {
        return { exists: false as const };
      }

      await readJson<GitHubActionsSecretResponse>(response);

      return { exists: true as const };
    },
    async deleteActionsSecret({
      owner,
      name,
      secretName,
    }: DeleteActionsSecretInput) {
      const headers = await withInstallationHeaders();
      const response = await fetchImpl(
        `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/actions/secrets/${githubPathSegment(secretName)}`,
        {
          method: "DELETE",
          headers,
        },
      );

      await requireGitHubStatus(response, [204, 404]);
    },
    async dispatchWorkflow({
      owner,
      name,
      workflowFileName,
      ref,
      inputs,
    }: DispatchWorkflowInput) {
      const headers = await withInstallationHeaders().catch(() => {
        throw new DispatchRejected("GitHub credentials were unavailable before dispatch.");
      });
      const response = await fetchImpl(
        `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/actions/workflows/${githubPathSegment(workflowFileName)}/dispatches`,
        {
          method: "POST",
          headers,
          signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({ ref, return_run_details: true, ...(inputs ? { inputs } : {}) }),
        },
      );

      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        throw new DispatchRejected(`GitHub rejected the deployment dispatch (HTTP ${response.status}).`);
      }
      await requireGitHubStatus(response, [200, 204]);
      // Older GitHub versions may still return no content. Never redispatch:
      // the runtime can discover that accepted dispatch through its read path.
      if (response.status === 204) return;
      const run = await response.json() as { workflow_run_id?: number; html_url?: string };
      if (
        typeof run.workflow_run_id !== "number" ||
        !Number.isSafeInteger(run.workflow_run_id) || run.workflow_run_id <= 0 ||
        typeof run.html_url !== "string" || !run.html_url
      ) {
        throw new Error("GitHub workflow dispatch returned invalid run details.");
      }
      return { id: String(run.workflow_run_id), url: run.html_url };
    },
    async getLatestWorkflowRun({
      owner,
      name,
      workflowFileName,
      branch,
      attemptId,
    }: GetLatestWorkflowRunInput) {
      const headers = await withInstallationHeaders();
      const data = await readJson<GitHubWorkflowRunsResponse>(
        await fetchImpl(
          `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/actions/workflows/${githubPathSegment(workflowFileName)}/runs?branch=${encodeURIComponent(branch)}&${attemptId ? "event=workflow_dispatch&per_page=100" : "per_page=1"}`,
          {
            method: "GET",
            headers,
          },
        ),
      );
      const matches = attemptId ? data.workflow_runs.filter(run =>
        run.event === "workflow_dispatch" && run.display_title === `CU Launch ${attemptId}`
        && run.head_branch === branch && run.path === `.github/workflows/${workflowFileName}`
        && run.head_repository?.full_name?.toLowerCase() === `${owner}/${name}`.toLowerCase()
        && Number.isSafeInteger(run.id) && run.id > 0
      ) : data.workflow_runs;
      if (attemptId && matches.length > 1) throw new Error("Multiple deployments match this publish attempt.");
      const run = matches[0];

      if (!run) {
        throw new Error(
          `No GitHub workflow runs found for ${owner}/${name} ${workflowFileName}.`,
        );
      }

      return {
        id: String(run.id),
        url: run.html_url,
        status: run.status,
        conclusion: run.conclusion,
        ...(run.head_sha ? { headSha: run.head_sha } : {}),
        ...(run.head_branch ? { headBranch: run.head_branch } : {}),
        ...(run.path ? { path: run.path } : {}),
        ...(run.created_at ? { createdAt: run.created_at } : {}),
        ...(run.event ? { event: run.event } : {}),
        ...(run.head_repository?.full_name ? { headRepositoryFullName: run.head_repository.full_name } : {}),
      };
    },
    async getWorkflowRun({ owner, name, runId }: GetWorkflowRunInput) {
      const headers = await withInstallationHeaders();
      const run = await readJson<GitHubWorkflowRunResponse>(
        await fetchImpl(
          `https://api.github.com/repos/${githubPathSegment(owner)}/${githubPathSegment(name)}/actions/runs/${githubPathSegment(runId)}`,
          {
            method: "GET",
            headers,
          },
        ),
      );

      return {
        id: String(run.id),
        url: run.html_url,
        status: run.status,
        conclusion: run.conclusion,
        ...(run.head_sha ? { headSha: run.head_sha } : {}),
        ...(run.head_branch ? { headBranch: run.head_branch } : {}),
        ...(run.path ? { path: run.path } : {}),
      };
    },
  };
}
