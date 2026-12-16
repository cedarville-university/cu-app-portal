import { prisma } from "@/lib/db";
import { probeMcpDeployment } from "./deployment-probe";

export type McpProbeEvidence = { endpointUrl: string; tenantId: string; checkedAt: Date };

export class McpProbeFailure extends Error {
  constructor(readonly evidence: McpProbeEvidence, cause: unknown) {
    super("The MCP deployment did not pass its identity and health checks.", { cause });
  }
}

// A probe measures the configured endpoint. Only the transaction completing
// the exact publish attempt may attach this evidence to an app.
export async function verifyMcpEndpoint(
  record: { endpointUrl: string; tenantId: string },
  publishUrl: string,
  options?: Parameters<typeof probeMcpDeployment>[1],
) {
  const { endpointUrl, tenantId } = record;
  if (new URL(endpointUrl).origin !== new URL(publishUrl).origin) throw new Error("MCP publish URL differs from its resource identity.");
  try {
    const { checkedAt } = await probeMcpDeployment(record, options);
    return {
      verifiedAt: checkedAt,
      mcpProbe: { endpointUrl, tenantId, checkedAt },
      warningSummary: "MCP deployment checks passed. Authenticated host connection and tool verification are still required.",
    };
  } catch (error) {
    throw new McpProbeFailure({ endpointUrl, tenantId, checkedAt: new Date() }, error);
  }
}

export async function verifyMcpDeployment(appId: string, publishUrl: string) {
  const record = await prisma.appMcpConfiguration.findUniqueOrThrow({ where: { appRequestId: appId } });
  return verifyMcpEndpoint(record, publishUrl);
}
