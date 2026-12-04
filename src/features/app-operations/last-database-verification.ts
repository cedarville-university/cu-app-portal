import { z } from "zod/v3";
import { prisma } from "@/lib/db";
const status = z.enum(["PASSED", "FAILED", "UNKNOWN", "NOT_REQUESTED", "MIGRATION_REQUIRED", "WRITE_DENIED", "NOT_CONFIGURED"]);
const safeObservation = z.object({ outcome: z.string().max(30), mode: z.enum(["CONNECTIVITY", "SYNTHETIC_PERSISTENCE"]), observedAt: z.string().datetime(),
  connectivity: status, write: status, independentRead: status, cleanup: status, applicationWorkflows: z.literal("UNVERIFIED") });
export type LastDatabaseVerification = z.infer<typeof safeObservation> & { historical: true; appliesToCurrentDeployment: false; recordedDeploymentIdentity: string | null };
// Called only after normal get_app authorization; tokens/digests/actor IDs never leave this query.
export async function lastDatabaseVerification(appId: string): Promise<LastDatabaseVerification | null> {
  const row = await prisma.appDatabaseVerification.findFirst({ where: { appRequestId: appId, phase: "FINISHED" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { safeResult: true, deploymentIdentity: true } });
  const parsed = safeObservation.safeParse(row?.safeResult);
  return parsed.success ? { ...parsed.data, historical: true, appliesToCurrentDeployment: false, recordedDeploymentIdentity: row!.deploymentIdentity } : null;
}
