import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";

test("My Apps shows saved short URLs and copies them on desktop and mobile", async ({ page, context }, testInfo) => {
  const databaseUrl = process.env.DATABASE_URL ?? "postgresql://portal:portal@localhost:5432/portal?schema=public";
  if (!["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname)) throw new Error("Use a local test database.");
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  const fixture = `e2e-short-${randomUUID()}`;
  const alias = `room-reservations-${randomUUID()}`;
  const appName = `Room Reservations (${fixture.slice(-6)})`;
  const ids = [fixture, `${fixture}-no-alias`];
  try {
    const user = await db.user.upsert({
      where: { entraOid: "e2e-bypass-user" }, update: {},
      create: { entraOid: "e2e-bypass-user", email: "e2e-bypass@cedarville.edu", displayName: "E2E Bypass User" },
    });
    const template = await db.template.create({ data: { slug: fixture, name: "Short URL fixture", description: "Local browser check", version: "1.0.0", status: "DISABLED", inputSchema: {}, hostingOptions: [] } });
    await db.appRequest.create({ data: {
      id: fixture, userId: user.id, templateId: template.id, templateVersion: "1.0.0",
      appName, submittedConfig: {}, generationStatus: "SUCCEEDED", supportReference: fixture,
      publishStatus: "SUCCEEDED", azureWebAppName: "rooms", publishUrl: "https://rooms.azurewebsites.net", launchAlias: { create: { alias } },
    } });
    await db.appRequest.create({ data: {
      id: ids[1], userId: user.id, templateId: template.id, templateVersion: "1.0.0",
      appName: `${appName} without alias`, submittedConfig: {}, generationStatus: "SUCCEEDED", supportReference: ids[1],
    } });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/apps");
    const row = page.locator("li.my-app-row").filter({ has: page.getByRole("heading", { name: appName, exact: true }) });
    const link = row.getByRole("link", { name: `Short URL for ${appName}` });
    const expected = `http://127.0.0.1:3000/launch/${alias}`;
    await expect(link).toHaveAttribute("href", expected);
    await expect(row.getByRole("link", { name: "Published app URL" })).toHaveAttribute("href", "https://rooms.azurewebsites.net");
    const unshared = page.locator("li.my-app-row").filter({ has: page.getByRole("heading", { name: `${appName} without alias`, exact: true }) });
    await expect(unshared.getByRole("button", { name: /copy short URL/i })).toHaveCount(0);
    await expect(row.getByRole("status")).toHaveText("");
    await row.getByRole("button", { name: `Copy short URL for ${appName}` }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
    await expect(row.getByRole("status")).toHaveText("URL copied.");
    await row.screenshot({ path: testInfo.outputPath("desktop.png") });

    await page.setViewportSize({ width: 390, height: 844 });
    await row.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await row.screenshot({ path: testInfo.outputPath("mobile.png") });
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined }));
    await row.getByRole("button", { name: `Copy short URL for ${appName}` }).click();
    await expect(row.getByRole("status")).toContainText("selected");
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(expected);
  } finally {
    await db.appRequest.deleteMany({ where: { id: { in: ids } } });
    await db.appLaunchAlias.deleteMany({ where: { alias } });
    await db.template.deleteMany({ where: { slug: fixture } });
    await db.$disconnect();
  }
});
