// @vitest-environment node

import { generateKeyPairSync } from "node:crypto";
import sodium from "libsodium-wrappers";
import { describe, expect, it, vi } from "vitest";
import { createGitHubAppClient } from "./github-app";

function createJsonResponse(body: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
    },
    ...init,
  });
}

const json = createJsonResponse;
const { privateKey: testPrivateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const TEST_PRIVATE_KEY = testPrivateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

describe("createGitHubAppClient", () => {
  const pilotRepo = { owner: "cu-app-portal-repos", name: "slide-show-inator" };
  const alertsUrl = "https://api.github.com/repos/cu-app-portal-repos/slide-show-inator/dependabot/alerts";
  it("enables and verifies Dependabot with a repository-scoped admin token", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ token: "admin-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createGitHubAppClient({ appId: "1", privateKey: TEST_PRIVATE_KEY, installationId: "2", fetchImpl });
    await client.enableDependabotAlerts(pilotRepo);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ repositories: [pilotRepo.name], permissions: { administration: "write" } });
    expect(fetchImpl.mock.calls[1][1].method).toBe("PUT");
    expect(fetchImpl.mock.calls[2][0]).toBe(fetchImpl.mock.calls[1][0]);
    expect(fetchImpl.mock.calls[2][1].method).toBeUndefined();
  });

  it("repairs missing Dependabot settings and waits for GitHub to confirm them", async () => {
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ token: "admin-token" }))
      .mockResolvedValueOnce(json({ message: "Not Found" }, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(json({ message: "Not Found" }, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ enabled: false, paused: false }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ enabled: true, paused: false }));
    const client = createGitHubAppClient({ appId: "1", privateKey: TEST_PRIVATE_KEY, installationId: "2", fetchImpl, sleepImpl });

    await client.checkDependabotSettings(pilotRepo);

    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body))).toEqual({
      repositories: [pilotRepo.name], permissions: { administration: "write" },
    });
    expect(fetchImpl.mock.calls.slice(1).map(([url, options]) => [String(url).split("/").at(-1), options?.method ?? "GET"])).toEqual([
      ["vulnerability-alerts", "GET"],
      ["vulnerability-alerts", "PUT"],
      ["vulnerability-alerts", "GET"],
      ["vulnerability-alerts", "GET"],
      ["automated-security-fixes", "GET"],
      ["automated-security-fixes", "PUT"],
      ["automated-security-fixes", "GET"],
    ]);
    expect(sleepImpl).toHaveBeenCalledExactlyOnceWith(250);
  });

  it("logs an authorization failure without attempting to change Dependabot settings", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ token: "admin-token" }))
      .mockResolvedValueOnce(json({ message: "Forbidden" }, { status: 403 }))
      .mockResolvedValueOnce(json({ enabled: true, paused: false }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const client = createGitHubAppClient({ appId: "1", privateKey: TEST_PRIVATE_KEY, installationId: "2", fetchImpl });

    try {
      const checks = await client.checkDependabotSettings(pilotRepo);
      expect(checks).toMatchObject({ alerts: { status: "denied" }, updates: { status: "enabled" } });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("Could not verify Dependabot"), expect.objectContaining(pilotRepo));
    } finally {
      warn.mockRestore();
    }
  });
  it("retries an alerts timeout and records updates still paused after verification", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ token: "admin-token" }))
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockImplementation(async (_url, init) => init?.method === "PUT"
        ? new Response(null, { status: 204 }) : json({ enabled: true, paused: true }));
    const client = createGitHubAppClient({
      appId: "1", privateKey: TEST_PRIVATE_KEY, installationId: "2", fetchImpl, sleepImpl: vi.fn(),
    });
    expect(await client.checkDependabotSettings(pilotRepo)).toEqual({
      alerts: { status: "enabled", checkedAt: expect.any(String) },
      updates: { status: "paused", checkedAt: expect.any(String) },
    });
    expect(fetchImpl.mock.calls[1][0]).toBe(fetchImpl.mock.calls[2][0]);
  });
  it("reads all open Dependabot pages using a separate repository-scoped read token", async () => {
    const alert = (number: number) => ({ number, security_advisory: { ghsa_id: "GHSA-test", summary: "Example advisory" }, security_vulnerability: { severity: "high", first_patched_version: { identifier: "1.2.3" } },
      dependency: { package: { name: "next" }, manifest_path: "package.json" } });
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ token: "reader" }))
      .mockResolvedValueOnce(json([alert(1)], { headers: { link: '<https://api.github.com/repositories/42/dependabot/alerts?after=abc>; rel="next"' } }))
      .mockResolvedValueOnce(json([alert(2)]));
    const client = createGitHubAppClient({ appId: "1", privateKey: TEST_PRIVATE_KEY, installationId: "2", fetchImpl });
    const alerts = await client.readOpenDependabotAlerts(pilotRepo);
    expect(alerts.map(a => a.number)).toEqual([1, 2]);
    expect(alerts[0]).toMatchObject({ summary: "Example advisory", patchedVersion: "1.2.3" });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ repositories: [pilotRepo.name], permissions: { vulnerability_alerts: "read" } });
    expect(fetchImpl.mock.calls[2][0]).toBe(alertsUrl + "?after=abc");
  });
  it("rejects a pagination link to a different host before sending credentials", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ token: "reader" }))
      .mockResolvedValueOnce(json([], { headers: { link: '<https://example.com/other>; rel="next"' } }));
    const client = createGitHubAppClient({ appId: "1", privateKey: TEST_PRIVATE_KEY, installationId: "2", fetchImpl });
    await expect(client.readOpenDependabotAlerts(pilotRepo)).rejects.toThrow("pagination");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("returns an installation token for authenticated git remotes", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(client.createInstallationTokenForGit()).resolves.toBe(
      "installation-token",
    );
  });

  it("creates empty repositories without initializing a default branch", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "main",
          name: "campus-dashboard",
          owner: { login: "cedarville-it" },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ enabled: true, paused: false }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.createRepository({
        owner: "cedarville-it",
        name: "campus-dashboard",
        visibility: "private",
        files: {},
        defaultBranch: "trunk",
        autoInit: false,
      }),
    ).resolves.toEqual({
      dependabotChecks: expect.objectContaining({ alerts: { status: "enabled", checkedAt: expect.any(String) } }),
      owner: "cedarville-it",
      name: "campus-dashboard",
      url: "https://github.com/cedarville-it/campus-dashboard",
      defaultBranch: "main",
    });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/orgs/cedarville-it/repos",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          name: "campus-dashboard",
          visibility: "private",
          auto_init: false,
        }),
      }),
    );
    expect(fetchImpl.mock.calls.slice(2).map(([url, options]) => [String(url).split("/").at(-1), options?.method ?? "GET"])).toEqual([
      ["vulnerability-alerts", "GET"],
      ["automated-security-fixes", "GET"],
    ]);
  });

  it("initializes an empty repository through the contents API without adding a GitHub README", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "main",
          name: "campus-dashboard",
          owner: { login: "cedarville-it" },
        }),
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          sha: "skill-blob",
          commit: { sha: "initial-commit" },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ enabled: true, paused: false }));
    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: TEST_PRIVATE_KEY,
      installationId: "111",
      fetchImpl,
    });

    await expect(client.createRepository({
      owner: "cedarville-it",
      name: "campus-dashboard",
      visibility: "private",
      files: {
        ".codex/skills/cu-app-portal/SKILL.md": "# CU App Portal\n",
      },
      defaultBranch: "main",
      autoInit: false,
    })).resolves.toEqual({
      dependabotChecks: expect.objectContaining({ updates: { status: "enabled", checkedAt: expect.any(String) } }),
      owner: "cedarville-it",
      name: "campus-dashboard",
      url: "https://github.com/cedarville-it/campus-dashboard",
      defaultBranch: "main",
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/orgs/cedarville-it/repos",
      expect.objectContaining({
        body: JSON.stringify({
          name: "campus-dashboard",
          visibility: "private",
          auto_init: false,
        }),
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      3,
      "https://api.github.com/repos/cedarville-it/campus-dashboard/contents/.codex/skills/cu-app-portal/SKILL.md",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({
          message: "Initialize portal guidance",
          content: "IyBDVSBBcHAgUG9ydGFsCg==",
          branch: "main",
        }),
      }),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it("preserves safe GitHub validation error details", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const validationErrors = [
      {
        resource: "Repository",
        field: "name",
        code: "custom",
        message: "name already exists on this account",
      },
    ];
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse(
          {
            message: "Repository creation failed.",
            errors: validationErrors,
          },
          { status: 422, statusText: "Unprocessable Entity" },
        ),
      );

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.createRepository({
        owner: "cedarville-it",
        name: "campus-dashboard",
        visibility: "private",
        files: {},
        defaultBranch: "main",
        autoInit: false,
      }),
    ).rejects.toMatchObject({
      status: 422,
      errors: validationErrors,
    });
  });

  it("reuses an existing repository only when its ownership marker matches", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const validationErrors = [
      {
        resource: "Repository",
        field: "name",
        code: "custom",
        message: "name already exists on this account",
      },
    ];
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse(
          { message: "Repository creation failed.", errors: validationErrors },
          { status: 422, statusText: "Unprocessable Entity" },
        ),
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "main",
          name: "campus-dashboard",
          description: "CU Launch import request:req-123",
          owner: { login: "cedarville-it" },
        }),
      );
    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.createRepository({
        owner: "cedarville-it",
        name: "campus-dashboard",
        visibility: "private",
        files: {},
        defaultBranch: "main",
        autoInit: false,
        reuseIfAlreadyExists: true,
        ownershipMarker: {
          description: "CU Launch import request:req-123",
        },
      }),
    ).resolves.toMatchObject({
      name: "campus-dashboard",
    });
  });

  it("refuses to reuse an unmarked repository", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse(
          {
            message: "Repository creation failed.",
            errors: [
              {
                resource: "Repository",
                field: "name",
                code: "custom",
                message: "name already exists on this account",
              },
            ],
          },
          { status: 422, statusText: "Unprocessable Entity" },
        ),
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "main",
          name: "campus-dashboard",
          description: null,
          owner: { login: "cedarville-it" },
        }),
      );
    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.createRepository({
        owner: "cedarville-it",
        name: "campus-dashboard",
        visibility: "private",
        files: {},
        defaultBranch: "main",
        autoInit: false,
        reuseIfAlreadyExists: true,
        ownershipMarker: {
          description: "CU Launch import request:req-123",
        },
      }),
    ).rejects.toThrow(/does not belong to this app request/i);
  });

  it("updates repository default branches after a mirror import", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "trunk",
          name: "campus-dashboard",
          owner: { login: "cedarville-it" },
        }),
      );

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.updateRepositoryDefaultBranch({
        owner: "cedarville-it",
        name: "campus-dashboard",
        defaultBranch: "trunk",
      }),
    ).resolves.toEqual({
      owner: "cedarville-it",
      name: "campus-dashboard",
      url: "https://github.com/cedarville-it/campus-dashboard",
      defaultBranch: "trunk",
    });
    expect(fetchImpl).toHaveBeenLastCalledWith(
      "https://api.github.com/repos/cedarville-it/campus-dashboard",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ default_branch: "trunk" }),
      }),
    );
  });

  it("sets an actions secret using the repository public key", async () => {
    await sodium.ready;
    const { publicKey } = sodium.crypto_box_keypair();
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          key_id: "key-id-123",
          key: sodium.to_base64(publicKey, sodium.base64_variants.ORIGINAL),
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await client.setActionsSecret({
      owner: "cedarville-it",
      name: "campus-dashboard",
      secretName: "AZURE_CLIENT_ID",
      secretValue: "client-id",
    });

    expect(fetchImpl).toHaveBeenLastCalledWith(
      "https://api.github.com/repos/cedarville-it/campus-dashboard/actions/secrets/AZURE_CLIENT_ID",
      expect.objectContaining({ method: "PUT" }),
    );
    expect(JSON.parse(String(fetchImpl.mock.calls.at(-1)?.[1]?.body))).toEqual({
      key_id: "key-id-123",
      encrypted_value: expect.any(String),
    });
  });

  it("deletes an actions secret and treats missing secrets as already removed", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const client = createGitHubAppClient({
      appId: "123",
      privateKey: TEST_PRIVATE_KEY,
      installationId: "456",
      fetchImpl,
    });

    await client.deleteActionsSecret({
      owner: "cedarville-it",
      name: "campus-dashboard",
      secretName: "AZURE_CLIENT_ID",
    });
    await client.deleteActionsSecret({
      owner: "cedarville-it",
      name: "campus-dashboard",
      secretName: "AZURE_CLIENT_ID",
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/cedarville-it/campus-dashboard/actions/secrets/AZURE_CLIENT_ID",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("checks whether an actions secret exists by name", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ token: "installation-token" }))
      .mockResolvedValueOnce(json({ name: "AZURE_CLIENT_ID" }))
      .mockResolvedValueOnce(json({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    const client = createGitHubAppClient({
      appId: "123",
      privateKey: TEST_PRIVATE_KEY,
      installationId: "456",
      fetchImpl,
    });

    await expect(
      client.getActionsSecret({
        owner: "cedarville-it",
        name: "campus-dashboard",
        secretName: "AZURE_CLIENT_ID",
      }),
    ).resolves.toEqual({ exists: true });
    await expect(
      client.getActionsSecret({
        owner: "cedarville-it",
        name: "campus-dashboard",
        secretName: "AZURE_TENANT_ID",
      }),
    ).resolves.toEqual({ exists: false });
  });

  it("encodes actions secret path segments", async () => {
    await sodium.ready;
    const { publicKey } = sodium.crypto_box_keypair();
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          key_id: "key-id-123",
          key: sodium.to_base64(publicKey, sodium.base64_variants.ORIGINAL),
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await client.setActionsSecret({
      owner: "cedarville it",
      name: "campus/dashboard",
      secretName: "AZURE CLIENT/ID",
      secretValue: "client-id",
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/cedarville%20it/campus%2Fdashboard/actions/secrets/public-key",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchImpl).toHaveBeenLastCalledWith(
      "https://api.github.com/repos/cedarville%20it/campus%2Fdashboard/actions/secrets/AZURE%20CLIENT%2FID",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("selects only the matching manual operation even when a push or another dispatch wins the race", async () => {
    const run = { event: "workflow_dispatch", display_title: "CU Launch attempt-1", id: 123, head_branch: "main",
      html_url: "https://github.com/org/app/actions/runs/123", path: ".github/workflows/deploy.yml", head_repository: { full_name: "org/app" } };
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ workflow_runs: [
        { ...run, id: 456, event: "push" }, { ...run, id: 457, display_title: "CU Launch attempt-2" }, run,
      ] }));
    const github = createGitHubAppClient({ appId: "123", privateKey: TEST_PRIVATE_KEY, installationId: "111", fetchImpl });
    expect(await github.getLatestWorkflowRun({ owner: "org", name: "app", workflowFileName: "deploy.yml", branch: "main", attemptId: "attempt-1" })).toMatchObject({ id: "123" });
  });

  it("distinguishes a rejected dispatch from an uncertain delivery", async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 422 }));
    const github = createGitHubAppClient({ appId: "123", privateKey: TEST_PRIVATE_KEY, installationId: "111", fetchImpl });
    await expect(github.dispatchWorkflow({ owner: "org", name: "app", workflowFileName: "deploy.yml", ref: "main" }))
      .rejects.toThrow("GitHub rejected the deployment dispatch");
  });

  it("returns the exact dispatched run without polling the eventually consistent run list", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ workflow_run_id: 44813226748, run_url: "https://api.github.com/repos/org/app/actions/runs/44813226748", html_url: "https://github.com/org/app/actions/runs/44813226748" }));
    const client = createGitHubAppClient({ appId: "12345", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), installationId: "111", fetchImpl });
    await expect(client.dispatchWorkflow({ owner: "org", name: "app", workflowFileName: "deploy.yml", ref: "main", inputs: { cu_launch_commit_sha: "reviewed-sha" } })).resolves.toEqual({ id: "44813226748", url: "https://github.com/org/app/actions/runs/44813226748" });
    expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body))).toEqual({ ref: "main", return_run_details: true, inputs: { cu_launch_commit_sha: "reviewed-sha" } });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([{ workflow_run_id: 0, html_url: "https://github.com/org/app/actions/runs/0" }, { html_url: "https://github.com/org/app/actions/runs/123" }, { workflow_run_id: 123 }])("rejects malformed dispatch details without inventing a run ID: %j", async (details) => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse(details));
    const client = createGitHubAppClient({ appId: "12345", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), installationId: "111", fetchImpl });
    await expect(client.dispatchWorkflow({ owner: "org", name: "app", workflowFileName: "deploy.yml", ref: "main" })).rejects.toThrow("invalid run details");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("dispatches a workflow and finds the newest run", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          workflow_runs: [
            {
              id: 123456789,
              html_url:
                "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
              status: "queued",
              conclusion: null,
            },
          ],
        }),
      );

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await client.dispatchWorkflow({
      owner: "cedarville-it",
      name: "campus-dashboard",
      workflowFileName: "deploy-azure-app-service.yml",
      ref: "main",
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/cedarville-it/campus-dashboard/actions/workflows/deploy-azure-app-service.yml/dispatches",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ ref: "main", return_run_details: true }),
      }),
    );

    const run = await client.getLatestWorkflowRun({
      owner: "cedarville-it",
      name: "campus-dashboard",
      workflowFileName: "deploy-azure-app-service.yml",
      branch: "main",
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      4,
      "https://api.github.com/repos/cedarville-it/campus-dashboard/actions/workflows/deploy-azure-app-service.yml/runs?branch=main&per_page=1",
      expect.objectContaining({ method: "GET" }),
    );
    expect(run).toEqual({
      id: "123456789",
      url: "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
      status: "queued",
      conclusion: null,
    });
  });

  it("retains the event and source repository when discovering the latest deployment", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ workflow_runs: [{
        id: 456, html_url: "https://github.com/org/app/actions/runs/456", status: "completed", conclusion: "success",
        event: "push", head_repository: { full_name: "org/app" }, head_branch: "main", head_sha: "b".repeat(40),
        path: ".github/workflows/deploy-azure-app-service.yml", created_at: "2026-12-03T04:00:00Z",
      }] }));
    const client = createGitHubAppClient({ appId: "12345", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), installationId: "111", fetchImpl });
    expect(await client.getLatestWorkflowRun({ owner: "org", name: "app", workflowFileName: "deploy-azure-app-service.yml", branch: "main" })).toMatchObject({
      event: "push", headRepositoryFullName: "org/app", headSha: "b".repeat(40),
    });
  });

  it("reads a workflow run by id", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          id: 123456789,
          html_url:
            "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
          status: "completed",
          conclusion: "success",
        }),
      );

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.getWorkflowRun({
        owner: "cedarville-it",
        name: "campus-dashboard",
        runId: "123456789",
      }),
    ).resolves.toEqual({
      id: "123456789",
      url: "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
      status: "completed",
      conclusion: "success",
    });
    expect(fetchImpl).toHaveBeenLastCalledWith(
      "https://api.github.com/repos/cedarville-it/campus-dashboard/actions/runs/123456789",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("retains branch, commit and workflow identity when inspecting a recorded run", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi.fn().mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ id: 123, html_url: "https://github.com/org/app/actions/runs/123",
        status: "completed", conclusion: "success", head_sha: "a".repeat(40), head_branch: "main",
        path: ".github/workflows/deploy-azure-app-service.yml" }));
    const client = createGitHubAppClient({ appId: "12345", installationId: "111", fetchImpl,
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
    expect(await client.getWorkflowRun({ owner: "org", name: "app", runId: "123" })).toMatchObject({
      headSha: "a".repeat(40), headBranch: "main", path: ".github/workflows/deploy-azure-app-service.yml" });
  });

  it("deletes a repository and treats a missing repository as already deleted", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await client.deleteRepository({
      owner: "cedarville it",
      name: "campus/dashboard",
    });
    await expect(
      client.deleteRepository({
        owner: "cedarville it",
        name: "campus/dashboard",
      }),
    ).resolves.toBeUndefined();

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/cedarville%20it/campus%2Fdashboard",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      4,
      "https://api.github.com/repos/cedarville%20it/campus%2Fdashboard",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("removes a repository collaborator and treats missing collaborators as already removed", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await client.removeRepositoryCollaborator({
      owner: "cedarville-it",
      name: "campus-dashboard",
      username: "casey-dev",
    });
    await expect(
      client.removeRepositoryCollaborator({
        owner: "cedarville-it",
        name: "campus-dashboard",
        username: "casey-dev",
      }),
    ).resolves.toBeUndefined();

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/cedarville-it/campus-dashboard/collaborators/casey-dev",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      4,
      "https://api.github.com/repos/cedarville-it/campus-dashboard/collaborators/casey-dev",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("encodes workflow path segments", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          workflow_runs: [
            {
              id: 123456789,
              html_url:
                "https://github.com/cedarville-it/campus-dashboard/actions/runs/123456789",
              status: "queued",
              conclusion: null,
            },
          ],
        }),
      );

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await client.dispatchWorkflow({
      owner: "cedarville it",
      name: "campus/dashboard",
      workflowFileName: "deploy azure/app service.yml",
      ref: "main",
    });

    await client.getLatestWorkflowRun({
      owner: "cedarville it",
      name: "campus/dashboard",
      workflowFileName: "deploy azure/app service.yml",
      branch: "feature/deploy",
    });

    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/cedarville%20it/campus%2Fdashboard/actions/workflows/deploy%20azure%2Fapp%20service.yml/dispatches",
      expect.objectContaining({ method: "POST" }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      4,
      "https://api.github.com/repos/cedarville%20it/campus%2Fdashboard/actions/workflows/deploy%20azure%2Fapp%20service.yml/runs?branch=feature%2Fdeploy&per_page=1",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("rejects unexpected successful workflow dispatch statuses", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ accepted: true }, { status: 202 }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.dispatchWorkflow({
        owner: "cedarville-it",
        name: "campus-dashboard",
        workflowFileName: "deploy-azure-app-service.yml",
        ref: "main",
      }),
    ).rejects.toThrow("GitHub API request returned unexpected status: 202.");
  });

  it("retries git initialization when GitHub returns a transient 409 conflict", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    const sleepImpl = vi.fn().mockResolvedValue(undefined);
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "main",
          name: "campus-dashboard",
          owner: { login: "cedarville-it" },
        }),
      )
      .mockResolvedValueOnce(
        createJsonResponse(
          { message: "Git Repository is empty." },
          { status: 409, statusText: "Conflict" },
        ),
      )
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "seed-commit-sha" } }))
      .mockResolvedValueOnce(
        createJsonResponse({
          sha: "seed-commit-sha",
          tree: { sha: "seed-tree-sha" },
        }),
      )
      .mockResolvedValueOnce(createJsonResponse({ sha: "blob-sha-1" }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "tree-sha-1" }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "commit-sha-1" }))
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "seed-commit-sha" } }))
      .mockResolvedValueOnce(createJsonResponse({ ref: "refs/heads/main" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "main",
          name: "campus-dashboard",
          owner: { login: "cedarville-it" },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(json({ enabled: true, paused: false }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
      sleepImpl,
    });

    const repository = await client.createRepository({
      owner: "cedarville-it",
      name: "campus-dashboard",
      visibility: "private",
      files: {
        "README.md": "# Campus Dashboard\n",
      },
      defaultBranch: "main",
    });

    expect(repository.url).toBe(
      "https://github.com/cedarville-it/campus-dashboard",
    );
    expect(sleepImpl).toHaveBeenCalledWith(250);
    expect(fetchImpl).toHaveBeenCalledTimes(13);
  });

  it("reads repository metadata and ignores missing optional text files", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "main",
          name: "campus-dashboard",
          description: "CU Launch import request:req-123",
          owner: { login: "cedarville-it" },
          private: true,
        }),
      )
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ content: Buffer.from("{}").toString("base64") }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.getRepository({ owner: "cedarville-it", name: "campus-dashboard" }),
    ).resolves.toMatchObject({
      owner: "cedarville-it",
      name: "campus-dashboard",
      defaultBranch: "main",
      description: "CU Launch import request:req-123",
    });
    await expect(
      client.readRepositoryTextFiles({
        owner: "cedarville-it",
        name: "campus-dashboard",
        ref: "main",
        paths: ["package.json", "package-lock.json"],
      }),
    ).resolves.toEqual({
      "package.json": "{}",
    });
  });

  it("reads an immutable OIDC repository identity", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          id: 1330196457,
          html_url:
            "https://github.com/cu-app-portal-repos/slide-show-inator",
          default_branch: "main",
          name: "slide-show-inator",
          created_at: "2026-08-11T12:00:00Z",
          owner: { login: "cu-app-portal-repos", id: 280105215 },
        }),
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          use_default: true,
        }),
      );
    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.getRepositoryOidcIdentity({
        owner: "cu-app-portal-repos",
        name: "slide-show-inator",
      }),
    ).resolves.toEqual({
      owner: "cu-app-portal-repos",
      ownerId: "280105215",
      repository: "slide-show-inator",
      repositoryId: "1330196457",
      useImmutableSubject: true,
    });
    expect(fetchImpl).toHaveBeenLastCalledWith(
      "https://api.github.com/repos/cu-app-portal-repos/slide-show-inator/actions/oidc/customization/sub",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          "X-GitHub-Api-Version": "2026-03-10",
        }),
      }),
    );
  });

  it("keeps an older repository on its explicit legacy OIDC subject", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          id: 123456,
          html_url: "https://github.com/cedarville-it/campus-dashboard",
          default_branch: "main",
          name: "campus-dashboard",
          created_at: "2026-06-01T12:00:00Z",
          owner: { login: "cedarville-it", id: 654321 },
        }),
      )
      .mockResolvedValueOnce(
        createJsonResponse({
          use_default: true,
          use_immutable_subject: false,
        }),
      );
    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.getRepositoryOidcIdentity({
        owner: "cedarville-it",
        name: "campus-dashboard",
      }),
    ).resolves.toMatchObject({ useImmutableSubject: false });
  });

  it("reads the current branch head sha", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "head-sha" } }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.getBranchHead({
        owner: "cedarville-it",
        name: "campus-dashboard",
        branch: "main",
      }),
    ).resolves.toEqual({ sha: "head-sha" });
  });

  it("rejects direct commits when the expected head is stale", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "new-head-sha" } }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.commitFiles({
        owner: "cedarville-it",
        name: "campus-dashboard",
        branch: "main",
        message: "Add Azure publishing",
        expectedHeadSha: "old-head-sha",
        files: { "docs/publishing/azure-app-service.md": "# Publish\n" },
      }),
    ).rejects.toThrow(
      "Repository changed while preparing Azure publishing additions. Please retry.",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("rejects pull request preparation when the expected base head is stale", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "new-head-sha" } }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.createPullRequestWithFiles({
        owner: "cedarville-it",
        name: "campus-dashboard",
        baseBranch: "main",
        branch: "portal/add-azure-publishing-campus-dashboard",
        title: "Add Azure publishing",
        body: "Prepared by the portal.",
        message: "Add Azure publishing",
        expectedHeadSha: "old-head-sha",
        files: { "docs/publishing/azure-app-service.md": "# Publish\n" },
      }),
    ).rejects.toThrow(
      "Repository changed while preparing Azure publishing additions. Please retry.",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("commits files directly and opens pull requests", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(createJsonResponse({ token: "installation-token" }));

    fetchImpl
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "base-sha" } }))
      .mockResolvedValueOnce(createJsonResponse({ tree: { sha: "base-tree-sha" } }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "blob-1" }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "tree-sha" }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "commit-sha" }))
      .mockResolvedValueOnce(createJsonResponse({ ref: "refs/heads/main" }))
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "base-sha" } }))
      .mockResolvedValueOnce(createJsonResponse({ ref: "refs/heads/portal/add-azure-publishing" }))
      .mockResolvedValueOnce(createJsonResponse({ tree: { sha: "base-tree-sha" } }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "blob-2" }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "tree-sha-2" }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "commit-sha-2" }))
      .mockResolvedValueOnce(createJsonResponse({ ref: "refs/heads/portal/add-azure-publishing" }))
      .mockResolvedValueOnce(createJsonResponse({ html_url: "https://github.com/cedarville-it/campus-dashboard/pull/1" }));

    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.commitFiles({
        owner: "cedarville-it",
        name: "campus-dashboard",
        branch: "main",
        message: "Add Azure publishing",
        files: { "docs/publishing/azure-app-service.md": "# Publish\n" },
      }),
    ).resolves.toEqual({ commitSha: "commit-sha" });
    const directTreeBody = JSON.parse(String(fetchImpl.mock.calls[4][1]?.body));
    expect(directTreeBody).toMatchObject({
      base_tree: "base-tree-sha",
    });

    await expect(
      client.createPullRequestWithFiles({
        owner: "cedarville-it",
        name: "campus-dashboard",
        baseBranch: "main",
        branch: "portal/add-azure-publishing",
        title: "Add Azure publishing",
        body: "Prepared by the portal.",
        message: "Add Azure publishing",
        files: { "docs/publishing/azure-app-service.md": "# Publish\n" },
      }),
    ).resolves.toEqual({
      commitSha: "commit-sha-2",
      pullRequestUrl: "https://github.com/cedarville-it/campus-dashboard/pull/1",
    });
    const pullRequestTreeBody = JSON.parse(String(fetchImpl.mock.calls[12][1]?.body));
    expect(pullRequestTreeBody).toMatchObject({
      base_tree: "base-tree-sha",
    });
    expect(fetchImpl.mock.calls[14][0]).toBe(
      "https://api.github.com/repos/cedarville-it/campus-dashboard/git/refs/heads/portal/add-azure-publishing",
    );
  });

  it("reuses an existing pull request preparation branch on retry", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createJsonResponse({ token: "installation-token" }))
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "base-sha" } }))
      .mockResolvedValueOnce(
        createJsonResponse(
          { message: "Reference already exists" },
          { status: 422, statusText: "Unprocessable Entity" },
        ),
      )
      .mockResolvedValueOnce(createJsonResponse({ object: { sha: "branch-sha" } }))
      .mockResolvedValueOnce(createJsonResponse({ tree: { sha: "branch-tree-sha" } }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "blob-sha" }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "tree-sha" }))
      .mockResolvedValueOnce(createJsonResponse({ sha: "commit-sha" }))
      .mockResolvedValueOnce(createJsonResponse({ ref: "refs/heads/portal/add-azure-publishing" }))
      .mockResolvedValueOnce(
        createJsonResponse({
          html_url: "https://github.com/cedarville-it/campus-dashboard/pull/1",
        }),
      );
    const client = createGitHubAppClient({
      appId: "12345",
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      installationId: "111",
      fetchImpl,
    });

    await expect(
      client.createPullRequestWithFiles({
        owner: "cedarville-it",
        name: "campus-dashboard",
        baseBranch: "main",
        branch: "portal/add-azure-publishing",
        title: "Add Azure publishing",
        body: "Prepared by the portal.",
        message: "Add Azure publishing",
        files: { "docs/publishing/azure-app-service.md": "# Publish\n" },
      }),
    ).resolves.toEqual({
      commitSha: "commit-sha",
      pullRequestUrl: "https://github.com/cedarville-it/campus-dashboard/pull/1",
    });
    expect(fetchImpl).toHaveBeenNthCalledWith(
      4,
      "https://api.github.com/repos/cedarville-it/campus-dashboard/git/ref/heads/portal/add-azure-publishing",
      expect.objectContaining({ method: "GET" }),
    );
    expect(JSON.parse(String(fetchImpl.mock.calls[6][1]?.body))).toMatchObject({
      base_tree: "branch-tree-sha",
    });
  });
});
