import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), check: vi.fn() }));
vi.mock("next-auth", () => ({
  default: () => ({ auth: mocks.auth, signIn: vi.fn(), signOut: vi.fn() }),
}));
vi.mock("react", () => ({ cache: (fn: unknown) => fn }));
vi.mock("./config", () => ({ authConfig: vi.fn() }));
vi.mock("@/features/portal-access/service", () => ({
  checkPortalAccess: mocks.check,
}));
import { getServerSession } from "./session";
const session = {
  user: { id: "user-1", entraOid: "oid-1", email: "user@cedarville.edu" },
};
beforeEach(() => {
  vi.unstubAllEnvs();
  mocks.auth.mockReset().mockResolvedValue(session);
  mocks.check.mockReset().mockResolvedValue({ allowed: true, reason: "user" });
});
describe("access-checked server sessions", () => {
  it("rechecks a still-valid website session on each request so revocation blocks protected actions", async () => {
    expect(await getServerSession()).toEqual(session);
    mocks.check.mockResolvedValue({ allowed: false, reason: "denied" });
    expect(await getServerSession()).toBeNull();
    expect(mocks.check).toHaveBeenCalledTimes(2);
  });
  it("fails closed during unavailable verification and for incomplete identity", async () => {
    mocks.check.mockResolvedValue({ allowed: false, reason: "unavailable" });
    expect(await getServerSession()).toBeNull();
    mocks.auth.mockResolvedValue({ user: { id: "user-1" } });
    expect(await getServerSession()).toBeNull();
  });
  it("preserves the nonproduction E2E bypass only", async () => {
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    mocks.check.mockResolvedValue({ allowed: false });
    expect(await getServerSession()).toEqual(session);
    vi.stubEnv("NODE_ENV", "production");
    expect(await getServerSession()).toBeNull();
  });
});
