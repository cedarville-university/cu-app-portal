import type { CreateAppRequestInput } from "@/features/app-requests/types";
import { getTemplateBySlug } from "@/features/templates/catalog";
import type { AppServiceRuntime } from "@/features/templates/types";
import { PORTAL_SKILL_PATH } from "./portal-skill";

export type DeploymentManifestInput = Omit<
  CreateAppRequestInput,
  "hostingTarget"
> & {
  hostingTarget: "Azure App Service";
};

export type DeploymentManifest = {
  diagnostics?: { database: { protocol: "v1"; path: "/api/cu-launch/diagnostics/database"; syntheticPersistence: boolean } };
  schemaVersion: "1.0.0" | "1.1.0";
  applicationKind?: "mcp-server";
  mcp?: { endpointPath: "/api/mcp"; transport: "streamable-http" };
  templateSlug: string;
  runtime: {
    family: AppServiceRuntime["family"];
    framework: AppServiceRuntime["framework"];
    displayName: string;
    azureRuntimeStack: string;
    startupCommand: string;
  };
  auth?: {
    provider: "microsoft-entra-id";
    callbackPath?: AuthCallbackPath;
    mode?: "entra-mcp";
  };
  hosting: {
    provider: "azure";
    service: "app-service";
  };
  deployment: {
    method: "github-actions";
  };
  defaults: {
    githubRepository: string;
    azure: {
      resourceModel: "shared-portal-managed";
      runtimeStack: string;
      startupCommand: string;
      shared: {
        resourceGroup: string;
        appServicePlan: string;
        postgresServer?: string;
      };
      perApp: {
        webAppNamePattern: string;
        databaseNamePattern?: string;
        federatedCredentialNamePattern: string;
        managedIdentityNamePattern: string;
      };
      database?: {
        provider: "postgresql";
        adminUser: string;
        sslMode: "require";
      };
    };
  };
  environments: {
    development: {
      databaseUrl?: string;
    };
    production: {
      databaseUrlAppSetting?: "DATABASE_URL";
      authUrlAppSetting?: "AUTH_URL";
      nextauthUrlAppSetting?: "NEXTAUTH_URL";
    };
  };
  applicationSettings: string[];
  automation: {
    skillPath: typeof PORTAL_SKILL_PATH;
  };
};

export type DeploymentManifestOptions = {
  runtime?: AppServiceRuntime;
};

type AuthCallbackPath =
  | "/api/auth/callback/microsoft-entra-id"
  | "/auth/callback";

function authCallbackPathForRuntime(
  runtime: AppServiceRuntime,
): AuthCallbackPath {
  if (runtime.framework === "fastapi") {
    return "/auth/callback";
  }

  return "/api/auth/callback/microsoft-entra-id";
}

function toSlug(value: string) {
  const slug = value
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");

  return slug || "app";
}

function toDatabaseNameSegment(value: string) {
  return value.replaceAll("-", "_");
}

export function buildDeploymentManifest(
  input: DeploymentManifestInput,
  options: DeploymentManifestOptions = {},
): DeploymentManifest {
  const template = getTemplateBySlug(input.templateSlug);

  if (!template && !options.runtime) {
    throw new Error(`Template "${input.templateSlug}" not found.`);
  }

  const runtime = options.runtime ?? template!.appServiceRuntime;
  const appSlug = toSlug(input.appName);
  const databaseNameSegment = toDatabaseNameSegment(appSlug);
  const hasDatabase = input.databaseProvider === "postgresql";
  const hasProbe = hasDatabase && !options.runtime && ["nextjs", "fastapi"].includes(runtime.framework);
  const isMcp = template?.authenticationMode === "entra-mcp";
  const hasEntraLogin = input.entraLogin && !isMcp;
  const applicationSettings = ["NODE_ENV"];

  if (hasDatabase) {
    applicationSettings.push("DATABASE_URL");
  }
  if (hasProbe) applicationSettings.push("CU_LAUNCH_APP_ID");

  if (hasEntraLogin) {
    applicationSettings.push(
      "AUTH_URL",
      "NEXTAUTH_URL",
      "AUTH_SECRET",
      "AUTH_MICROSOFT_ENTRA_ID_ID",
      "AUTH_MICROSOFT_ENTRA_ID_SECRET",
      "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
    );
  }

  return {
    ...(hasProbe ? { diagnostics: { database: { protocol: "v1" as const, path: "/api/cu-launch/diagnostics/database" as const, syntheticPersistence: runtime.framework !== "fastapi" } } } : {}),
    schemaVersion: isMcp ? "1.1.0" : "1.0.0",
    ...(isMcp ? { applicationKind: "mcp-server" as const, mcp: { endpointPath: "/api/mcp" as const, transport: "streamable-http" as const }, auth: { provider: "microsoft-entra-id" as const, mode: "entra-mcp" as const } } : {}),
    templateSlug: input.templateSlug,
    runtime: {
      family: runtime.family,
      framework: runtime.framework,
      displayName: runtime.displayName,
      azureRuntimeStack: runtime.azureRuntimeStack,
      startupCommand: runtime.startupCommand,
    },
    ...(hasEntraLogin
      ? {
          auth: {
            provider: "microsoft-entra-id",
            callbackPath: authCallbackPathForRuntime(runtime),
          },
        }
      : {}),
    hosting: {
      provider: "azure",
      service: "app-service",
    },
    deployment: {
      method: "github-actions",
    },
    defaults: {
      githubRepository: appSlug,
      azure: {
        resourceModel: "shared-portal-managed",
        runtimeStack: runtime.azureRuntimeStack,
        startupCommand: runtime.startupCommand,
        shared: {
          resourceGroup: "rg-cu-apps-published",
          appServicePlan: "asp-cu-apps-published",
          ...(hasDatabase
            ? {
                postgresServer: "psql-cu-apps-published",
              }
            : {}),
        },
        perApp: {
          webAppNamePattern: `app-${appSlug}-<short-request-id>`,
          federatedCredentialNamePattern: `github-${appSlug}-<short-request-id>`,
          managedIdentityNamePattern: `id-${appSlug}-<short-request-id>`,
          ...(hasDatabase
            ? {
                databaseNamePattern: `db_${databaseNameSegment}_<short_request_id>`,
              }
            : {}),
        },
        ...(hasDatabase
          ? {
              database: {
                provider: "postgresql",
                adminUser: "portaladmin",
                sslMode: "require",
              },
            }
          : {}),
      },
    },
    environments: {
      development: {
        ...(hasDatabase
          ? {
              databaseUrl: `postgresql://portal:portal@localhost:5432/${appSlug}?schema=public`,
            }
          : {}),
      },
      production: {
        ...(hasDatabase
          ? {
              databaseUrlAppSetting: "DATABASE_URL",
            }
          : {}),
        ...(hasEntraLogin
          ? {
              authUrlAppSetting: "AUTH_URL",
              nextauthUrlAppSetting: "NEXTAUTH_URL",
            }
          : {}),
      },
    },
    applicationSettings: isMcp ? [...applicationSettings, "MCP_RESOURCE_URL", "MCP_ENTRA_TENANT_ID", "MCP_ENTRA_ISSUER", "MCP_ENTRA_AUDIENCE", "MCP_ENTRA_SCOPE", "MCP_ALLOWED_ORIGINS"] : applicationSettings,
    automation: {
      skillPath: PORTAL_SKILL_PATH,
    },
  };
}
