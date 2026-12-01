// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("@/features/app-operations/authorization", () => ({ authorizeOwnerApp: vi.fn() }));
vi.mock("@/features/app-operations/lease", () => ({ assertMaintenanceClaim: vi.fn() }));
import { assertMaintenanceClaim } from "@/features/app-operations/lease";
import { withDeletionFence } from "./fence";
describe("UI deletion local finalization fence", () => {
  it("checks the claim under the app row lock and never finalizes a stale handler", async () => {
    const tx = { $queryRaw: vi.fn() }; const db = { $transaction: vi.fn(async fn => fn(tx)) }; const mutate = vi.fn();
    vi.mocked(assertMaintenanceClaim).mockRejectedValue(new Error("expired"));
    await expect(withDeletionFence({} as never, "app", "owner", mutate, db as never)).rejects.toThrow("expired");
    expect(tx.$queryRaw).toHaveBeenCalled(); expect(mutate).not.toHaveBeenCalled();
    vi.mocked(assertMaintenanceClaim).mockResolvedValue(undefined);
    await withDeletionFence({} as never, "app", "owner", mutate, db as never);
    expect(mutate).toHaveBeenCalledWith(tx);
  });
});
