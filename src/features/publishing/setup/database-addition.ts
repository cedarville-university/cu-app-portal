import type { Prisma, SourceOfTruth } from "@prisma/client";
import { PortalApiError } from "@/features/portal-api/errors";
import { getTemplateBySlug } from "@/features/templates/catalog";

// Produce a new configuration only; the caller must save it atomically with
// the publishing setup claim before invoking any provider mutations.
export function databaseAdditionConfig(app: {
  sourceOfTruth: SourceOfTruth;
  template: { slug: string };
  submittedConfig: Prisma.JsonValue;
}): { config: Prisma.InputJsonObject; alreadySelected: boolean } {
  const saved = app.submittedConfig;
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
    throw new PortalApiError("ACTION_REQUIRED", "The app configuration needs support review before adding a database.");
  }
  let defaultProvider: string;
  if (app.sourceOfTruth === "IMPORTED_REPOSITORY") {
    const runtime = saved.importRuntime;
    if (!runtime || typeof runtime !== "object" || Array.isArray(runtime) ||
      !["nextjs", "express", "fastapi"].includes(String(runtime.framework))) {
      throw new PortalApiError("ACTION_REQUIRED", "Prepare a supported Next.js, Express, or FastAPI server before adding a database.");
    }
    defaultProvider = "postgresql"; // Same legacy default as publishing.
  } else if (app.sourceOfTruth === "PORTAL_MANAGED_REPO") {
    const template = getTemplateBySlug(app.template.slug);
    if (!template || template.features.database.mode === "unsupported" ||
      !template.features.database.providerOptions.includes("postgresql")) {
      throw new PortalApiError("ACTION_REQUIRED", "This app template does not support a managed PostgreSQL database.");
    }
    defaultProvider = template.features.database.defaultProvider;
  } else {
    throw new PortalApiError("ACTION_REQUIRED", "A managed repository is required before adding a database.");
  }
  const importFeatures = saved.importFeatures;
  if (app.sourceOfTruth === "IMPORTED_REPOSITORY" && importFeatures !== undefined &&
    (!importFeatures || typeof importFeatures !== "object" || Array.isArray(importFeatures))) {
    throw new PortalApiError("ACTION_REQUIRED", "The imported app configuration needs support review before adding a database.");
  }
  return {
    alreadySelected: (saved.databaseProvider ?? defaultProvider) === "postgresql",
    config: {
      ...saved,
      databaseProvider: "postgresql",
      ...(app.sourceOfTruth === "IMPORTED_REPOSITORY" ? {
        importFeatures: {
          ...(importFeatures as Prisma.JsonObject | undefined),
          databaseProvider: "postgresql",
          // Mirror publishing's effective selection, including the legacy
          // default, rather than letting later preparation infer new defaults.
          entraLogin: typeof saved.entraLogin === "boolean" ? saved.entraLogin : true,
        },
      } : {}),
    },
  };
}
