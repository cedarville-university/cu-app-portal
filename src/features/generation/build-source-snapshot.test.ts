import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  AZURE_DEPLOY_WORKFLOW_PATH,
  enablePushTriggerForAzureWorkflow,
  supportsDispatchCorrelation,
} from "@/features/publishing/workflow-triggers";

vi.mock("@/features/templates/catalog", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/features/templates/catalog")>();

  return {
    ...actual,
    getTemplateBySlug: (templateSlug: string) => {
      if (templateSlug === "override-test") {
        return {
          id: "override-test",
          slug: "override-test",
          name: "Override Test",
          description: "Fixture template for override rendering tests.",
          decisionSummary: "Fixture only.",
          bestFor: ["Testing"],
          hostingTarget: "Azure App Service",
          appServiceRuntime: {
            family: "node",
            framework: "nextjs",
            displayName: "Next.js on Node 24",
            azureRuntimeStack: "NODE|24-lts",
            startupCommand: "npm start",
            workflowFileName: "deploy-azure-app-service.yml",
          },
          features: {
            database: {
              mode: "optional",
              providerOptions: ["postgresql"],
              defaultProvider: "none",
            },
            entraLogin: {
              mode: "optional",
              defaultEnabled: false,
            },
          },
          version: "1.0.0",
          status: "ACTIVE",
          fields: [],
        };
      }

      return actual.getTemplateBySlug(templateSlug);
    },
  };
});

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
});

async function loadBuildSourceSnapshot() {
  return (await import("./build-source-snapshot")).buildSourceSnapshot;
}

function executeGeneratedModule(
  source: string,
  modules: Record<string, unknown>,
) {
  const output = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const generatedModule = { exports: {} as Record<string, unknown> };
  const generatedRequire = (moduleName: string) => {
    if (!(moduleName in modules)) {
      throw new Error(`Unexpected generated module import: ${moduleName}`);
    }

    return modules[moduleName];
  };

  new Function("require", "module", "exports", output)(
    generatedRequire,
    generatedModule,
    generatedModule.exports,
  );

  return generatedModule.exports;
}

describe("buildSourceSnapshot", () => {
  it("generates a public custom login with server-side sign-in and safe return destinations", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "web-app", appName: 'Campus "Hub"', description: "Services",
      hostingTarget: "Azure App Service", databaseProvider: "none", entraLogin: true,
    });
    expect(files["src/auth.ts"]).toContain('signIn: "/login"');
    const { getLoginRedirect } = executeGeneratedModule(files["src/lib/login-redirect.ts"]!, {}) as {
      getLoginRedirect: (value: string | undefined, baseUrl: string) => string;
    };
    for (const input of [undefined, "https://evil.test/", "//evil.test/", "/\\evil.test/", "/login", "/login?callbackUrl=/", "/api/auth/signin", "javascript:alert(1)"]) {
      expect(getLoginRedirect(input, "https://campus.example")).toBe("/");
    }
    expect(getLoginRedirect("/records?view=mine", "https://campus.example")).toBe("/records?view=mine");
    expect(getLoginRedirect("https://campus.example/records", "https://campus.example")).toBe("/records");
    const proxy = executeGeneratedModule(files["src/proxy.ts"]!, { "@/auth": { auth: () => undefined } });
    const config = proxy.config as { matcher: string[] };
    expect(unstable_doesMiddlewareMatch({ config, url: "https://campus.example/login" })).toBe(false);
    for (const path of ["/", "/login/private", "/login-help", "/api/private"]) {
      expect(unstable_doesMiddlewareMatch({ config, url: `https://campus.example${path}` })).toBe(true);
    }

    class AuthError extends Error {}
    const redirectSignal = new Error("NEXT_REDIRECT");
    const signIn = vi.fn().mockRejectedValue(redirectSignal);
    const redirect = vi.fn((url: string) => { throw new Error(`redirect:${url}`); });
    type Element = { type: string; props: { children?: Element | Element[]; action?: () => Promise<void> } };
    const jsx = (type: string, props: Element["props"]) => ({ type, props });
    const { default: LoginPage } = executeGeneratedModule(files["src/app/login/page.tsx"]!, {
      "react/jsx-runtime": { jsx, jsxs: jsx }, "@/auth": { signIn },
      "next-auth": { AuthError }, "next/navigation": { redirect },
      "@/lib/login-redirect": { getLoginRedirect },
    }) as { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<Element> };
    function findForm(element: Element): Element | undefined {
      if (!element || typeof element !== "object") return undefined;
      if (element.type === "form") return element;
      const children = element.props?.children;
      return (Array.isArray(children) ? children : [children]).flatMap((child) => child ? [findForm(child)] : []).find(Boolean);
    }
    const page = await LoginPage({ searchParams: Promise.resolve({ callbackUrl: "/records" }) });
    const action = findForm(page)?.props.action;
    expect(action).toBeTypeOf("function");
    await expect(action!()).rejects.toBe(redirectSignal);
    expect(signIn).toHaveBeenCalledWith("microsoft-entra-id", { redirectTo: "/records" });
    signIn.mockRejectedValueOnce(new AuthError("provider failure"));
    await expect(action!()).rejects.toThrow("redirect:/login?error=signin");
    expect(files["src/app/login/page.tsx"]).not.toContain('action="/api/auth');
  });

  it("uses CU Launch in generated starter guidance", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "web-app",
      appName: "Campus Hub",
      description: "Student services portal",
      hostingTarget: "Azure App Service",
      databaseProvider: "none",
      entraLogin: false,
    });

    expect(files["src/app/page.tsx"]).toContain("CU Launch starter");
    expect(files["README.md"]).toContain("CU Launch");
  });

  it("keeps current web-app database and Entra files when both features are selected", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "web-app",
      appName: "Campus Hub",
      description: "Student services portal",
      hostingTarget: "Azure App Service",
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    expect(files["prisma/schema.prisma"]).toContain(
      'provider = "postgresql"',
    );
    expect(files["prisma/schema.prisma"]).toContain("model AppSetting");
    expect(
      files["prisma/migrations/00000000000000_init/migration.sql"],
    ).toContain('CREATE TABLE "AppSetting"');
    expect(files["src/app/api/auth/[...nextauth]/route.ts"]).toContain(
      "handlers",
    );
    expect(files["src/auth.ts"]).toContain("MicrosoftEntraID");
    expect(files["src/proxy.ts"]).toContain("export { auth as proxy }");
    expect(files["app-portal/deployment-manifest.json"]).toContain(
      "DATABASE_URL",
    );
    expect(files[".env.example"]).toContain("DATABASE_URL");
    expect(files[".env.example"]).toContain("AUTH_MICROSOFT_ENTRA_ID_ID");
    expect(files["package.json"]).toContain("prisma migrate deploy");
    expect(files["src/app/page.tsx"]).toContain(
      'await signIn("microsoft-entra-id")',
    );
    expect(files["src/app/page.tsx"]).toContain("getAppDataStatus");
    expect(files["src/lib/app-data.ts"]).toContain('import { db } from "@/lib/db"');
    expect(files["src/lib/db.ts"]).toContain("PrismaPg");
    expect(files["prisma.config.ts"]).toContain("process.env.DATABASE_URL");
  });

  it("denies anonymous generated-app requests and allows signed-in users", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "web-app",
      appName: "Campus Hub",
      description: "Student services portal",
      hostingTarget: "Azure App Service",
      databaseProvider: "none",
      entraLogin: true,
    });
    let capturedConfig:
      | {
          callbacks?: {
            authorized?: (input: {
              auth: { user?: { email?: string } } | null;
              request: Request;
            }) => boolean | Promise<boolean>;
          };
        }
      | undefined;
    const nextAuth = (config: typeof capturedConfig) => {
      capturedConfig = config;
      return {
        handlers: {},
        auth: () => undefined,
        signIn: () => undefined,
        signOut: () => undefined,
      };
    };

    executeGeneratedModule(files["src/auth.ts"]!, {
      "next-auth": { __esModule: true, default: nextAuth },
      "next-auth/providers/microsoft-entra-id": {
        __esModule: true,
        default: (options: unknown) => options,
      },
    });

    const authorize = capturedConfig?.callbacks?.authorized;
    expect(authorize).toBeTypeOf("function");
    expect(
      await authorize!({
        auth: null,
        request: new Request("https://campus-hub.example.test/"),
      }),
    ).toBe(false);
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    expect(
      await authorize!({
        auth: null,
        request: new Request("https://campus-hub.example.test/"),
      }),
    ).toBe(false);
    expect(
      await authorize!({
        auth: { user: { email: "person@cedarville.edu" } },
        request: new Request("https://campus-hub.example.test/"),
      }),
    ).toBe(true);
  });

  it("keeps the generated health check public while protecting app routes", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "web-app",
      appName: "Campus Hub",
      description: "Student services portal",
      hostingTarget: "Azure App Service",
      databaseProvider: "none",
      entraLogin: true,
    });
    const proxyModule = executeGeneratedModule(
      files["src/proxy.ts"]!,
      { "@/auth": { auth: () => undefined } },
    );
    const config = proxyModule.config as { matcher: string[] };

    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: "https://campus-hub.example.test/",
      }),
    ).toBe(true);
    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: "https://campus-hub.example.test/api/health",
      }),
    ).toBe(false);
    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: "https://campus-hub.example.test/api/healthcheck",
      }),
    ).toBe(true);
    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: "https://campus-hub.example.test/api/health/private",
      }),
    ).toBe(true);
    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: "https://campus-hub.example.test/api/auth/signin",
      }),
    ).toBe(false);
    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: "https://campus-hub.example.test/api/authorize",
      }),
    ).toBe(true);
    for (const protectedPath of [
      "/api/authentication",
      "/_next/staticity/secret",
      "/_next/imagery/secret",
      "/favicon.icomalicious",
    ]) {
      expect(
        unstable_doesMiddlewareMatch({
          config,
          url: `https://campus-hub.example.test${protectedPath}`,
        }),
      ).toBe(true);
    }
    for (const publicPath of [
      "/api/auth",
      "/_next/static/chunks/app.js",
      "/_next/image?url=%2Flogo.png&w=256&q=75",
      "/favicon.ico",
    ]) {
      expect(
        unstable_doesMiddlewareMatch({
          config,
          url: `https://campus-hub.example.test${publicPath}`,
        }),
      ).toBe(false);
    }
  });

  it("omits web-app database and auth files when features are disabled", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "web-app",
      appName: "Campus Hub",
      description: "Student services portal",
      hostingTarget: "Azure App Service",
      databaseProvider: "none",
      entraLogin: false,
    });

    expect(files["prisma/schema.prisma"]).toBeUndefined();
    expect(
      files["prisma/migrations/00000000000000_init/migration.sql"],
    ).toBeUndefined();
    expect(files["src/app/api/auth/[...nextauth]/route.ts"]).toBeUndefined();
    expect(files["src/auth.ts"]).toBeUndefined();
    expect(files["src/proxy.ts"]).toBeUndefined();
    expect(files["app-portal/deployment-manifest.json"]).not.toContain(
      "DATABASE_URL",
    );
    expect(files["app-portal/deployment-manifest.json"]).not.toContain(
      "AUTH_MICROSOFT_ENTRA_ID_ID",
    );
    expect(files[".env.example"]).not.toContain("DATABASE_URL");
    expect(files[".env.example"]).not.toContain("AUTH_");
    expect(files["package.json"]).not.toContain("prisma");
    expect(files["prisma.config.ts"]).toBeUndefined();
    expect(files["package.json"]).not.toContain("next-auth");
    expect(files["src/app/page.tsx"]).not.toContain("@/auth");
    expect(files["src/app/page.tsx"]).not.toContain("getAppDataStatus");
    expect(files["src/lib/app-data.ts"]).not.toContain("@prisma/client");
  });

  it("generates FastAPI source with PostgreSQL and Entra feature content", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "python-fastapi",
      appName: "Reports API",
      description: "Department reports",
      hostingTarget: "Azure App Service",
      databaseProvider: "postgresql",
      entraLogin: true,
    });

    expect(files["main.py"]).toContain("psycopg.connect");
    expect(files["main.py"]).toContain('@app.get("/api/data-status")');
    expect(files["main.py"]).toContain('@app.get("/auth/callback")');
    expect(files[".env.example"]).toContain("DATABASE_URL=");
    expect(files[".env.example"]).toContain("AUTH_MICROSOFT_ENTRA_ID_ID=");
    expect(files["requirements.txt"]).toContain("psycopg[binary]");
    expect(files["requirements.txt"]).toContain("authlib");
    expect(files["requirements.txt"]).toContain("itsdangerous");
    expect(files["package.json"]).toBeUndefined();
    expect(
      files[".github/workflows/deploy-azure-app-service.yml"],
    ).not.toContain(".python_packages");
    expect(
      files[".github/workflows/deploy-azure-app-service.yml"],
    ).not.toContain("pip install");
  });

  it.each(["web-app", "mcp-server", "python-fastapi"])(
    "generates valid %s deployment YAML before and after enabling push",
    async (templateSlug) => {
      const buildSourceSnapshot = await loadBuildSourceSnapshot();
      const files = await buildSourceSnapshot({
        templateSlug,
        appName: "Workflow test",
        description: "Verify generated Azure workflow",
        hostingTarget: "Azure App Service",
        databaseProvider: "none",
        entraLogin: templateSlug === "mcp-server",
      });
      const source = files[AZURE_DEPLOY_WORKFLOW_PATH];
      // Parse the rendered file so duplicate keys and broken step indentation fail.
      const workflow = parseYaml(source, { uniqueKeys: true });
      expect(workflow["run-name"]).toBe(
        "CU Launch ${{ inputs.cu_launch_attempt_id || github.sha }}",
      );
      expect(supportsDispatchCorrelation(source)).toBe(true);
      const deploy = workflow.jobs.deploy.steps.at(-1);
      expect(deploy).toMatchObject({
        name: expect.stringMatching(/^Deploy/),
        uses: "azure/webapps-deploy@v3",
        with: {
          "app-name": "${{ env.AZURE_WEBAPP_NAME }}",
          package: templateSlug === "python-fastapi" ? "." : "${{ env.DEPLOY_PACKAGE_PATH }}",
        },
      });
      expect(deploy.env?.AZURE_WEBAPP_NAME ?? workflow.env?.AZURE_WEBAPP_NAME)
        .toBe("${{ secrets.AZURE_WEBAPP_NAME }}");
      expect(deploy).not.toHaveProperty("run-name");

      const enabled = enablePushTriggerForAzureWorkflow(source, "main").content;
      const updated = parseYaml(enabled);
      expect(updated.on.push.branches).toEqual(["main"]);
      expect(supportsDispatchCorrelation(enabled)).toBe(true);
      expect(updated.jobs.deploy.steps).toEqual(workflow.jobs.deploy.steps);
    },
  );

  it("generates deployment workflows that retry the Azure OIDC readiness probe", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const [webAppFiles, fastApiFiles] = await Promise.all([
      buildSourceSnapshot({
        templateSlug: "web-app",
        appName: "Campus Dashboard",
        description: "Campus metrics",
        hostingTarget: "Azure App Service",
        databaseProvider: "none",
        entraLogin: false,
      }),
      buildSourceSnapshot({
        templateSlug: "python-fastapi",
        appName: "Reports API",
        description: "Department reports",
        hostingTarget: "Azure App Service",
        databaseProvider: "none",
        entraLogin: false,
      }),
    ]);

    for (const files of [webAppFiles, fastApiFiles]) {
      const workflow = files[".github/workflows/deploy-azure-app-service.yml"];

      expect(workflow).toContain("Azure login (attempt 1)");
      expect(workflow).toContain("Azure login (attempt 2)");
      expect(workflow).toContain("Azure login (attempt 3)");
      expect(workflow).toContain(
        "if: steps.azure_login_first.outcome == 'failure'",
      );
      expect(workflow).toContain("run: sleep 30");
      expect(workflow).toContain("run: sleep 60");
    }
  });

  it("generates recommended presets from the shared web app source", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "department-form-approval",
      appName: "Travel Approval",
      description: "Department travel requests",
      hostingTarget: "Azure App Service",
      databaseProvider: "postgresql",
      entraLogin: true,
    });
    const manifest = JSON.parse(files["app-portal/deployment-manifest.json"]);

    expect(files["package.json"]).toContain('"next"');
    expect(files["prisma/schema.prisma"]).toContain("model AppSetting");
    expect(files["src/auth.ts"]).toContain("MicrosoftEntraID");
    expect(files["src/app/page.tsx"]).toContain("Travel Approval");
    expect(manifest.templateSlug).toBe("department-form-approval");
    expect(manifest.runtime.framework).toBe("nextjs");
  });

  it("omits database and auth files for public information page presets", async () => {
    const buildSourceSnapshot = await loadBuildSourceSnapshot();
    const files = await buildSourceSnapshot({
      templateSlug: "public-information-page",
      appName: "Program Info",
      description: "Information page",
      hostingTarget: "Azure App Service",
      databaseProvider: "none",
      entraLogin: false,
    });
    const manifest = JSON.parse(files["app-portal/deployment-manifest.json"]);

    expect(files["package.json"]).toContain('"next"');
    expect(files["prisma/schema.prisma"]).toBeUndefined();
    expect(files["src/auth.ts"]).toBeUndefined();
    expect(files[".env.example"]).not.toContain("DATABASE_URL");
    expect(files[".env.example"]).not.toContain("AUTH_");
    expect(manifest.templateSlug).toBe("public-information-page");
    expect(manifest.applicationSettings).toEqual(["NODE_ENV"]);
  });

  it("does not render entry files whose output paths are generated overrides", async () => {
    const templateRoot = path.join(process.cwd(), "templates", "override-test");
    await rm(templateRoot, { recursive: true, force: true });

    try {
      await mkdir(path.join(templateRoot, "files"), { recursive: true });
      await writeFile(
        path.join(templateRoot, "template.json"),
        JSON.stringify(
          {
            slug: "override-test",
            version: "1.0.0",
            entryFiles: ["README.md.template", "plain.txt.template"],
            generatedFiles: [],
            generatedOverrides: ["README.md"],
          },
          null,
          2,
        ),
      );
      await writeFile(
        path.join(templateRoot, "files", "plain.txt.template"),
        "Rendered {{APP_NAME}}",
      );
      const buildSourceSnapshot = await loadBuildSourceSnapshot();

      const files = await buildSourceSnapshot({
        templateSlug: "override-test",
        appName: "Campus Hub",
        description: "Student services portal",
        hostingTarget: "Azure App Service",
        databaseProvider: "none",
        entraLogin: false,
      });

      expect(files["plain.txt"]).toBe("Rendered Campus Hub");
      expect(files["README.md"]).toContain("# Campus Hub");
    } finally {
      await rm(templateRoot, { recursive: true, force: true });
    }
  });
});
