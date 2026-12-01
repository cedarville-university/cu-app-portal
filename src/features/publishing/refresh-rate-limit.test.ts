// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { claimAppStatusRefresh } from "./refresh-rate-limit";

vi.mock("@/lib/db", () => ({ prisma: { $transaction: vi.fn() } }));
type Event = { action: string; actorUserId: string; createdAt: Date; expiresAt: Date };
let events: Event[];
let locks: unknown[][];
beforeEach(() => {
  events = []; locks = [];
  vi.mocked(prisma.$transaction).mockImplementation(async callback => (callback as (tx: unknown) => Promise<unknown>)({
    $executeRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => { locks.push(values); },
    portalApiRateLimitEvent: {
      deleteMany: async ({ where }: { where: { action: string; expiresAt: { lte: Date } } }) => {
        events = events.filter(event => event.action !== where.action || event.expiresAt > where.expiresAt.lte);
      },
      findFirst: async ({ where }: { where: { action: string; actorUserId?: string; expiresAt: { gt: Date } } }) =>
        events.find(event => event.action === where.action && (!where.actorUserId || event.actorUserId === where.actorUserId) && event.expiresAt > where.expiresAt.gt) ?? null,
      create: async ({ data }: { data: Event }) => { events.push(data); },
    },
  }) as never);
});

it("shares the app cooldown between different actors and permits another app", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  await claimAppStatusRefresh("owner", "app", now);
  await expect(claimAppStatusRefresh("collaborator", "app", now)).rejects.toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 30 });
  await expect(claimAppStatusRefresh("collaborator", "app", now)).rejects.toMatchObject({
    message: expect.stringContaining("2026-12-01T12:00:30.000Z") });
  await expect(claimAppStatusRefresh("collaborator", "other", now)).resolves.toBeUndefined();
  expect(locks).toEqual([["refresh_app_status:app"], ["refresh_app_status:app"], ["refresh_app_status:app"], ["refresh_app_status:other"]]);
  expect(events).toHaveLength(2);
});

it("permits a new observation at cooldown expiry and retains real actor identities", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  await claimAppStatusRefresh("owner", "app", now);
  await claimAppStatusRefresh("collaborator", "app", new Date(now.getTime() + 30_000));
  expect(events).toEqual([{ actorUserId: "collaborator", action: "refresh_app_status:app",
    createdAt: new Date(now.getTime() + 30_000), expiresAt: new Date(now.getTime() + 60_000) }]);
});
