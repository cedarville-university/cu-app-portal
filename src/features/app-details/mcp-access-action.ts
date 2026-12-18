"use server";

import { revalidatePath } from "next/cache";
import { resolveCurrentUserId } from "@/features/app-requests/current-user";
import { getPortalDirectory } from "@/features/directory/runtime";
import { changeMcpAccess, sharingApp } from "@/features/mcp-servers/sharing";
import { claimPortalRateLimit } from "@/features/portal-api/rate-limit";

export type AccessResult = { message: string; groups?: { id: string; displayName: string }[] };

export async function mcpAccessAction(appId: string, _previous: AccessResult, form: FormData): Promise<AccessResult> {
  const actor = await resolveCurrentUserId();
  const intent = form.get("intent");
  await sharingApp(appId, actor);
  try {
    await claimPortalRateLimit(actor, intent === "search" || intent === "remove" ? "read" : "register_mcp_callback");
    if (intent === "search") {
      const groups = await getPortalDirectory().searchGroups(String(form.get("query") ?? ""));
      return { message: groups.length ? "Choose a security group." : "No groups found.", groups };
    }
    if (intent === "remove") {
      await changeMcpAccess(appId, actor, { operation: "REVOKE", principalId: String(form.get("id")) });
    } else if (intent === "user") {
      const email = String(form.get("email")).trim().toLowerCase();
      if (!/^[^@\s]+@cedarville\.edu$/.test(email)) return { message: "Enter a Cedarville email address." };
      const user = await getPortalDirectory().findEligibleUserByEmail(email);
      if (!user) return { message: "No eligible Cedarville account found." };
      await changeMcpAccess(appId, actor, { operation: "SHARE", principalId: user.entraOid, kind: "User", label: user.email });
    } else if (intent === "group") {
      const group = await getPortalDirectory().getSecurityGroup(String(form.get("group")));
      await changeMcpAccess(appId, actor, { operation: "SHARE", principalId: group.id, kind: "Group", label: group.displayName });
    } else return { message: "Choose a valid action." };
    return { message: intent === "remove" ? "Assignment removed. Existing tokens may work until they expire." :
      "Access verified. Share the plugin in ChatGPT and ask the recipient to connect." };
  } catch {
    return { message: "Could not verify this change. Check the person or security group and retry. Contact IT if the change stays pending." };
  } finally {
    if (intent !== "search") revalidatePath("/download/" + appId);
  }
}
