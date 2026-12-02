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
    if (!userId) return { error: "Sign in again to create a share link." };
    const isAdmin = await userHasAdminRole(userId);
    const app = await prisma.appRequest.findFirst({
      where: isAdmin ? { id: appRequestId } : { id: appRequestId, userId },
      select: { ...launchTargetSelect, launchAlias: { select: { alias: true } } },
    });
    if (!app) return { error: "Only the app owner or an administrator can create its share link." };
    if (!getLaunchTarget(app)) return { error: "Publish this app to Azure before creating a share link." };
    if (app.launchAlias && app.launchAlias.alias !== alias) {
      return { error: "This app already has a share link. Its name stays the same to preserve existing links." };
    }
    const result = { error: null, alias, shareUrl: getLaunchShareUrl(alias) };
    if (app.launchAlias) return result;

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
    return result;
  } catch {
    return { error: "The share link could not be created. Please try again." };
  }
}
