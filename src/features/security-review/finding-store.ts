import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { recordAuditEvent } from "@/lib/audit";

// Callers authorize the actor and match the key against current saved evidence.
export async function saveFindingReview({ requestId, ownerId, repository, findingKey, actor, reviewed }: {
  requestId: string; ownerId: string; repository: string; findingKey: string; actor: string; reviewed: boolean;
}) {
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
}
