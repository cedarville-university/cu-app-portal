// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { createMicrosoftGraphClient } from "./graph-client";
import { resolvePublishTargetNames } from "./naming";

vi.mock("@/lib/db", async () => {
  const { PrismaClient } = await import("@prisma/client");
  return { prisma: new PrismaClient({ datasourceUrl: process.env.CU_LAUNCH_HEALTH_REPAIR_TEST_DATABASE_URL }) };
});

const url = process.env.CU_LAUNCH_HEALTH_REPAIR_TEST_DATABASE_URL;
if (url) {
  const target = new URL(url);
  if (!["127.0.0.1", "localhost"].includes(target.hostname) ||
      target.pathname !== "/cu_launch_health_repair_test" ||
      target.searchParams.get("schema") !== "health_repair_regression" ||
      target.searchParams.has("host") || target.searchParams.has("hostaddr")) {
    throw new Error("Use the isolated local health/repair regression database.");
  }
}

describe.skipIf(!url)("Azure ownership and cross-client coordination in PostgreSQL", () => {
  afterAll(async () => { await prisma.$disconnect(); });

  it("serializes two publishes and a repair through the actual registration lock", async () => {
    let redirects = ["https://prior.example.test/cb"];
    const registration = randomUUID();
    let active = 0;
    let maxActive = 0;
    const fakeGraph: typeof fetch = async (_, init) => {
      if (init?.method === "GET") {
        return Response.json({ web: { redirectUris: redirects } });
      }
      maxActive = Math.max(maxActive, ++active);
      await new Promise(resolve => setTimeout(resolve, 30));
      redirects = JSON.parse(String(init?.body)).web.redirectUris;
      active--;
      return new Response(null, { status: 204 });
    };
    const additions = ["publish1", "publish2", "repair"].map(host => `https://${host}.example.test/cb`);
    await Promise.all(additions.map((redirectUri, index) => createMicrosoftGraphClient({
      tokenProvider: async () => "fixture", fetchImpl: fakeGraph,
    }).ensureRedirectUri({
      applicationObjectId: index ? registration : registration.toUpperCase(), redirectUri,
    })));
    expect(maxActive).toBe(1);
    expect(redirects.sort()).toEqual(["https://prior.example.test/cb", ...additions].sort());
  });

  it("reserves distinct immutable suffixes for duplicate labels with the same request prefix", async () => {
    const id = randomUUID();
    const ids = [`adoption-${id}-1`, `adoption-${id}-2`];
    try {
      const user = await prisma.user.create({ data: { entraOid: id, email: `${id}@example.test`, displayName: "Fixture" } });
      const template = await prisma.template.create({ data: {
        slug: id, name: "Fixture", description: "Test only", version: "1", status: "DISABLED", inputSchema: {}, hostingOptions: [],
      } });
      const apps = await Promise.all(ids.map(appId => prisma.appRequest.create({ data: {
        id: appId, appName: "Duplicate imported label", userId: user.id, templateId: template.id, templateVersion: "1",
        submittedConfig: {}, generationStatus: "SUCCEEDED", supportReference: appId,
      } })));
      for (const app of apps) expect(app.azureNameSuffix).toMatch(/^[0-9a-f]{14}$/);
      const targets = apps.map(resolvePublishTargetNames);
      expect(targets[0].keyVaultName).not.toBe(targets[1].keyVaultName);
      expect(targets[0].databaseName).not.toBe(targets[1].databaseName);
      await expect(prisma.appRequest.update({
        where: { id: ids[0] }, data: { azureNameSuffix: null },
      })).rejects.toThrow(/immutable/);
    } finally {
      await prisma.appRequest.deleteMany({ where: { id: { in: ids } } });
      await prisma.template.deleteMany({ where: { slug: id } });
      await prisma.user.deleteMany({ where: { entraOid: id } });
    }
  });
});
