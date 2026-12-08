import { redirect } from "next/navigation";
import { getPortalSessionState } from "@/auth/session";
import { isE2EAuthBypassEnabled } from "@/auth/e2e-bypass";
/** Layout checks protect page rendering; actions and APIs also check the session. */
export async function requirePortalPageAccess() {
  if (isE2EAuthBypassEnabled()) return;
  const { session, denial } = await getPortalSessionState();
  if (denial)
    redirect(
      denial === "unavailable"
        ? "/access-denied?reason=unavailable"
        : "/access-denied",
    );
  if (!session?.user) redirect("/login");
}
