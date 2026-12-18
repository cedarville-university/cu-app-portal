import { describe, expect, it, vi } from "vitest";
import { createEntraGroupClient, createMembershipCache } from "./groups";
const userId = "11111111-2222-3333-4444-555555555555";
const groupId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const path = `https://graph.microsoft.com/v1.0/users/${userId}/transitiveMemberOf`;
const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });
function client(fetchImpl: typeof fetch) {
  return createEntraGroupClient({
    tokenProvider: async () => "secret",
    fetchImpl,
  });
}
describe("Entra group directory", () => {
  it("collects all direct and nested group IDs, excluding roles and following pagination", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        json({
          value: [
            { "@odata.type": "#microsoft.graph.directoryRole", id: "role" },
          ],
          "@odata.nextLink": path + "?$skiptoken=next",
        }),
      )
      .mockResolvedValueOnce(
        json({
          value: [
            {
              "@odata.type": "#microsoft.graph.group",
              id: groupId.toUpperCase(),
            },
          ],
        }),
      );
    expect(await client(fetcher).getUserGroupIds(userId)).toEqual([groupId]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      redirect: "error",
      cache: "no-store",
    });
  });
  it.each([
    "https://evil.example/steal",
    "https://graph.microsoft.com/v1.0/groups",
    path + "#fragment",
    path + "?$select=id",
  ])("rejects unsafe or cyclic pagination: %s", async (next) => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(json({ value: [], "@odata.nextLink": next }));
    await expect(client(fetcher).getUserGroupIds(userId)).rejects.toThrow(
      "Group lookup is unavailable",
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    { value: null },
    { value: [{ id: groupId }] },
    { value: [{ "@odata.type": "#microsoft.graph.group", id: "invalid" }] },
    { value: [], "@odata.nextLink": 10 },
  ])("rejects malformed membership evidence", async (body) => {
    await expect(
      client(vi.fn().mockResolvedValue(json(body))).getUserGroupIds(userId),
    ).rejects.toThrow("Group lookup is unavailable");
  });
  it("redacts provider error bodies", async () => {
    await expect(
      client(
        vi.fn().mockResolvedValue(json({ secret: "credential" }, 403)),
      ).getUserGroupIds(userId),
    ).rejects.toThrow(/^Group lookup is unavailable/);
  });
  it("searches names with escaped OData and resolves group IDs separately", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        json({ value: [{ id: groupId, displayName: "Staff" }] }),
      );
    expect(await client(fetcher).searchGroups("O'Brien")).toEqual([
      { id: groupId, displayName: "Staff" },
    ]);
    expect(new URL(fetcher.mock.calls[0][0]).searchParams.get("$filter")).toBe(
      "startswith(displayName,'O''Brien')",
    );
    fetcher.mockResolvedValue(
      json({ id: groupId, displayName: "Verified Staff" }),
    );
    expect(await client(fetcher).getGroup(groupId)).toEqual({
      id: groupId,
      displayName: "Verified Staff",
    });
  });
});
describe("bounded membership cache", () => {
  it("expires four minutes after lookup began and never serves stale evidence", async () => {
    let now = 1000;
    const fetcher = vi.fn().mockResolvedValue([groupId]);
    const get = createMembershipCache(fetcher, () => now);
    expect(await get(userId)).toEqual([groupId]);
    now += 239999;
    await get(userId);
    expect(fetcher).toHaveBeenCalledTimes(1);
    now++;
    fetcher.mockRejectedValue(new Error("offline"));
    await expect(get(userId)).rejects.toThrow("offline");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("never transfers membership evidence between identities", async () => {
    const fetcher = vi.fn(async (id: string) => [id]);
    const get = createMembershipCache(fetcher);
    expect(await get(userId)).toEqual([userId]);
    expect(await get(groupId)).toEqual([groupId]);
  });
});

it("only accepts a security-enabled group with the resolved object ID for MCP sharing", async () => {
  const lookup = (id: string, securityEnabled: boolean) => createEntraGroupClient({
    tokenProvider: async () => "fixture",
    fetchImpl: async () => Response.json({ id, displayName: "Test", securityEnabled }),
  }).getSecurityGroup(groupId);
  await expect(lookup(groupId, false)).rejects.toThrow();
  await expect(lookup(userId, true)).rejects.toThrow();
  await expect(lookup(groupId, true)).resolves.toEqual({ id: groupId, displayName: "Test" });
});
