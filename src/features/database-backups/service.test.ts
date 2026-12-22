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
