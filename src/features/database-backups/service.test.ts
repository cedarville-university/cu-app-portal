// @vitest-environment node
import { expect, it, vi } from "vitest";
import {
  nextRun,
  scheduleInput,
  sourceFor,
  listDatabaseBackups,
} from "./service";
import { prisma } from "@/lib/db";

it("coalesces missed ticks into the next future UTC slot", () => {
  expect(nextRun("03:30", new Date("2026-12-31T03:30Z")).toISOString()).toBe(
    "2027-01-01T03:30:00.000Z",
  );
  expect(nextRun("03:30", new Date("2026-12-31T01:00Z")).toISOString()).toBe(
    "2026-12-31T03:30:00.000Z",
  );
  expect(
    scheduleInput.safeParse({
      appId: "a",
      enabled: true,
      utcTime: "25:00",
      idempotencyKey: crypto.randomUUID(),
    }).success,
  ).toBe(false);
});
it("rejects a foreign owner before listing history", async () => {
  const find = vi
    .spyOn(prisma.appRequest, "findFirst")
    .mockResolvedValueOnce(null);
  await expect(
    listDatabaseBackups("foreign", { appId: "a" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(find).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: "a", userId: "foreign" } }),
  );
  find.mockRestore();
});
it("requires explicit enrollment", () => {
  expect(sourceFor("missing")).toBeUndefined();
});
it("isolates broken enrollment settings", () => {
  vi.stubEnv("BACKUP_SOURCES", '{"other":{"recipient":"broken"}}');
  try {
    expect(sourceFor("missing")).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("derives access only inside the configured server and respects schedule holds", () => {
  vi.stubEnv("BACKUP_SERVER", "managed");
  vi.stubEnv("BACKUP_GROUP", "apps");
  vi.stubEnv("BACKUP_SCHEDULE_HOLD", "held");
  vi.stubEnv("BACKUP_SOURCES", "{}");
  const target = {
    azureResourceGroup: "apps",
    azurePostgresServer: "managed",
    azureDatabaseName: "db_fixture",
  };
  try {
    const source = sourceFor("owner-app", target);
    expect(source?.recipient).toBeNull();
    expect(source?.login).toMatch(/^backup_[0-9a-f]{32}$/);
    expect(source?.schedules).toBe(true);
    expect(sourceFor("held", target)?.schedules).toBe(false);
    expect(sourceFor("held", target)?.login).not.toEqual(source?.login);
    expect(
      sourceFor("app", { ...target, azureResourceGroup: "foreign" }),
    ).toBeUndefined();
    expect(
      sourceFor("app", { ...target, azurePostgresServer: "foreign" }),
    ).toBeUndefined();
    for (const azureDatabaseName of [
      "postgres",
      "db_bad;sql",
      "azure_sys",
      "db_" + "x".repeat(61),
    ])
      expect(
        sourceFor("app", { ...target, azureDatabaseName }),
      ).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});
