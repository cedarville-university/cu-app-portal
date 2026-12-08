"use server";
import { z } from "zod/v3";
import { revalidatePath } from "next/cache";
import { requireAdminUserId } from "@/features/admin/roles";
import { recordAuditEvent } from "@/lib/audit";
import { AccessManagementError, PortalAccessError } from "./policy";
import { applyPortalAccessChange, type AccessChange } from "./management";
export type AccessFormState = { error?: string; message?: string };
export async function managePortalAccessAction(
  _previous: AccessFormState,
  form: FormData,
): Promise<AccessFormState> {
  try {
    const actorUserId = await requireAdminUserId();
    const intent = String(form.get("intent") ?? "");
    let change: AccessChange;
    if (intent === "enable" || intent === "pause") {
      if (form.get("confirm") !== "yes")
        return { error: "Please confirm this access change." };
      change = { type: intent };
    } else if (intent === "add-user") {
      const email = String(form.get("email") ?? "")
        .trim()
        .toLowerCase();
      if (!/^[^@\s]+@cedarville\.edu$/.test(email))
        return { error: "Enter a Cedarville email address." };
      change = { type: intent, email };
    } else if (intent === "remove-user") {
      const entraOid = String(form.get("entraOid") ?? "")
        .trim()
        .toLowerCase();
      if (!entraOid || entraOid.length > 100)
        return { error: "Choose a valid allowed user." };
      change = { type: intent, entraOid };
    } else if (intent === "add-group" || intent === "remove-group") {
      const parsed = z.string().uuid().safeParse(form.get("groupId"));
      if (!parsed.success) return { error: "Choose a valid Entra group." };
      change = { type: intent, groupId: parsed.data.toLowerCase() };
    } else return { error: "Choose an access action." };
    const result = await applyPortalAccessChange(actorUserId, change);
    await recordAuditEvent(result.event, { actorUserId, ...result.details });
    revalidatePath("/admin/access");
    revalidatePath("/admin/users");
    return { message: result.message };
  } catch (error) {
    return {
      error:
        error instanceof AccessManagementError ||
        error instanceof PortalAccessError
          ? error.message
          : "The access change could not be saved. Please try again.",
    };
  }
}
