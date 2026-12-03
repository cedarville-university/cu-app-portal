"use server";

import { revalidatePath } from "next/cache";
import { userHasAdminRole } from "@/features/app-requests/access";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { prisma } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
import { getLaunchShareUrl, getLaunchTarget, launchTargetSelect, normalizeLaunchAlias } from "./links";

export type ClaimLaunchAliasState = { error: string | null; alias?: string; shareUrl?: string };

export async function claimLaunchAliasAction(
  appRequestId: string,
  _state: ClaimLaunchAliasState,
  formData: FormData,
): Promise<ClaimLaunchAliasState> {
  const value = formData.get("alias");
  const alias = typeof value === "string" ? normalizeLaunchAlias(value) : null;
  if (!alias) return { error: "Use 1–63 letters or numbers, with single hyphens between words." };

  try {
    const userId = await getCurrentUserIdOrNull();
    if (!userId) return { error: "Sign in again to save a share link." };
    const isAdmin = await userHasAdminRole(userId);
    const app = await prisma.appRequest.findFirst({
      where: isAdmin ? { id: appRequestId } : { id: appRequestId, userId },
      select: { ...launchTargetSelect, launchAlias: { select: { alias: true } } },
    });
    if (!app) return { error: "Only the app owner or an administrator can manage its share link." };
    if (!getLaunchTarget(app)) return { error: "Publish this app to Azure before creating a share link." };
    const result = { error: null, alias, shareUrl: getLaunchShareUrl(alias) };
    if (app.launchAlias?.alias === alias) return result;

    if (app.launchAlias) {
      const oldAlias = app.launchAlias.alias;
      const staleMessage = "The share link changed while you were editing. Refresh and try again.";
      if (formData.get("currentAlias") !== oldAlias) return { error: staleMessage };
      if (formData.get("confirmChange") !== "on") {
        return { error: "Confirm that you understand the old share link will stop working." };
      }
      try {
        // Replace the primary key in one statement: a collision leaves the old
        // alias intact, and the previous alias is neither kept nor reserved.
        const updated = await prisma.appLaunchAlias.updateMany({
          where: { appRequestId, alias: oldAlias, ...(!isAdmin ? { appRequest: { userId } } : {}) },
          data: { alias },
        });
        if (updated.count !== 1) return { error: staleMessage };
      } catch (error) {
        if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
        return { error: "That link name is already reserved. Choose another name." };
      }
      await recordAuditEvent("APP_LAUNCH_ALIAS_CHANGED", { requestId: appRequestId, oldAlias, newAlias: alias, actorUserId: userId });
      revalidatePath(`/download/${appRequestId}`);
      revalidatePath("/apps");
      return result;
    }

    if (formData.get("currentAlias")) return { error: "The share link changed while you were editing. Refresh and try again." };

    try {
      await prisma.appLaunchAlias.create({ data: { alias, appRequestId } });
    } catch (error) {
      if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error;
      // A simultaneous submission for this app may have completed first.
      const existing = await prisma.appLaunchAlias.findUnique({ where: { appRequestId }, select: { alias: true } });
      if (existing?.alias === alias) return result;
      return { error: existing
        ? "This app already has a share link. Refresh the page to see it."
        : "That link name is already reserved. Choose another name." };
    }

    await recordAuditEvent("APP_LAUNCH_ALIAS_CREATED", { requestId: appRequestId, alias, actorUserId: userId });
    revalidatePath(`/download/${appRequestId}`);
    revalidatePath("/apps");
    return result;
  } catch {
    return { error: "The share link could not be saved. Please try again." };
  }
}
