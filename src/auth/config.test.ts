import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const admissionMock = vi.hoisted(() => vi.fn());
vi.mock("@/features/portal-access/transactions", () => ({
  withPortalAdmission: admissionMock,
}));
const recordAuditEventMock = vi.hoisted(() => vi.fn());
const prismaUserUpsertMock = vi.hoisted(() => vi.fn());
const ensureInitialAdminRoleMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/audit", () => ({
  recordAuditEvent: recordAuditEventMock,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      upsert: prismaUserUpsertMock,
    },
  },
}));

vi.mock("@/features/admin/roles", () => ({
  ensureInitialAdminRole: ensureInitialAdminRoleMock,
}));

describe("authConfig", () => {
  beforeEach(() => {
    admissionMock
      .mockReset()
      .mockImplementation(async (_identity, callback) =>
        callback({ user: { upsert: prismaUserUpsertMock } }),
      );
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", "postgresql://localhost:5432/portal");
    vi.stubEnv("AUTH_SECRET", "test-secret");
    vi.stubEnv("AUTH_MICROSOFT_ENTRA_ID_ID", "client-id");
    vi.stubEnv("AUTH_MICROSOFT_ENTRA_ID_SECRET", "client-secret");
    vi.stubEnv(
      "AUTH_MICROSOFT_ENTRA_ID_ISSUER",
      "https://login.microsoftonline.com/tenant/v2.0",
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    recordAuditEventMock.mockReset();
    prismaUserUpsertMock.mockReset();
    ensureInitialAdminRoleMock.mockReset();
  });

  it("records authentication time only from the expected Entra callback", async () => {
    const config = await (await import("./config")).authConfig();
    const sign = (profile:object) => config.callbacks!.jwt!({
      token: {}, profile: {oid:"oid", ...profile}, account:{provider:"microsoft-entra-id"},
    } as never);
    const iss = process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER;
    expect(await sign({iss})).not.toHaveProperty("entraLoginId");
    expect(await sign({iss:"other",auth_time:12})).not.toHaveProperty("entraLoginId");
    const token = await sign({iss,auth_time:12});
    expect(token).toMatchObject({entraAuthTime:12,entraLoginId:expect.any(String)});
    const renewed = await config.callbacks!.jwt!({token,trigger:"update",session:{entraAuthTime:55}} as never);
    expect(renewed).toEqual(token);
    expect(renewed?.entraAuthTime).toBe(12);
  });

  it("rejects an ineligible first sign-in before creating a user", async () => {
    const { PortalAccessError } = await import(
      "@/features/portal-access/policy"
    );
    admissionMock.mockRejectedValueOnce(new PortalAccessError("denied"));
    const config = await (await import("./config")).authConfig();
    const result = await config.callbacks?.signIn?.({
      user: { email: "new@cedarville.edu", name: "New User" },
      profile: { oid: "new-oid" },
    } as never);
    expect(result).toBe("/access-denied");
    expect(prismaUserUpsertMock).not.toHaveBeenCalled();
    expect(ensureInitialAdminRoleMock).not.toHaveBeenCalled();
  });
  it("distinguishes unavailable membership verification from a denied sign-in", async () => {
    const { PortalAccessError } = await import(
      "@/features/portal-access/policy"
    );
    admissionMock.mockRejectedValueOnce(new PortalAccessError("unavailable"));
    const config = await (await import("./config")).authConfig();
    expect(
      await config.callbacks?.signIn?.({
        user: { email: "new@cedarville.edu", name: "New" },
        profile: { oid: "new-oid" },
      } as never),
    ).toBe("/access-denied?reason=unavailable");
    expect(prismaUserUpsertMock).not.toHaveBeenCalled();
  });
  it("uses jwt sessions and microsoft entra id provider", async () => {
    const { authConfig } = await import("./config");
    const config = await authConfig();
    const [provider] = config.providers;

    expect(config.session?.strategy).toBe("jwt");
    expect(config.providers).toHaveLength(1);
    expect(provider.id).toBe("microsoft-entra-id");
  });

  it("expires user sessions after 24 hours", async () => {
    const { authConfig } = await import("./config");
    const config = await authConfig();

    expect(config.session?.maxAge).toBe(24 * 60 * 60);
    expect(config.jwt?.maxAge).toBe(24 * 60 * 60);
  });

  it("can be imported without auth env variables", async () => {
    vi.unstubAllEnvs();
    vi.resetModules();

    await expect(import("./config")).resolves.toBeDefined();
  });

  it("leaves session user id undefined when token.userId is missing", async () => {
    const { authConfig } = await import("./config");
    const config = await authConfig();
    const session = await config.callbacks?.session?.({
      session: { user: {} },
      token: { entraOid: "entra-oid" },
    } as never);

    expect(session?.user?.id).toBeUndefined();
    expect(session?.user?.entraOid).toBe("entra-oid");
  });

  it("keeps sign-in successful when audit logging fails", async () => {
    prismaUserUpsertMock.mockResolvedValueOnce({
      id: "user-123",
      email: "staff@cedarville.edu",
    });
    recordAuditEventMock.mockRejectedValueOnce(new Error("audit sink down"));

    const { authConfig } = await import("./config");
    const config = await authConfig();

    await expect(
      config.callbacks?.signIn?.({
        user: { email: "staff@cedarville.edu", name: "Portal Staff" },
        account: { provider: "microsoft-entra-id" },
        profile: { oid: "entra-oid" },
      } as never),
    ).resolves.toBe(true);
  });

  it("fails sign-in when initial admin bootstrap fails", async () => {
    prismaUserUpsertMock.mockResolvedValueOnce({
      id: "user-123",
      email: "staff@cedarville.edu",
    });
    ensureInitialAdminRoleMock.mockRejectedValueOnce(
      new Error("role table unavailable"),
    );

    const { authConfig } = await import("./config");
    const config = await authConfig();

    await expect(
      config.callbacks?.signIn?.({
        user: { email: "staff@cedarville.edu", name: "Portal Staff" },
        account: { provider: "microsoft-entra-id" },
        profile: { oid: "entra-oid" },
      } as never),
    ).rejects.toThrow("role table unavailable");

    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("allows authorized requests in e2e bypass mode", async () => {
    vi.unstubAllEnvs();
    vi.stubEnv("E2E_AUTH_BYPASS", "true");

    const { authConfig } = await import("./config");
    const config = await authConfig();

    await expect(
      config.callbacks?.authorized?.({
        auth: null,
      } as never),
    ).resolves.toBe(true);
  });

  it("ignores e2e bypass mode in production", async () => {
    vi.stubEnv("E2E_AUTH_BYPASS", "true");
    vi.stubEnv("NODE_ENV", "production");

    const { authConfig } = await import("./config");
    const config = await authConfig();

    expect(config.providers).toHaveLength(1);
    await expect(
      config.callbacks?.authorized?.({
        auth: null,
      } as never),
    ).resolves.toBe(false);
  });

  it("rejects sign-in for emails outside the cedarville.edu domain", async () => {
    const { authConfig } = await import("./config");
    const config = await authConfig();

    await expect(
      config.callbacks?.signIn?.({
        user: { email: "outsider@gmail.com", name: "Outside User" },
        account: { provider: "microsoft-entra-id" },
        profile: { oid: "entra-oid" },
      } as never),
    ).resolves.toBe(false);

    await expect(
      config.callbacks?.signIn?.({
        user: { email: "attacker@notcedarville.edu", name: "Lookalike User" },
        account: { provider: "microsoft-entra-id" },
        profile: { oid: "entra-oid" },
      } as never),
    ).resolves.toBe(false);

    expect(prismaUserUpsertMock).not.toHaveBeenCalled();
    expect(recordAuditEventMock).not.toHaveBeenCalled();
  });

  it("accepts cedarville.edu emails regardless of case", async () => {
    prismaUserUpsertMock.mockResolvedValueOnce({
      id: "user-123",
      email: "staff@cedarville.edu",
    });

    const { authConfig } = await import("./config");
    const config = await authConfig();

    await expect(
      config.callbacks?.signIn?.({
        user: { email: "Staff@CEDARVILLE.EDU", name: "Portal Staff" },
        account: { provider: "microsoft-entra-id" },
        profile: { oid: "entra-oid" },
      } as never),
    ).resolves.toBe(true);
  });

  it("syncs authenticated users into the local database", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-27T14:00:00Z"));
    prismaUserUpsertMock.mockResolvedValueOnce({
      id: "user-123",
      email: "staff@cedarville.edu",
    });

    const { authConfig } = await import("./config");
    const config = await authConfig();
    const user = { email: "staff@cedarville.edu", name: "Portal Staff" };

    await expect(
      config.callbacks?.signIn?.({
        user,
        account: { provider: "microsoft-entra-id" },
        profile: { oid: "entra-oid" },
      } as never),
    ).resolves.toBe(true);

    expect(prismaUserUpsertMock).toHaveBeenCalledWith({
      where: { entraOid: "entra-oid" },
      update: {
        email: "staff@cedarville.edu",
        displayName: "Portal Staff",
        lastLoginAt: new Date("2026-10-27T14:00:00Z"),
      },
      create: {
        entraOid: "entra-oid",
        email: "staff@cedarville.edu",
        displayName: "Portal Staff",
        lastLoginAt: new Date("2026-10-27T14:00:00Z"),
      },
    });

    const { ensureInitialAdminRole } = await import("@/features/admin/roles");
    expect(ensureInitialAdminRole).toHaveBeenCalledWith({
      userId: "user-123",
      email: "staff@cedarville.edu",
    });

    vi.setSystemTime(new Date("2026-10-28T15:00:00Z"));
    prismaUserUpsertMock.mockResolvedValueOnce({
      id: "user-123",
      email: "staff@cedarville.edu",
    });
    await config.callbacks?.signIn?.({
      user,
      account: { provider: "microsoft-entra-id" },
      profile: { oid: "entra-oid" },
    } as never);
    expect(prismaUserUpsertMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          lastLoginAt: new Date("2026-10-28T15:00:00Z"),
        }),
      }),
    );
  });

  it("stores the local user id in the session token", async () => {
    const { authConfig } = await import("./config");
    const config = await authConfig();

    const token = await config.callbacks?.jwt?.({
      token: {},
      user: { id: "user-123" },
      profile: { oid: "entra-oid" },
    } as never);

    const session = await config.callbacks?.session?.({
      session: { user: {} },
      token,
    } as never);

    expect(token?.userId).toBe("user-123");
    expect(session?.user?.id).toBe("user-123");
    expect(session?.user?.entraOid).toBe("entra-oid");
  });
});
