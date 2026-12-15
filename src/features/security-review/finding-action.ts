"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { userHasAdminRole } from "../app-requests/access";
import { getCurrentUserIdOrNull } from "../app-requests/current-user";
import { prisma } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";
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

  const repo = repository.toLowerCase();
  const fingerprint = createHash("sha256").update(JSON.stringify([ownerId, repo, findingKey])).digest("hex");
  const id = { appRequestId: requestId, fingerprint };
  if (reviewed) {
    await prisma.reviewedFinding.upsert({
      where: { appRequestId_fingerprint: id },
      create: { ...id, ownerId, repository: repo, findingKey, reviewedBy: actor },
      update: {},
    });
  } else {
    await prisma.reviewedFinding.deleteMany({ where: id });
  }
  await recordAuditEvent("SECURITY_FINDING_REVIEW_CHANGED", { requestId, actorUserId: actor, fingerprint, reviewed });
  revalidatePath(`/download/${requestId}`);
  return true;
}
