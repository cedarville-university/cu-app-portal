import { describe, expect, it } from "vitest";
import { buildAppDirectorySettings, loadAppDirectoryConfig } from "./config";
const tenant = "11111111-1111-4111-8111-111111111111";
const audience = "22222222-2222-4222-8222-222222222222";
const env = { PORTAL_DIRECTORY_LOOKUP_ENABLED: "true", AZURE_PUBLISH_TENANT_ID: tenant, ENTRA_DIRECTORY_TENANT_ID:tenant,
  AZURE_PUBLISH_SUBSCRIPTION_ID: "33333333-3333-4333-8333-333333333333", AZURE_PUBLISH_RESOURCE_GROUP: "rg-apps",
  PORTAL_DIRECTORY_LOOKUP_AUDIENCE: audience, PORTAL_APP_URL: "https://launch.example.edu/" };
describe("managed app directory configuration", () => {
  it("stays disabled without the explicit switch", () => {
    expect(loadAppDirectoryConfig({})).toBeNull();
    expect(buildAppDirectorySettings("app-1", true, {})).toEqual({});
  });
  it("builds a fixed portal destination only for Entra apps", () => {
    expect(loadAppDirectoryConfig(env)).toMatchObject({ tenantId: tenant, audience, issuer: `https://login.microsoftonline.com/${tenant}/v2.0` });
    expect(buildAppDirectorySettings("app-1", true, env)).toEqual({
      CU_LAUNCH_DIRECTORY_URL: "https://launch.example.edu/api/managed-apps/app-1/directory", CU_LAUNCH_DIRECTORY_AUDIENCE: audience,
    });
    expect(buildAppDirectorySettings("app-1", false, env)).toEqual({});
    expect(() => buildAppDirectorySettings("../foreign?x", true, env)).toThrow();
  });
  it.each(["00000003-0000-0000-c000-000000000000", "00000002-0000-0000-c000-000000000000", "api://lookup", "https://graph.microsoft.com", ""])("rejects non-dedicated audience %s", value => {
    expect(() => loadAppDirectoryConfig({ ...env, PORTAL_DIRECTORY_LOOKUP_AUDIENCE: value })).toThrow();
  });
  it.each(["AZURE_PUBLISH_ENTRA_CLIENT_ID", "AUTH_MICROSOFT_ENTRA_ID_ID", "PORTAL_MCP_ENTRA_AUDIENCE"])("rejects reuse of %s", key => {
    expect(() => loadAppDirectoryConfig({ ...env, [key]: audience })).toThrow();
  });
  it.each(["http://launch.example.edu", "https://launch.example.edu/path", "https://user:pass@launch.example.edu", "https://launch.example.edu/?x=1"])("rejects unsafe portal origins %s", value => {
    expect(() => loadAppDirectoryConfig({ ...env, PORTAL_APP_URL: value })).toThrow();
  });
  it.each([undefined,"44444444-4444-4444-8444-444444444444"])("rejects missing or foreign Graph directory tenant %s",value=>{
    expect(()=>loadAppDirectoryConfig({...env,ENTRA_DIRECTORY_TENANT_ID:value})).toThrow();
  });
});
