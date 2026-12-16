import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { listPublicApps } from "./queries";

type PublicAppRow = Prisma.AppRequestGetPayload<{
  select: {
    id: true;
    appName: true;
    submittedConfig: true;
    publishStatus: true;
    publishUrl: true;
    primaryPublishUrl: true;
    user: { select: { displayName: true; email: true } };
  };
}>;
const findPublicApps = vi.hoisted(() =>
  vi.fn<(args: Prisma.AppRequestFindManyArgs) => Promise<PublicAppRow[]>>(),
);

vi.mock("@/lib/db", () => ({
  prisma: {
    appRequest: { findMany: findPublicApps },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("listPublicApps", () => {
  it("returns only publicly listed apps with name, description, and link", async () => {
    findPublicApps.mockResolvedValue([
      {
        id: "req-1",
        appName: "Campus Dashboard",
        submittedConfig: { description: "Live campus stats." },
        publishStatus: "SUCCEEDED",
        publishUrl: "https://dashboard.example.edu",
        primaryPublishUrl: "https://app-dashboard.azurewebsites.net",
        user: { displayName: "Ada Admin", email: "ada@cedarville.edu" },
      },
    ]);

    const apps = await listPublicApps();

    expect(prisma.appRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isPubliclyListed: true, publishStatus: { not: "DELETED" } },
      }),
    );
    expect(apps).toEqual([
      {
        id: "req-1",
        name: "Campus Dashboard",
        description: "Live campus stats.",
        url: "https://dashboard.example.edu",
        ownerName: "Ada Admin",
        ownerEmail: "ada@cedarville.edu",
      },
    ]);
  });

  it("falls back to the primary publish URL when no custom publish URL is set", async () => {
    findPublicApps.mockResolvedValue([
      {
        id: "req-2",
        appName: "Chapel Signup",
        submittedConfig: { description: "Sign up for chapel seats." },
        publishStatus: "SUCCEEDED",
        publishUrl: null,
        primaryPublishUrl: "https://app-chapel.azurewebsites.net",
        user: { displayName: "Taylor Reed", email: "taylor@cedarville.edu" },
      },
    ]);

    const apps = await listPublicApps();

    expect(apps[0].url).toBe("https://app-chapel.azurewebsites.net");
  });

  it("handles apps without a description or link", async () => {
    findPublicApps.mockResolvedValue([
      {
        id: "req-3",
        appName: "Intramural Scores",
        submittedConfig: null,
        publishStatus: "SUCCEEDED",
        publishUrl: null,
        primaryPublishUrl: null,
        user: { displayName: "Jordan Lee", email: "jordan@cedarville.edu" },
      },
      {
        id: "req-4",
        appName: "Lost and Found",
        submittedConfig: { description: "   " },
        publishStatus: "SUCCEEDED",
        publishUrl: null,
        primaryPublishUrl: null,
        user: { displayName: "Morgan Smith", email: "morgan@cedarville.edu" },
      },
    ]);

    const apps = await listPublicApps();

    expect(apps[0].description).toBeNull();
    expect(apps[0].url).toBeNull();
    expect(apps[1].description).toBeNull();
  });
});
