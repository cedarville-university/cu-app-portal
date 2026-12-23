import type { NextAuthConfig } from "next-auth";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import { PortalAccessError } from "@/features/portal-access/policy";
import { isE2EAuthBypassEnabled } from "@/auth/e2e-bypass";
import { recordAuditEvent } from "@/lib/audit";
import { z } from "zod/v3";

const authEnvSchema = z.object({
  AUTH_MICROSOFT_ENTRA_ID_ID: z.string().min(1),
  AUTH_MICROSOFT_ENTRA_ID_SECRET: z.string().min(1),
  AUTH_MICROSOFT_ENTRA_ID_ISSUER: z.string().url(),
});

const SESSION_MAX_AGE_SECONDS = 24 * 60 * 60;
const ALLOWED_SIGN_IN_EMAIL_DOMAIN = "cedarville.edu";

function hasAllowedSignInEmailDomain(email: string) {
  return email
    .trim()
    .toLowerCase()
    .endsWith(`@${ALLOWED_SIGN_IN_EMAIL_DOMAIN}`);
}

export async function authConfig() {
  if (isE2EAuthBypassEnabled()) {
    return {
      session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
      jwt: { maxAge: SESSION_MAX_AGE_SECONDS },
      providers: [],
      callbacks: {
        async signIn() {
          return true;
        },
        async authorized() {
          return true;
        },
        async jwt({ token }) {
          return token;
        },
        async session({ session }) {
          return session;
        },
      },
    } satisfies NextAuthConfig;
  }

  const authEnv = authEnvSchema.parse(process.env);

  return {
    session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
    jwt: { maxAge: SESSION_MAX_AGE_SECONDS },
    pages: { signIn: "/login", error:"/login" },
    providers: [
      MicrosoftEntraID({
        clientId: authEnv.AUTH_MICROSOFT_ENTRA_ID_ID,
        clientSecret: authEnv.AUTH_MICROSOFT_ENTRA_ID_SECRET,
        issuer: authEnv.AUTH_MICROSOFT_ENTRA_ID_ISSUER,
      }),
    ],
    callbacks: {
      async signIn({ user, account, profile }) {
        if (
          typeof profile?.oid !== "string" ||
          typeof user.email !== "string" ||
          typeof user.name !== "string"
        ) {
          return false;
        }

        if (!hasAllowedSignInEmailDomain(user.email)) {
          return false;
        }

        const identity = {
          entraOid: profile.oid,
          email: user.email,
          displayName: user.name,
        };
        const { withPortalAdmission } = await import(
          "@/features/portal-access/transactions"
        );
        const lastLoginAt = new Date();
        let syncedUser;
        try {
          syncedUser = await withPortalAdmission(
            identity,
            async (tx) =>
              await tx.user.upsert({
                where: { entraOid: identity.entraOid },
                update: {
                  email: identity.email,
                  displayName: identity.displayName,
                  lastLoginAt,
                },
                create: {
                  entraOid: identity.entraOid,
                  email: identity.email,
                  displayName: identity.displayName,
                  lastLoginAt,
                },
              }),
          );
        } catch (error) {
          if (error instanceof PortalAccessError) {
            return error.reason === "unavailable"
              ? "/access-denied?reason=unavailable"
              : "/access-denied";
          }
          throw error;
        }

        user.id = syncedUser.id;

        const { ensureInitialAdminRole } = await import(
          "@/features/admin/roles"
        );

        await ensureInitialAdminRole({
          userId: syncedUser.id,
          email: syncedUser.email,
        });

        try {
          await recordAuditEvent("SIGN_IN", {
            provider: account?.provider ?? "microsoft-entra-id",
            entraOid: profile.oid,
          });
        } catch {
          // Audit is best-effort; auth should still succeed.
        }
        return true;
      },
      async authorized({ auth }) {
        return isE2EAuthBypassEnabled() || !!auth?.user;
      },
      async jwt({ token, profile, user, account }) {
        if (typeof profile?.oid === "string") {
          token.entraOid = profile.oid;
          // Only a provider callback can set this evidence. Never use the
          // local JWT issue time (it changes during session renewal).
          delete token.entraAuthTime;
          delete token.entraLoginId;
          if (account?.provider === "microsoft-entra-id" &&
              profile.iss === authEnv.AUTH_MICROSOFT_ENTRA_ID_ISSUER &&
              typeof profile.auth_time === "number" && Number.isSafeInteger(profile.auth_time)) {
            token.entraAuthTime = profile.auth_time;
            token.entraLoginId = crypto.randomUUID();
          }
        }

        if (typeof user?.id === "string") {
          token.userId = user.id;
          token.sub = user.id;
        }

        return token;
      },
      async session({ session, token }) {
        if (session.user && token.entraOid) {
          if (typeof token.userId === "string") {
            session.user.id = token.userId;
          }

          session.user.entraOid = token.entraOid;
          if (typeof token.entraAuthTime === "number" && typeof token.entraLoginId === "string") {
            session.user.entraAuthTime = token.entraAuthTime;
            session.user.entraLoginId = token.entraLoginId;
          }
        }
        return session;
      },
    },
  } satisfies NextAuthConfig;
}
