"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod/v3";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { APP_NAME_CONFLICT_MESSAGE, isAppNameAvailable } from "@/features/app-requests/app-name";
import { prisma } from "@/lib/db";

export type RenameAppState = { error: string | null; savedName: string | null };

const displayName = z.string().trim().min(1, "Enter a name.").max(100, "Use 100 characters or fewer.")
  .regex(/[\p{L}\p{N}]/u, "Include at least one letter or number.")
  .refine(value => !/[\p{Cc}\u2028\u2029]/u.test(value), "Use a single line without control characters.");

class RenameError extends Error {}

export async function renameAppAction(
  appRequestId: string,
  _state: RenameAppState,
  formData: FormData,
): Promise<RenameAppState> {
  const parsed = displayName.safeParse(formData.get("appName"));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Enter a valid name.", savedName: null };
  const newName = parsed.data;

  try {
    const userId = await getCurrentUserIdOrNull();
    if (!userId) return { error: "Sign in again to change the app name.", savedName: null };

    await prisma.$transaction(async tx => {
      const isAdmin = Boolean(await tx.userRole.findFirst({ where: { userId, role: "ADMIN" }, select: { id: true } }));
      const app = await tx.appRequest.findFirst({
        where: isAdmin ? { id: appRequestId } : { id: appRequestId, userId },
        select: { id: true, appName: true },
      });
      if (!app) throw new RenameError("Only the app owner or an administrator can change its name.");
      if (app.appName === newName) return;
      if (!(await isAppNameAvailable(newName, tx, appRequestId))) throw new RenameError(APP_NAME_CONFLICT_MESSAGE);

      const updated = await tx.appRequest.updateMany({
        where: { id: appRequestId, appName: app.appName, ...(!isAdmin ? { userId } : {}) },
        data: { appName: newName, appNameKey: newName.toLowerCase() },
      });
      if (updated.count !== 1) throw new RenameError("The app name changed while you were saving. Refresh and try again.");
      // The name and its audit entry commit together; no provider or app code is changed.
      await tx.auditLog.create({ data: {
        event: "APP_DISPLAY_NAME_CHANGED",
        details: { requestId: appRequestId, actorUserId: userId, appName: newName, oldName: app.appName, newName },
      } });
    });

    for (const path of ["/", "/apps", "/apps/public", "/admin", "/admin/apps", `/admin/apps/${appRequestId}`, `/download/${appRequestId}`, `/onboarding/${appRequestId}`]) {
      revalidatePath(path);
    }
    return { error: null, savedName: newName };
  } catch (error) {
    const collision = error && typeof error === "object" && "code" in error && error.code === "P2002";
    return {
      error: collision ? APP_NAME_CONFLICT_MESSAGE : error instanceof RenameError ? error.message : "The app name could not be changed. Please try again.",
      savedName: null,
    };
  }
}
