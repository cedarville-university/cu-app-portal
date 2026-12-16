"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { removeAppCollaboratorAction as removeAsAdmin } from "@/features/admin/actions";
import { canDeleteApp } from "@/features/app-requests/access";
import { resolveCurrentUserId } from "@/features/app-requests/current-user";
import { removeAppCollaboratorAction } from "./actions";
import { retryGitHubRemoval } from "./remove-collaborator";

function destination(id: string, admin: boolean, outcome: string) {
  const path = admin ? `/admin/apps/${id}?` : `/download/${id}?section=collaborators&`;
  return path + "removal=" + outcome;
}

export async function removeAndReport(id: string, target: string, admin: boolean) {
  const result = await (admin ? removeAsAdmin : removeAppCollaboratorAction)(id, target);
  redirect(destination(id, admin, result.removed ? result.github : "unchanged"));
}

export async function retryAndReport(id: string, grantId: string, admin: boolean) {
  const actor = await resolveCurrentUserId();
  if (!await canDeleteApp(actor, id)) throw new Error("App not found.");
  const result = await retryGitHubRemoval(id, grantId, actor);
  revalidatePath(`/download/${id}`);
  revalidatePath(`/admin/apps/${id}`);
  redirect(destination(id, admin, "retry-" + result));
}
