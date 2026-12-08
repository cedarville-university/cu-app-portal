import { encode } from "next-auth/jwt";
import { test, expect } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
const databaseUrl = process.env.PORTAL_ACCESS_TEST_DATABASE_URL;
const enabled =
  process.env.PORTAL_ACCESS_E2E_ISOLATED === "true" &&
  databaseUrl &&
  ["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname) &&
  new URL(databaseUrl).pathname === "/portal_access_test";
test.skip(
  !enabled,
  "Requires a disposable local portal_access_test database and playwright.access.config.ts.",
);
const prisma = enabled
  ? new PrismaClient({ datasourceUrl: databaseUrl })
  : undefined;
test.beforeAll(async ({}, info) => {
  if (info.project.use.baseURL !== "http://127.0.0.1:3018")
    throw new Error(
      "The isolated access browser configuration is required before changing test fixtures.",
    );
  if (!prisma) return;
  await prisma.userRole.deleteMany();
  await prisma.portalAllowedUser.deleteMany();
  await prisma.portalAllowedGroup.deleteMany();
  await prisma.user.deleteMany();
  await prisma.portalAccessPolicy.update({
    where: { id: "portal" },
    data: { enabled: false, firstActivatedAt: null, revision: 0 },
  });
  await prisma.user.create({
    data: {
      id: "access-e2e-admin",
      entraOid: "e2e-bypass-user",
      email: "e2e-bypass@cedarville.edu",
      displayName: "E2E Bypass User",
      roles: { create: { role: "ADMIN" } },
    },
  });
  await prisma.user.create({
    data: {
      id: "access-e2e-existing",
      entraOid: "f1111111-2222-3333-4444-555555555555",
      email: "existing@cedarville.edu",
      displayName: "Existing User",
    },
  });
});
test.afterAll(async () => {
  await prisma?.$disconnect();
});
test("admin reviews, activates, preserves users, sees last-admin protection and pauses/reactivates", async ({
  page,
}) => {
  test.setTimeout(60000);
  const cookie = await encode({
    token: {
      sub: "access-e2e-admin",
      userId: "access-e2e-admin",
      entraOid: "e2e-bypass-user",
      email: "e2e-bypass@cedarville.edu",
      name: "E2E Bypass User",
    },
    secret: "disposable-access-test-secret",
    salt: "authjs.session-token",
    maxAge: 3600,
  });
  await page.context().addCookies([
    {
      name: "authjs.session-token",
      value: cookie,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "Lax",
    },
  ]);
  await page.goto("/admin/access");
  await expect(
    page.getByRole("heading", { name: "Portal Access" }),
  ).toBeVisible();
  await expect(
    page.getByText("2 existing users will be added", { exact: false }),
  ).toBeVisible();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Activate restrictions" }).click();
  await expect(
    page.getByRole("heading", { name: "Restrictions active" }),
  ).toBeVisible();
  await expect(page.getByText("Existing User", { exact: true })).toBeVisible();
  expect(await prisma!.portalAllowedUser.count()).toBe(2);
  await page.getByRole("button", { name: "Remove E2E Bypass User" }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "At least one admin must remain explicitly allowed" }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/portal-access.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "Remove Existing User" }).click();
  await expect(
    page.getByText("Existing User", { exact: true }),
  ).not.toBeVisible();
  await prisma!.userRole.create({
    data: { userId: "access-e2e-existing", role: "ADMIN" },
  });
  await page.goto("/admin/users/access-e2e-admin");
  await page.getByRole("button", { name: "Remove Admin" }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "At least one admin must remain explicitly allowed" }),
  ).toBeVisible();
  await page.goto("/admin/access");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Pause restrictions" }).click();
  await expect(
    page.getByRole("heading", { name: "Cedarville-wide access" }),
  ).toBeVisible();
  await prisma!.user.create({
    data: {
      entraOid: "f2222222-2222-3333-4444-555555555555",
      email: "paused@cedarville.edu",
      displayName: "Paused Arrival",
    },
  });
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Activate restrictions" }).click();
  await expect(
    page.getByRole("heading", { name: "Restrictions active" }),
  ).toBeVisible();
  expect(await prisma!.portalAllowedUser.count()).toBe(1);
  await page.getByLabel("Group name", { exact: true }).fill("Staff");
  await page.getByRole("button", { name: "Search Entra groups" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Group search is unavailable" }),
  ).toBeVisible();

  // Keep the same valid Auth.js cookie and revoke only its portal allowance.
  await prisma!.portalAllowedUser.delete({
    where: { entraOid: "e2e-bypass-user" },
  });
  for (const path of [
    "/create",
    "/create/web-app",
    "/onboarding",
    "/apps",
    "/admin/access",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/access-denied$/);
    await expect(
      page.getByRole("heading", { name: "CU Launch access is limited" }),
    ).toBeVisible();
  }
  await prisma!.portalAllowedUser.create({
    data: {
      entraOid: "e2e-bypass-user",
      email: "e2e-bypass@cedarville.edu",
      displayName: "E2E Bypass User",
    },
  });
  await prisma!.userRole.deleteMany();
  await page.goto("/admin/access");
  await expect(
    page.getByRole("heading", { name: "Not Authorized" }),
  ).toBeVisible();
});
