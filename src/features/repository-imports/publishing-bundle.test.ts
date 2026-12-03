import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { IMPORTED_EXPRESS_RUNTIME, IMPORTED_NEXT_RUNTIME } from "./compatibility";
import { planPublishingBundle } from "./publishing-bundle";
import { buildManagedAppPortalSkill } from "@/features/generation/portal-skill";
import { buildPreviousManagedAppPortalSkillForTest } from "@/features/generation/portal-skill.test-fixtures";

const FASTAPI_RUNTIME = {
  family: "python",
  framework: "fastapi",
  displayName: "Python 3.14 / FastAPI",
  azureRuntimeStack: "PYTHON|3.14",
  startupCommand:
    "python -m gunicorn main:app -k uvicorn.workers.UvicornWorker",
  workflowFileName: "deploy-azure-app-service.yml",
} as const;

const HTTP_SERVER_RUNTIME = {
  family: "python",
  framework: "http-server",
  displayName: "Python 3.14 / http.server",
  azureRuntimeStack: "PYTHON|3.14",
  startupCommand: "python app-portal/http_server_start.py",
  workflowFileName: "deploy-azure-app-service.yml",
} as const;

describe("planPublishingBundle", () => {
  it.each([IMPORTED_NEXT_RUNTIME, IMPORTED_EXPRESS_RUNTIME, FASTAPI_RUNTIME, HTTP_SERVER_RUNTIME])("can check out the reviewed commit for $framework while preserving push builds", runtime => {
    const plan = planPublishingBundle({ appName: "Reviewed app", repositoryOwner: "cu", repositoryName: "app", runtime, files: { "package.json": "{}" } });
    const workflow = parseYaml(plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"]);
    expect(workflow.on.push).toBeUndefined();
    expect(workflow.on.workflow_dispatch.inputs.cu_launch_commit_sha).toMatchObject({ required: false, type: "string" });
    expect(workflow.jobs.deploy.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/checkout@")).with.ref).toBe("${{ inputs.cu_launch_commit_sha || github.sha }}");
  });
  it.each([IMPORTED_NEXT_RUNTIME, IMPORTED_EXPRESS_RUNTIME, FASTAPI_RUNTIME])(
    "uses explicit service selections for $framework",
    (runtime) => {
      const plan = planPublishingBundle({
        appName: "Campus App", repositoryOwner: "cedarville-it",
        repositoryName: "campus-app", runtime,
        files: { "package.json": "{}" },
        features: { databaseProvider: "postgresql", entraLogin: true },
      });
      const manifest = JSON.parse(plan.filesToWrite["app-portal/deployment-manifest.json"]);
      expect(manifest.defaults.azure.database.provider).toBe("postgresql");
      expect(manifest.auth.callbackPath).toBe(runtime.framework === "fastapi"
        ? "/auth/callback" : "/api/auth/callback/microsoft-entra-id");
    },
  );

  it("allows a Next.js import to opt out of both services", () => {
    const plan = planPublishingBundle({
      appName: "Public App", repositoryOwner: "cedarville-it",
      repositoryName: "public-app", runtime: IMPORTED_NEXT_RUNTIME,
      files: { "package.json": "{}" },
      features: { databaseProvider: "none", entraLogin: false },
    });
    const manifest = JSON.parse(plan.filesToWrite["app-portal/deployment-manifest.json"]);
    expect(manifest.defaults.azure.database).toBeUndefined();
    expect(manifest.auth).toBeUndefined();
  });

  it("adds Azure OIDC readiness retries to every imported-app deployment workflow", () => {
    const plans = [
      planPublishingBundle({
        appName: "Campus Dashboard",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        runtime: IMPORTED_NEXT_RUNTIME,
        files: { "package.json": "{}" },
      }),
      planPublishingBundle({
        appName: "Campus Server",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-server",
        runtime: IMPORTED_EXPRESS_RUNTIME,
        files: { "package.json": "{}" },
      }),
      planPublishingBundle({
        appName: "Reports API",
        repositoryOwner: "cedarville-it",
        repositoryName: "reports-api",
        runtime: FASTAPI_RUNTIME,
        files: { "requirements.txt": "fastapi==0.115.0" },
      }),
      planPublishingBundle({
        appName: "Campus Static Site",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-static-site",
        runtime: HTTP_SERVER_RUNTIME,
        files: { "index.html": "<main>Campus</main>" },
      }),
    ];

    for (const plan of plans) {
      const workflow =
        plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"];

      expect(workflow).toContain("Azure login (attempt 1)");
      expect(workflow).toContain("Azure login (attempt 2)");
      expect(workflow).toContain("Azure login (attempt 3)");
      expect(workflow).toContain("run: sleep 30");
      expect(workflow).toContain("run: sleep 60");
    }
  });

  it("adds publishing files and narrow package.json changes", () => {
    const plan = planPublishingBundle({
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      runtime: IMPORTED_NEXT_RUNTIME,
      files: {
        "package.json": JSON.stringify(
          {
            name: "campus-dashboard",
            scripts: { build: "next build" },
            dependencies: { next: "15.5.15" },
          },
          null,
          2,
        ),
      },
    });

    expect(Object.keys(plan.filesToWrite)).toEqual([
      "package.json",
      ".github/workflows/deploy-azure-app-service.yml",
      ".codex/skills/cu-app-portal/SKILL.md",
      ".codex/skills/publish-to-azure/SKILL.md",
      "docs/publishing/azure-app-service.md",
      "docs/publishing/lessons-learned.md",
      "app-portal/deployment-manifest.json",
    ]);
    expect(JSON.parse(plan.filesToWrite["package.json"])).toMatchObject({
      scripts: { build: "next build", start: "next start" },
      engines: { node: ">=24" },
    });
    expect(
      JSON.parse(plan.filesToWrite["app-portal/deployment-manifest.json"]),
    ).toMatchObject({
      templateSlug: "imported-web-app",
      runtime: {
        family: "node",
        framework: "nextjs",
        azureRuntimeStack: "NODE|24-lts",
      },
      defaults: { githubRepository: "campus-dashboard" },
    });
    expect(plan.filesToWrite["docs/publishing/azure-app-service.md"]).toContain(
      "CU Launch-managed Azure publishing",
    );
  });

  it("does not rewrite package.json when start and engines already exist", () => {
    const packageJson = JSON.stringify(
      {
        name: "campus-dashboard",
        scripts: { build: "next build", start: "next start" },
        dependencies: { next: "15.5.15" },
        engines: { node: ">=24" },
      },
      null,
      2,
    );

    const plan = planPublishingBundle({
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      runtime: IMPORTED_NEXT_RUNTIME,
      files: { "package.json": packageJson },
    });

    expect(plan.filesToWrite["package.json"]).toBeUndefined();
  });

  it("keeps an unchanged portal-seeded skill without treating it as a publishing conflict", () => {
    const skill = buildManagedAppPortalSkill();
    const plan = planPublishingBundle({
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      runtime: IMPORTED_NEXT_RUNTIME,
      files: {
        "package.json": JSON.stringify({
          scripts: { build: "next build", start: "next start" },
          dependencies: { next: "15.5.15" },
          engines: { node: ">=24" },
        }),
        ".codex/skills/cu-app-portal/SKILL.md": skill,
      },
    });

    expect(plan.filesToWrite[".codex/skills/cu-app-portal/SKILL.md"]).toBeUndefined();
    expect(plan.filesToWrite["app-portal/deployment-manifest.json"]).toBeDefined();
  });

  it.each([
    ["previous", buildPreviousManagedAppPortalSkillForTest()],
    ["before WebJobs", readFileSync("src/features/generation/fixtures/managed-app-portal-skill-before-webjobs.md", "utf8")],
  ])("upgrades the %s portal-generated skill during preparation", (_version, previousSkill) => {
    const plan = planPublishingBundle({
      appName: "Campus Dashboard",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-dashboard",
      runtime: IMPORTED_NEXT_RUNTIME,
      files: {
        "package.json": JSON.stringify({
          scripts: { build: "next build", start: "next start" },
          dependencies: { next: "15.5.15" },
          engines: { node: ">=24" },
        }),
        ".codex/skills/cu-app-portal/SKILL.md": previousSkill,
      },
    });

    expect(plan.filesToWrite[".codex/skills/cu-app-portal/SKILL.md"]).toBe(
      buildManagedAppPortalSkill(),
    );
  });

  it("adds Express publishing files and only fills missing node engine defaults", () => {
    const plan = planPublishingBundle({
      appName: "H2D Dashboard",
      repositoryOwner: "cu-app-portal-repos",
      repositoryName: "h2d-dashboard",
      runtime: IMPORTED_EXPRESS_RUNTIME,
      files: {
        "package.json": JSON.stringify(
          {
            name: "bambu-dashboard",
            scripts: { start: "node server.js" },
            dependencies: {
              express: "^5.2.1",
              mqtt: "^5.15.0",
              ws: "^8.19.0",
            },
          },
          null,
          2,
        ),
      },
    });

    expect(JSON.parse(plan.filesToWrite["package.json"])).toMatchObject({
      scripts: { start: "node server.js" },
      engines: { node: ">=24" },
    });

    const workflow =
      plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"];
    expect(workflow).toContain("Setup Node.js");
    expect(workflow).toContain("npm ci");
    expect(workflow).not.toContain("npm run build");
    expect(workflow).toContain("package: .");

    const manifest = JSON.parse(
      plan.filesToWrite["app-portal/deployment-manifest.json"],
    );
    expect(manifest).toMatchObject({
      templateSlug: "imported-web-app",
      runtime: {
        family: "node",
        framework: "express",
        azureRuntimeStack: "NODE|24-lts",
        startupCommand: "npm start",
      },
      defaults: {
        githubRepository: "h2d-dashboard",
      },
    });
    expect(manifest.auth).toBeUndefined();
    expect(manifest.defaults.azure.shared.postgresServer).toBeUndefined();
    expect(manifest.applicationSettings).not.toContain("DATABASE_URL");
    expect(manifest.applicationSettings).not.toContain("AUTH_SECRET");
    expect(plan.filesToWrite["docs/publishing/azure-app-service.md"]).toContain(
      "Node.js 24 / Express",
    );
    expect(plan.filesToWrite[".codex/skills/cu-app-portal/SKILL.md"]).toContain(
      "CU Launch",
    );
    expect(plan.filesToWrite[".codex/skills/cu-app-portal/SKILL.md"]).toContain(
      "Add Existing App",
    );
    expect(
      plan.filesToWrite[".codex/skills/publish-to-azure/SKILL.md"],
    ).toContain("Use the `cu-app-portal` skill");
  });

  it("rejects existing target publishing files", () => {
    expect(() =>
      planPublishingBundle({
        appName: "Campus Dashboard",
        repositoryOwner: "cedarville-it",
        repositoryName: "campus-dashboard",
        runtime: IMPORTED_NEXT_RUNTIME,
        files: {
          "package.json": JSON.stringify({
            scripts: { build: "next build", start: "next start" },
            dependencies: { next: "15.5.15" },
          }),
          ".github/workflows/deploy-azure-app-service.yml": "name: Custom",
        },
      }),
    ).toThrow(".github/workflows/deploy-azure-app-service.yml already exists");
  });

  it("adds FastAPI publishing files without package.json rewrites", () => {
    const plan = planPublishingBundle({
      appName: "Reports API",
      repositoryOwner: "cedarville-it",
      repositoryName: "reports-api",
      runtime: FASTAPI_RUNTIME,
      files: {
        "requirements.txt":
          "fastapi==0.115.0\ngunicorn==23.0.0\nuvicorn[standard]==0.30.0\n",
        "main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
      },
    });

    expect(plan.filesToWrite["package.json"]).toBeUndefined();
    expect(
      plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"],
    ).toContain("Setup Python");
    expect(
      plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"],
    ).not.toContain(".python_packages/lib/site-packages");
    expect(
      plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"],
    ).not.toContain("pip install");
    const manifest = JSON.parse(
      plan.filesToWrite["app-portal/deployment-manifest.json"],
    );

    expect(manifest).toMatchObject({
      templateSlug: "imported-web-app",
      runtime: {
        family: "python",
        framework: "fastapi",
        azureRuntimeStack: "PYTHON|3.14",
      },
      defaults: {
        githubRepository: "reports-api",
      },
    });
    expect(manifest.defaults.appSettings).toBeUndefined();
    expect(manifest.applicationSettings).not.toContain("DATABASE_URL");
    expect(manifest.applicationSettings).not.toContain("AUTH_SECRET");
    expect(plan.filesToWrite["docs/publishing/azure-app-service.md"]).toContain(
      "Python 3.14 / FastAPI",
    );
    expect(plan.filesToWrite[".codex/skills/cu-app-portal/SKILL.md"]).toContain(
      "CU Launch",
    );
    expect(plan.filesToWrite[".codex/skills/cu-app-portal/SKILL.md"]).toContain(
      "Add Existing App",
    );
    expect(
      plan.filesToWrite[".codex/skills/publish-to-azure/SKILL.md"],
    ).toContain("Use the `cu-app-portal` skill");
  });

  it("adds http.server publishing files without package.json rewrites or Python dependency installs", () => {
    const plan = planPublishingBundle({
      appName: "Campus Static",
      repositoryOwner: "cedarville-it",
      repositoryName: "campus-static",
      runtime: HTTP_SERVER_RUNTIME,
      files: {
        "index.html": "<h1>Campus Static</h1>",
      },
    });

    expect(plan.filesToWrite["package.json"]).toBeUndefined();

    const workflow =
      plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"];
    expect(workflow).toContain("Setup Python");
    expect(workflow).not.toContain("requirements.txt");
    expect(workflow).not.toContain("pyproject.toml");
    expect(workflow).not.toContain(".python_packages");
    expect(workflow).not.toContain("gunicorn");
    expect(workflow).not.toContain("FastAPI");

    const wrapper = plan.filesToWrite["app-portal/http_server_start.py"];
    expect(wrapper).toContain('os.environ.get("PORT", "8000")');
    expect(wrapper).toContain('"0.0.0.0"');
    expect(wrapper).toContain("parents[1]");
    expect(wrapper).toContain("SimpleHTTPRequestHandler");
    expect(wrapper).not.toContain("app-portal");

    const manifest = JSON.parse(
      plan.filesToWrite["app-portal/deployment-manifest.json"],
    );
    expect(manifest).toMatchObject({
      templateSlug: "imported-web-app",
      runtime: {
        family: "python",
        framework: "http-server",
        azureRuntimeStack: "PYTHON|3.14",
        startupCommand: "python app-portal/http_server_start.py",
      },
      defaults: {
        githubRepository: "campus-static",
      },
    });
    expect(manifest.auth).toBeUndefined();
    expect(manifest.defaults.azure).not.toHaveProperty("database");
    expect(manifest.defaults.azure.shared.postgresServer).toBeUndefined();
    expect(manifest.defaults.azure.perApp.databaseNamePattern).toBeUndefined();
    expect(manifest.defaults.appSettings).toBeUndefined();
    expect(manifest.applicationSettings).not.toContain("DATABASE_URL");
    expect(manifest.applicationSettings).not.toContain("AUTH_SECRET");
    expect(plan.filesToWrite["docs/publishing/azure-app-service.md"]).toContain(
      "Python 3.14 / http.server",
    );
    expect(plan.filesToWrite[".codex/skills/cu-app-portal/SKILL.md"]).toContain(
      "CU Launch",
    );
    expect(plan.filesToWrite[".codex/skills/cu-app-portal/SKILL.md"]).toContain(
      "Add Existing App",
    );
    expect(
      plan.filesToWrite[".codex/skills/publish-to-azure/SKILL.md"],
    ).toContain("Use the `cu-app-portal` skill");
  });

  it("leaves project pyproject dependencies for Azure build automation", () => {
    const plan = planPublishingBundle({
      appName: "Reports API",
      repositoryOwner: "cedarville-it",
      repositoryName: "reports-api",
      runtime: FASTAPI_RUNTIME,
      files: {
        "pyproject.toml": [
          "[project]",
          "dependencies = [",
          '  "fastapi==0.115.0",',
          '  "gunicorn==23.0.0",',
          '  "uvicorn[standard]==0.30.0",',
          "]",
          "",
        ].join("\n"),
        "main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
      },
    });

    const workflow =
      plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"];

    expect(plan.filesToWrite["package.json"]).toBeUndefined();
    expect(plan.filesToWrite["pyproject.toml"]).toBeUndefined();
    expect(workflow).not.toContain("tomllib");
    expect(workflow).not.toContain("pip install");
  });

  it("leaves Poetry dependencies for Azure build automation", () => {
    const plan = planPublishingBundle({
      appName: "Reports API",
      repositoryOwner: "cedarville-it",
      repositoryName: "reports-api",
      runtime: FASTAPI_RUNTIME,
      files: {
        "pyproject.toml": [
          "[tool.poetry.dependencies]",
          'python = "^3.14"',
          'fastapi = "^0.115.0"',
          'gunicorn = "^23.0.0"',
          'uvicorn = { version = "^0.30.0", extras = ["standard"] }',
          "",
        ].join("\n"),
        "main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
      },
    });

    const workflow =
      plan.filesToWrite[".github/workflows/deploy-azure-app-service.yml"];

    expect(plan.filesToWrite["pyproject.toml"]).toBeUndefined();
    expect(workflow).not.toContain("poetry_dependencies");
    expect(workflow).not.toContain("pip install");
  });
});
