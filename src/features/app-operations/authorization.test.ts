// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { authorizeOwnerApp } from "./authorization";

describe("owner app operation authorization", () => {
  it.each([false, true])("uses current role and an owner-only app predicate (admin=%s)", async isAdmin => {
    const db = { userRole: { findFirst: vi.fn().mockResolvedValue(isAdmin ? { id: "role" } : null) },
      appRequest: { findFirst: vi.fn().mockResolvedValue({ id: "app", userId: "owner" }) } };
    expect(await authorizeOwnerApp("actor", "app", db as never)).toMatchObject({ id: "app" });
    expect(db.appRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: isAdmin ? { id: "app" } : { id: "app", userId: "actor" } }));
  });
  it.each(["collaborator", "foreign", "missing"])("quietly rejects %s before provider access", async actor => {
    const db = { userRole: { findFirst: vi.fn().mockResolvedValue(null) }, appRequest: { findFirst: vi.fn().mockResolvedValue(null) } };
    await expect(authorizeOwnerApp(actor, "app", db as never)).rejects.toMatchObject({ code: "NOT_FOUND", message: "App not found." });
  });
});
