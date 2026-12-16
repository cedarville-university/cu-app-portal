import { publishedUrl } from "@/features/app-requests/published-url";
import { prisma } from "@/lib/db";

export type PublicAppListItem = {
  id: string;
  name: string;
  description: string | null;
  url: string | null;
  ownerName: string;
  ownerEmail: string;
};

function getSubmittedDescription(submittedConfig: unknown): string | null {
  if (
    !submittedConfig ||
    typeof submittedConfig !== "object" ||
    Array.isArray(submittedConfig)
  ) {
    return null;
  }

  const description = (submittedConfig as Record<string, unknown>).description;

  if (typeof description !== "string") {
    return null;
  }

  const trimmed = description.trim();

  return trimmed.length ? trimmed : null;
}

export async function listPublicApps(): Promise<PublicAppListItem[]> {
  const appRequests = await prisma.appRequest.findMany({
    where: { isPubliclyListed: true, publishStatus: { not: "DELETED" } },
    orderBy: { appName: "asc" },
    select: {
      id: true,
      appName: true,
      submittedConfig: true,
      publishStatus: true, publishedAt: true, lastPublishedAt: true,
      publishUrl: true,
      primaryPublishUrl: true,
      user: { select: { displayName: true, email: true } },
    },
  });

  return appRequests.map((appRequest) => ({
    id: appRequest.id,
    name: appRequest.appName,
    description: getSubmittedDescription(appRequest.submittedConfig),
    url: publishedUrl(appRequest),
    ownerName: appRequest.user.displayName,
    ownerEmail: appRequest.user.email,
  }));
}
