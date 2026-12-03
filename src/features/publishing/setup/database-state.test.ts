import { describe, expect, it } from "vitest";
import { getAddAppDatabaseEligibility, resolveAppDatabaseState } from "./database-state";

const app = {
  sourceOfTruth: "PORTAL_MANAGED_REPO" as const,
  template: { slug: "web-app" }, submittedConfig: { databaseProvider: "none" },
  repositoryStatus: "READY" as const, repositoryImport: null,
  publishStatus: "SUCCEEDED" as const, publishingSetupStatus: "READY" as const,
  azureDatabaseName: null as string | null,
  azurePostgresServer: "shared-postgres", azureResourceGroup: "rg-apps",
  publishingSetupCheckedAt: new Date("2026-12-01T12:00:00Z"),
};

describe("recorded database state and addition eligibility", () => {
  it("offers provisioning without claiming runtime connectivity", () => {
    expect(resolveAppDatabaseState(app)).toEqual({ provider: "none", provisioningStatus: "NOT_SELECTED",
      evidenceSource: "recorded_setup", checkedAt: "2026-12-01T12:00:00.000Z",
      addDatabase: { allowed: true, operation: "PROVISION", reason: null, nextAction: "add_app_database" } });
  });

  it("recognizes a ready database as a no-op even before first publish", () => {
    expect(resolveAppDatabaseState({ ...app, submittedConfig: { databaseProvider: "postgresql" },
      azureDatabaseName: "app_db", publishStatus: "NOT_STARTED" })).toMatchObject({
      provider: "postgresql", provisioningStatus: "READY", addDatabase: { allowed: true, operation: "NO_OP" } });
  });

  it("preserves legacy import defaults and permits resuming incomplete setup", () => {
    expect(resolveAppDatabaseState({ ...app, sourceOfTruth: "IMPORTED_REPOSITORY",
      submittedConfig: { importRuntime: { framework: "express" } },
      repositoryImport: { preparationStatus: "COMMITTED" }, publishingSetupStatus: "NEEDS_REPAIR" })).toMatchObject({
      provider: "postgresql", provisioningStatus: "NEEDS_REPAIR", addDatabase: { operation: "RESUME" } });
  });

  it.each([null, [], { databaseProvider: "mysql" }, { importFeatures: "bad" }])("fails closed on malformed or unsupported configuration %j", (submittedConfig) => {
    const record = { ...app, sourceOfTruth: "IMPORTED_REPOSITORY" as const, submittedConfig,
      repositoryImport: { preparationStatus: "COMMITTED" as const } };
    expect(resolveAppDatabaseState(record)).toMatchObject({ provisioningStatus: "UNKNOWN", addDatabase: { allowed: false } });
  });

  it.each([
    [{ repositoryStatus: "DELETED" }, "REPOSITORY_NOT_READY"],
    [{ publishStatus: "DEPLOYING" }, "PUBLISH_ACTIVE"],
    [{ publishStatus: "DELETED" }, "PUBLISH_UNAVAILABLE"],
    [{ publishingSetupStatus: "REPAIRING" }, "SETUP_IN_PROGRESS"],
    [{ sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig: { importRuntime: { framework: "http-server" } } }, "UNSUPPORTED_RUNTIME"],
    [{ sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig: { importRuntime: { framework: "fastapi" } }, repositoryImport: { preparationStatus: "PULL_REQUEST_OPENED" } }, "PREPARATION_NOT_COMMITTED"],
  ])("blocks %j with an actionable stable reason", (overrides, reason) => {
    expect(getAddAppDatabaseEligibility({ ...app, ...overrides } as Parameters<typeof getAddAppDatabaseEligibility>[0]))
      .toMatchObject({ allowed: false, operation: null, reason });
  });

  it("does not infer ready from a conflicting saved database selection", () => {
    expect(resolveAppDatabaseState({ ...app, azureDatabaseName: "unexpected" })).toMatchObject({
      provisioningStatus: "UNKNOWN", addDatabase: { allowed: false, reason: "CONFIGURATION_INVALID" } });
  });

  it("reports provisioning and unknown legacy evidence accurately", () => {
    expect(resolveAppDatabaseState({ ...app, submittedConfig: { databaseProvider: "postgresql" },
      publishingSetupStatus: "REPAIRING" })).toMatchObject({ provisioningStatus: "PROVISIONING" });
    expect(resolveAppDatabaseState({ ...app, submittedConfig: undefined })).toMatchObject({
      provider: "unknown", provisioningStatus: "UNKNOWN", evidenceSource: "unknown" });
  });

  it.each([
    { databaseProvider: null, importRuntime: { framework: "express" } },
    { databaseProvider: "postgresql", importRuntime: { framework: ["express"] } },
    { databaseProvider: "postgresql", importRuntime: { framework: "express" }, importFeatures: { databaseProvider: "none", entraLogin: true } },
    { databaseProvider: "postgresql", importRuntime: { framework: "express" }, importFeatures: { databaseProvider: null } },
    { databaseProvider: "postgresql", entraLogin: false, importRuntime: { framework: "fastapi" }, importFeatures: { databaseProvider: "postgresql", entraLogin: true } },
  ])("never advertises ready/no-op for malformed or conflicting imported choices %j", submittedConfig => {
    expect(resolveAppDatabaseState({ ...app, sourceOfTruth: "IMPORTED_REPOSITORY", submittedConfig,
      repositoryImport: { preparationStatus: "COMMITTED" }, azureDatabaseName: "app_db" })).toMatchObject({
      provisioningStatus: "UNKNOWN", addDatabase: { allowed: false, operation: null } });
  });

  it.each([
    { azureDatabaseName: null }, { azurePostgresServer: null }, { azureResourceGroup: null },
  ])("requires complete recorded resource identity before ready/no-op %j", missing => {
    expect(resolveAppDatabaseState({ ...app, submittedConfig: { databaseProvider: "postgresql" },
      azureDatabaseName: "app_db", ...missing })).toMatchObject({ provisioningStatus: "UNKNOWN",
      addDatabase: { allowed: true, operation: "RESUME" } });
  });
});
