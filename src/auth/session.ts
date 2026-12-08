import NextAuth from "next-auth";
import { cache } from "react";
import { authConfig } from "./config";
import { isE2EAuthBypassEnabled } from "./e2e-bypass";
import { checkPortalAccess } from "@/features/portal-access/service";

const { auth, signIn, signOut } = NextAuth(authConfig);

// All protected pages, route handlers and actions use this boundary. React cache
// deduplicates only within a server request, never across requests or policy edits.
export const getServerSession = cache(async () => {
  const session = await auth();
  if (isE2EAuthBypassEnabled() || !session?.user) return session;
  const { entraOid, email, id } = session.user;
  if (!id || !entraOid || !email) return null;
  return (await checkPortalAccess({ entraOid, email })).allowed
    ? session
    : null;
});
export { signIn, signOut };
