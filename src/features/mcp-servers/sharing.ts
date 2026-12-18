import { prisma } from "@/lib/db";
import { maintenanceAvailableWhere } from "@/features/app-operations/state";
import { createMcpIdentityStore } from "./identity-store";
import { approvedClient, CEDARVILLE_TENANT, selfServiceEnabled } from "./enrollment-policy";
import { requestEnrollment } from "./enrollment";

export type ShareChange = { principalId: string } & (
  | { operation: "SHARE"; kind: "User" | "Group"; label: string }
  | { operation: "REVOKE" }
);

export async function sharingApp(appRequestId: string, actorId: string, operator = false) {
  approvedClient();
  if (!selfServiceEnabled() || !actorId) throw Error("Sharing unavailable");
  if (operator && !await prisma.userRole.findFirst({ where: { userId: actorId, role: "ADMIN" } }))
    throw Error("Administrator required");
  const app = await prisma.appRequest.findFirstOrThrow({
    where: {
      id: appRequestId, ...(!operator ? { userId: actorId } : {}),
      ...maintenanceAvailableWhere(), template: { slug: "mcp-server" },
      sourceOfTruth: "PORTAL_MANAGED_REPO", publishStatus: { not: "DELETED" },
    },
    select: { userId: true, user: { select: { entraOid: true } }, publishStatus: true,
      publishingSetupStatus: true, mcpConfiguration: true },
  });
  const record = app.mcpConfiguration;
  if (!record?.servicePrincipalId || record.tenantId !== CEDARVILLE_TENANT || record.setupStatus === "REMOVED")
    throw Error("Missing resource");
  return { app, record };
}

// Principal identities come from the portal directory, never from free-form display names.
export async function changeMcpAccess(appRequestId: string, actorId: string, change: ShareChange, operator = false) {
  const { record } = await sharingApp(appRequestId, actorId, operator);
  const { principalId, operation } = change;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(principalId)) throw Error("Invalid principal");
  const lease = await createMcpIdentityStore().claim(appRequestId, record.endpointUrl, record.tenantId);
  try {
    const { app, record: current } = await sharingApp(appRequestId, actorId, operator);
    if (current.leaseToken !== lease.record.leaseToken || current.servicePrincipalId !== record.servicePrincipalId ||
      principalId === app.user.entraOid?.toLowerCase()) throw Error("Invalid audience change");
    const request = current.leaseToken!;
    const where = { appRequestId_principalId: { appRequestId, principalId } };
    const existing = await prisma.mcpShare.findUnique({ where });
    if (change.operation === "SHARE") {
      if (app.publishStatus !== "SUCCEEDED" || app.publishingSetupStatus !== "READY" ||
        current.probeStatus !== "PASSED" || current.setupStatus !== "READY" ||
        existing?.state === "REVOKING" || (existing && existing.kind !== change.kind))
        throw Error("Access unavailable");
    } else if (!existing || existing.state === "REVOKED") return;
    await lease.assertCurrent();
    await prisma.$transaction(async tx => {
      if (change.operation === "SHARE") {
        const data = { request, state: "GRANTING", kind: change.kind, label: change.label };
        await tx.mcpShare.upsert({ where, create: { ...data, appRequestId, principalId },
          update: { ...data, ...(existing?.state === "REVOKED" ? { resourceGrant: null, clientGrant: null } : {}) } });
      } else {
        await tx.mcpShare.update({ where, data: { request, state: "REVOKING" } });
      }
      await tx.auditLog.create({ data: { event: "MCP_ACCESS_REQUESTED",
        details: { appRequestId, principalId, actorId, operation, request } } });
    });
    await requestEnrollment(lease, operation, { userId: app.userId });
  } finally {
    await lease.release();
  }
}
