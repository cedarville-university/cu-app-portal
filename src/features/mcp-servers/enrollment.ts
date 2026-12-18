import { maintenanceAvailableWhere } from "@/features/app-operations/state";
import { setTimeout as wait } from "node:timers/promises";
import { prisma } from "@/lib/db";
import { PortalApiError } from "@/features/portal-api/errors";
import { approvedClient, CEDARVILLE_TENANT, selfServiceEnabled, validCallback } from "./enrollment-policy";
import { createMcpIdentityStore } from "./identity-store";
import type { McpIdentityLease } from "./types";

export async function requestEnrollment(
  lease: McpIdentityLease,
  operation: "ASSIGN" | "REGISTER" | "REMOVE" | "SHARE" | "REVOKE",
  actor?: { userId: string; callback?: string },
) {
  approvedClient();
  const { appRequestId, tenantId, leaseToken } = lease.record;
  if (!leaseToken || tenantId !== CEDARVILLE_TENANT) throw new Error("Invalid enrollment binding.");
  const app = await prisma.appRequest.findFirst({
    where: { id: appRequestId, template: { slug: "mcp-server" }, sourceOfTruth: "PORTAL_MANAGED_REPO" },
    select: { userId: true },
  });
  if (
    !app ||
    ((operation === "SHARE" || operation === "REVOKE") && actor?.userId !== app.userId) ||
    (operation === "REGISTER" && (!actor || actor.userId !== app.userId || !validCallback(actor.callback)))
  )
    throw new PortalApiError("NOT_FOUND", "Server not found.");
  await lease.assertCurrent();
  const claimed = await prisma.appMcpConfiguration.updateMany({
    where: {
      appRequestId,
      leaseToken,
      leaseExpiresAt: { gt: new Date() },
      appRequest: { userId: app.userId, ...(actor ? maintenanceAvailableWhere() : {}) },
      ...(operation === "REGISTER" && actor ? { OR: [{ chatGptCallback: null }, { chatGptCallback: actor.callback }] } : {}),
    },
    data: {
      enrollmentRequest: leaseToken,
      enrollmentOwner: app.userId,
      enrollmentOperation: operation,
      enrollmentResult: null,
      ...(operation === "REGISTER" && actor ? { chatGptCallback: actor.callback } : {}),
    },
  });
  if (!claimed.count)
    throw new PortalApiError("CONFLICT", "This server already has a different ChatGPT connection.");
  const until = Date.now() + 45_000;
  while (Date.now() < until) {
    await wait(750);
    const result = await prisma.appMcpConfiguration.findFirst({
      where: { appRequestId, leaseToken, enrollmentRequest: leaseToken, appRequest: { userId: app.userId } },
      select: { enrollmentResult: true },
    });
    if (!result || result.enrollmentResult === "FAILED") break;
    if (result.enrollmentResult === "VERIFIED") {
      await lease.assertCurrent();
      return;
    }
  }
  throw new PortalApiError(
    "ACTION_REQUIRED",
    "CU Launch could not verify Entra enrollment. Retry the same connection after setup finishes.",
  );
}

export async function ownedMcpServer(appId: string, userId: string) {
  if (!selfServiceEnabled())
    throw new PortalApiError("ACTION_REQUIRED", "Self-service connection setup is disabled.");
  const app = await prisma.appRequest.findFirst({
    where: {
      ...maintenanceAvailableWhere(),
      id: appId,
      userId,
      template: { slug: "mcp-server" },
      sourceOfTruth: "PORTAL_MANAGED_REPO",
    },
    select: { publishStatus: true, publishingSetupStatus: true, mcpConfiguration: true },
  });
  if (!app) throw new PortalApiError("NOT_FOUND", "Server not found.");
  const record = app.mcpConfiguration;
  if (
    app.publishStatus !== "SUCCEEDED" ||
    app.publishingSetupStatus !== "READY" ||
    record?.setupStatus !== "READY" ||
    record.probeStatus !== "PASSED" ||
    record.tenantId !== CEDARVILLE_TENANT
  )
    throw new PortalApiError(
      "ACTION_REQUIRED",
      "Finish publishing and verifying the MCP server before connecting ChatGPT.",
    );
  return record;
}

export async function registerCallback(appId: string, userId: string, callback: string) {
  if (!validCallback(callback))
    throw new PortalApiError(
      "INVALID_INPUT",
      "Copy the exact ChatGPT callback URL without query parameters or sign-in codes.",
    );
  const record = await ownedMcpServer(appId, userId);
  const lease = await createMcpIdentityStore().claim(appId, record.endpointUrl, record.tenantId);
  try {
    await requestEnrollment(lease, "REGISTER", { userId, callback });
    return { appId, clientId: approvedClient(), callbackRegistered: true, clientVerification: "REQUIRED" };
  } finally {
    await lease.release();
  }
}
