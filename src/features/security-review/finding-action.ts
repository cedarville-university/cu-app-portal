"use server";

import { revalidatePath } from "next/cache";
import { userHasAdminRole } from "../app-requests/access";
import { getCurrentUserIdOrNull } from "../app-requests/current-user";
import { prisma } from "@/lib/db";
import { saveFindingReview } from "./finding-store";
import { getAppSecurityData, securityReviewFields } from "./saved-data";
import { withDependencyReview } from "./owner-results";
import { filterFindings } from "./finding-keys";
import { hasSecurityFindings } from "./results";

export async function setFindingReviewed(requestId: string, ownerId: string, repository: string, findingKey: string, reviewed: boolean) {
  if (![requestId, ownerId, repository, findingKey].every(v => typeof v === "string" && v.length)
    || typeof reviewed !== "boolean") return false;
  const actor = await getCurrentUserIdOrNull();
  if (!actor || (ownerId !== actor && !await userHasAdminRole(actor))) return false;
  const app = await prisma.appRequest.findFirst({
    where: { id: requestId, userId: ownerId, repositoryUrl: repository },
    select: securityReviewFields,
  });
  if (!app) return false;
  const { savedReview, dependency } = await getAppSecurityData(app, "security");
  const review = withDependencyReview(savedReview, dependency);
  if (!review || !hasSecurityFindings(filterFindings(review.results, key => key === findingKey))) return false;

  await saveFindingReview({ requestId, ownerId, repository, findingKey, actor, reviewed });
  revalidatePath(`/download/${requestId}`);
  return true;
}
