import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.DATABASE_URL ?? "postgresql://portal:portal@localhost:5432/portal?schema=public";

test("owners create stable share links; public redirects survive renames and reserve retired names", async ({ page, request }) => {
  if (!["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname)) {
    throw new Error("Run launch-link fixtures against a local test database.");
  }
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  const fixture = `e2e-launch-${randomUUID()}`;
  const ids = [fixture, `${fixture}-other`];
  try {
    const user = await db.user.upsert({
      where: { entraOid: "e2e-bypass-user" }, update: {},
      create: { entraOid: "e2e-bypass-user", email: "e2e-bypass@cedarville.edu", displayName: "E2E Bypass User" },
    });
    const template = await db.template.create({ data: {
      slug: fixture, name: "Share link fixture", description: "Local test only",
      version: "1.0.0", status: "DISABLED", inputSchema: {}, hostingOptions: [],
    } });
    for (const id of ids) {
      await db.appRequest.create({ data: {
        id, userId: user.id, templateId: template.id, templateVersion: "1.0.0",
        appName: id, submittedConfig: {}, supportReference: id,
        generationStatus: "SUCCEEDED", publishStatus: "SUCCEEDED", lastPublishedAt: new Date(),
        azureWebAppName: "launch-fixture", azureDefaultHostName: "launch-fixture.azurewebsites.net",
      } });
    }

    await page.goto(`/download/${fixture}`);
    await page.getByRole("textbox", { name: "Link name" }).fill(fixture);
    await page.getByRole("button", { name: "Create share link" }).click();
    await expect(page.getByRole("textbox", { name: "Share link" })).toHaveValue(`http://127.0.0.1:3000/launch/${fixture}`);

    const response = await request.get(`/launch/${fixture}/reports?term=fall&room=42`, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
    expect(response.headers().location).toBe("https://launch-fixture.azurewebsites.net/reports?term=fall&room=42");
    expect(response.headers()["cache-control"]).toBe("public, max-age=0, s-maxage=60, must-revalidate");
    expect((await request.head(`/launch/${fixture}`, { maxRedirects: 0 })).status()).toBe(302);

    await db.appRequest.update({ where: { id: fixture }, data: { appName: "Renamed app", publishStatus: "FAILED" } });
    expect((await request.get(`/launch/${fixture}`, { maxRedirects: 0 })).status()).toBe(302);
    await db.appRequest.delete({ where: { id: fixture } });
    expect(await db.appLaunchAlias.findUnique({ where: { alias: fixture } })).toMatchObject({ appRequestId: null });
    const retired = await request.get(`/launch/${fixture}`, { maxRedirects: 0 });
    expect(retired.status()).toBe(410);
    expect(retired.headers()["cache-control"]).toBe("no-store");

    await page.goto(`/download/${ids[1]}`);
    await page.getByRole("textbox", { name: "Link name" }).fill(fixture);
    await page.getByRole("button", { name: "Create share link" }).click();
    await expect(page.getByRole("region", { name: "App share link" }).getByRole("alert")).toContainText("already reserved");
    const missing = await request.get("/launch/does-not-exist", { maxRedirects: 0 });
    expect(missing.status()).toBe(404);
    expect(await missing.text()).toContain("Link unavailable");
  } finally {
    await db.appRequest.deleteMany({ where: { id: { in: ids } } });
    await db.appLaunchAlias.deleteMany({ where: { alias: fixture } });
    await db.template.deleteMany({ where: { slug: fixture } });
    await db.$disconnect();
  }
});
