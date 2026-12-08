import NextAuth from "next-auth";
import { cache } from "react";
import { authConfig } from "./config";
import { isE2EAuthBypassEnabled } from "./e2e-bypass";
import { checkPortalAccess } from "@/features/portal-access/service";
const { auth, signIn, signOut } = NextAuth(authConfig);
// React cache is scoped to one server request, never a previous authorization.
export const getPortalSessionState = cache(async () => {
  const session = await auth();
  if (isE2EAuthBypassEnabled() || !session?.user)
    return { session, denial: null };
  const { entraOid, email, id } = session.user;
  if (!id || !entraOid || !email)
    return { session: null, denial: "denied" as const };
  const decision = await checkPortalAccess({ entraOid, email });
  return decision.allowed
    ? { session, denial: null }
    : {
        session: null,
        denial:
          decision.reason === "unavailable"
            ? ("unavailable" as const)
            : ("denied" as const),
      };
});
export const getServerSession = cache(
  async () => (await getPortalSessionState()).session,
);
export { signIn, signOut };
