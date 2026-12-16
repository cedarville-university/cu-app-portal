import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.DATABASE_URL ?? "postgresql://portal:portal@localhost:5432/portal?schema=public";

test("owners replace share links with a warning; old aliases are removed and deleted-app aliases stay reserved", async ({ page, request, context }, testInfo) => {
  if (!["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname)) {
    throw new Error("Run launch-link fixtures against a local test database.");
  }
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  const reactErrors: string[] = [];
  page.on("console", message => {
    if (message.type() === "error" && /hydration|cannot (?:be|contain)|validateDOMNesting|React error/i.test(message.text())) reactErrors.push(message.text());
  });
  const fixture = `e2e-launch-${randomUUID()}`;
  const replacement = `${fixture}-new`;
  const taken = `${fixture}-taken`;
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
        appName: id, submittedConfig: { appName: id, entraLogin: true, databaseProvider: "postgresql" }, supportReference: id,
        generationStatus: "SUCCEEDED", publishStatus: "SUCCEEDED", lastPublishedAt: new Date(),
        azureWebAppName: "launch-fixture", azureDefaultHostName: "launch-fixture.azurewebsites.net",
        azureDatabaseName: "existing_database", azureManagedIdentityName: "existing-identity",
        azureKeyVaultName: "existing-vault", primaryPublishUrl: "https://launch-fixture.azurewebsites.net",
        repositoryUrl: "https://github.com/cedarville-it/fixture", repositoryName: "fixture-repo",
        collaborators: { create: { userId: user.id } },
        environmentVariables: { create: { key: "FIXTURE_SETTING", value: "keep", isSecret: false } },
        publishAttempts: { create: { status: "SUCCEEDED", stage: "COMPLETED" } },
      } });
    }

    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/download/${fixture}`);
    await page.getByRole("textbox", { name: "Link name" }).fill(fixture);
    await page.getByRole("button", { name: "Create share link" }).click();
    await expect(page.getByRole("textbox", { name: "Share link" })).toHaveValue(`http://127.0.0.1:3000/launch/${fixture}`);

    const response = await request.get(`/launch/${fixture}/reports?term=fall&room=42`, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
    expect(response.headers().location).toBe("https://launch-fixture.azurewebsites.net/reports?term=fall&room=42");
    expect(response.headers()["cache-control"]).toBe("public, max-age=0, s-maxage=60, must-revalidate");
    expect((await request.head(`/launch/${fixture}`, { maxRedirects: 0 })).status()).toBe(302);

    const snapshot = () => db.appRequest.findUniqueOrThrow({ where: { id: fixture }, include: { collaborators: true, environmentVariables: true, publishAttempts: true, launchAlias: true } });
    const before = await snapshot();
    await page.getByRole("textbox", { name: "CU Launch display name" }).fill(`Renamed ${fixture}`);
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByRole("heading", { name: `Renamed ${fixture}`, exact: true })).toBeVisible();
    const after = await snapshot();
    expect(after).toEqual({ ...before, appName: `Renamed ${fixture}`, appNameKey: `renamed ${fixture}`, updatedAt: expect.any(Date) });
    expect(reactErrors).toEqual([]);
    expect(after.infrastructureName).toBe(fixture);
    const audit = await db.auditLog.findFirst({ where: { event: "APP_DISPLAY_NAME_CHANGED", details: { path: ["requestId"], equals: fixture } } });
    expect(audit?.details).toMatchObject({ oldName: fixture, newName: `Renamed ${fixture}`, actorUserId: user.id });

    const sharePanel = page.getByRole("region", { name: "App share link" });
    await sharePanel.getByRole("button", { name: "Change share link" }).click();
    await expect(sharePanel.getByRole("checkbox", { name: /old share link will stop working/i })).not.toHaveAttribute("required", "");
    await sharePanel.getByRole("button", { name: "Save share link" }).click();
    await expect(sharePanel.getByRole("button", { name: "Change share link" })).toBeVisible();
    await sharePanel.getByRole("button", { name: "Change share link" }).click();
    await expect(sharePanel.getByText(/changing this share link will break the old link/i)).toBeVisible();
    await sharePanel.screenshot({ path: testInfo.outputPath("edit-link-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await sharePanel.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await sharePanel.screenshot({ path: testInfo.outputPath("edit-link-mobile.png") });
    await page.setViewportSize({ width: 1440, height: 900 });

    await sharePanel.getByRole("textbox", { name: "Link name" }).fill(replacement);
    await expect(sharePanel.getByRole("checkbox", { name: /old share link will stop working/i })).toHaveAttribute("required", "");
    await sharePanel.getByRole("button", { name: "Save share link" }).click();
    expect(await db.appLaunchAlias.findUnique({ where: { alias: replacement } })).toBeNull();
    await db.appLaunchAlias.create({ data: { alias: taken } });
    await sharePanel.getByRole("textbox", { name: "Link name" }).fill(taken);
    await sharePanel.getByRole("checkbox", { name: /old share link will stop working/i }).check();
    await sharePanel.getByRole("button", { name: "Save share link" }).click();
    await expect(sharePanel.getByRole("alert")).toContainText("already reserved");
    expect((await request.head(`/launch/${fixture}`, { maxRedirects: 0 })).status()).toBe(302);

    await sharePanel.getByRole("textbox", { name: "Link name" }).fill(replacement);
    await sharePanel.getByRole("checkbox", { name: /old share link will stop working/i }).check();
    await sharePanel.getByRole("button", { name: "Save share link" }).click();
    await expect(sharePanel.getByRole("textbox", { name: "Share link" })).toHaveValue(`http://127.0.0.1:3000/launch/${replacement}`);
    await expect(sharePanel.getByRole("textbox", { name: "Link name" })).toHaveCount(0);
    const afterLinkChange = await snapshot();
    expect(afterLinkChange).toEqual({ ...after, launchAlias: { ...after.launchAlias, alias: replacement } });
    expect(await db.appLaunchAlias.findUnique({ where: { alias: fixture } })).toBeNull();
    expect((await request.get(`/launch/${fixture}`, { maxRedirects: 0 })).status()).toBe(404);
    const newRedirect = await request.get(`/launch/${replacement}/reports?term=fall&room=42`, { maxRedirects: 0 });
    expect(newRedirect.status()).toBe(302);
    expect(newRedirect.headers().location).toBe("https://launch-fixture.azurewebsites.net/reports?term=fall&room=42");
    const aliasAudit = await db.auditLog.findFirst({ where: { event: "APP_LAUNCH_ALIAS_CHANGED", details: { path: ["requestId"], equals: fixture } } });
    expect(aliasAudit?.details).toMatchObject({ oldAlias: fixture, newAlias: replacement, actorUserId: user.id });
    await page.goto("/apps");
    const row = page.locator("li.my-app-row").filter({ has: page.getByRole("heading", { name: `Renamed ${fixture}`, exact: true }) });
    await expect(row.getByRole("link", { name: `Short URL for Renamed ${fixture}` })).toHaveAttribute("href", `http://127.0.0.1:3000/launch/${replacement}`);
    await row.getByRole("button", { name: `Copy short URL for Renamed ${fixture}` }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(`http://127.0.0.1:3000/launch/${replacement}`);

    await expect(db.appRequest.update({ where: { id: fixture }, data: { infrastructureName: "replacement" } })).rejects.toThrow(/immutable/);
    await db.appRequest.update({ where: { id: fixture }, data: { publishStatus: "FAILED" } });
    expect((await request.get(`/launch/${replacement}`, { maxRedirects: 0 })).status()).toBe(302);
    await db.publishAttempt.deleteMany({ where: { appRequestId: fixture } });
    await db.appRequest.delete({ where: { id: fixture } });
    expect(await db.appLaunchAlias.findUnique({ where: { alias: replacement } })).toMatchObject({ appRequestId: null });
    const retired = await request.get(`/launch/${replacement}`, { maxRedirects: 0 });
    expect(retired.status()).toBe(410);
    expect(retired.headers()["cache-control"]).toBe("no-store");

    await page.goto(`/download/${ids[1]}`);
    await expect(page.getByText(/does not update the branding or text inside your app/i)).toBeVisible();
    await page.getByRole("textbox", { name: "CU Launch display name" }).fill(`Another ${fixture}`);
    await page.getByRole("button", { name: "Save name" }).click();
    await expect(page.getByRole("heading", { name: `Another ${fixture}`, exact: true })).toBeVisible();
    await page.getByRole("textbox", { name: "Link name" }).fill(replacement);
    await page.getByRole("button", { name: "Create share link" }).click();
    await expect(page.getByRole("region", { name: "App share link" }).getByRole("alert")).toContainText("already reserved");
    await page.getByRole("textbox", { name: "Link name" }).fill(fixture);
    await page.getByRole("button", { name: "Create share link" }).click();
    await expect(page.getByRole("textbox", { name: "Share link" })).toHaveValue(`http://127.0.0.1:3000/launch/${fixture}`);
    const missing = await request.get("/launch/does-not-exist", { maxRedirects: 0 });
    expect(missing.status()).toBe(404);
    expect(await missing.text()).toContain("Link unavailable");
  } finally {
    await db.publishAttempt.deleteMany({ where: { appRequestId: { in: ids } } });
    await db.appRequest.deleteMany({ where: { id: { in: ids } } });
    await db.appLaunchAlias.deleteMany({ where: { alias: { in: [fixture, replacement, taken] } } });
    await db.auditLog.deleteMany({ where: { event: { in: ["APP_DISPLAY_NAME_CHANGED", "APP_LAUNCH_ALIAS_CREATED", "APP_LAUNCH_ALIAS_CHANGED"] }, OR: ids.map(id => ({ details: { path: ["requestId"], equals: id } })) } });
    await db.template.deleteMany({ where: { slug: fixture } });
    await db.$disconnect();
  }
});

test("database naming protects legacy labels and serializes concurrent name claims", async () => {
  if (!["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname)) throw new Error("Use a local test database.");
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  const fixture = `e2e-name-${randomUUID()}`;
  const ids = [fixture, `${fixture}-other`];
  try {
    const user = await db.user.create({ data: { entraOid: fixture, email: `${fixture}@example.edu`, displayName: "Name fixture" } });
    const template = await db.template.create({ data: { slug: fixture, name: "Name fixture", description: "Test only", version: "1.0.0", status: "DISABLED", inputSchema: {}, hostingOptions: [] } });
    for (const id of ids) await db.appRequest.create({ data: { id, userId: user.id, templateId: template.id, templateVersion: "1.0.0", appName: id, submittedConfig: {}, generationStatus: "SUCCEEDED", supportReference: id } });
    // Existing import callers do not claim appNameKey. They must not acquire a
    // new post-provider failure merely because this migration was installed.
    const importedId = `${fixture}-import`;
    ids.push(importedId);
    const imported = await db.appRequest.create({ data: { id: importedId, userId: user.id, templateId: template.id, templateVersion: "1.0.0", appName: fixture, submittedConfig: {}, generationStatus: "SUCCEEDED", supportReference: importedId } });
    expect(imported.infrastructureName).toBe(fixture);
    expect(imported.appNameKey).toBeNull();
    await db.appRequest.delete({ where: { id: importedId } });
    ids.pop();
    // Simulate a legacy record which never claimed a normalized key.
    await db.appRequest.update({ where: { id: fixture }, data: { appNameKey: null } });
    await expect(db.appRequest.update({ where: { id: ids[1] }, data: { appName: fixture.toUpperCase() } })).rejects.toMatchObject({ code: "P2002" });

    const claims = await Promise.allSettled(ids.map(id => db.appRequest.update({ where: { id }, data: { appName: `Claim ${fixture}` } })));
    expect(claims.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const rejected = claims.find(result => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "P2002" });
    for (const id of ids) expect((await db.appRequest.findUniqueOrThrow({ where: { id } })).infrastructureName).toBe(id);
  } finally {
    await db.appRequest.deleteMany({ where: { id: { in: ids } } });
    await db.template.deleteMany({ where: { slug: fixture } });
    await db.user.deleteMany({ where: { entraOid: fixture } });
    await db.$disconnect();
  }
});
