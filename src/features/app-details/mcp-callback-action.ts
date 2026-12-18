"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUserIdOrNull } from "@/features/app-requests/current-user";
import { ownedMcpServer, registerCallback } from "@/features/mcp-servers/enrollment";
import { toSafePortalApiError } from "@/features/portal-api/errors";
import { claimPortalRateLimit } from "@/features/portal-api/rate-limit";

export async function registerMcpCallbackAction(appId: string, _previous: string, form: FormData) {
  try {
    const userId = await getCurrentUserIdOrNull();
    if (!userId) return "Sign in to connect your server.";
    await claimPortalRateLimit(userId, "register_mcp_callback");
    if (form.get("intent") === "repair") {
      const record = await ownedMcpServer(appId, userId);
      if (!record.callbackManaged || !record.callbackRegisteredAt || !record.chatGptCallback)
        return "Register the callback from your ChatGPT connection first.";
      await registerCallback(appId, userId, record.chatGptCallback);
      revalidatePath("/download/" + appId);
      return "Entra access verified. Retry sign-in with your existing ChatGPT plugin.";
    }
    await registerCallback(appId, userId, String(form.get("callbackUrl") ?? ""));
    revalidatePath("/download/" + appId);
    return "Callback registered. Select Connect in ChatGPT.";
  } catch (error) {
    return toSafePortalApiError(error).message;
  }
}
