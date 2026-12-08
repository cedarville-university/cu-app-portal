import { describe, expect, it, vi } from "vitest";
import { createAccessUserLookup } from "./access-users";
const id = "aaaaaaaa-1111-2222-3333-444444444444";
const otherId = "bbbbbbbb-1111-2222-3333-444444444444";
const email = "person@cedarville.edu";
const record = (oid: string, upn: string, otherMails: string[] = []) => ({
  id: oid,
  displayName: "Person",
  mail: upn,
  userPrincipalName: upn,
  userType: "Member",
  otherMails,
});
const response = (value: unknown[], next?: string) =>
  new Response(
    JSON.stringify({ value, ...(next ? { "@odata.nextLink": next } : {}) }),
  );
function lookup(fetcher: typeof fetch) {
  return createAccessUserLookup({
    tokenProvider: async () => "private",
    fetchImpl: fetcher,
  });
}
describe("authoritative access-user resolution", () => {
  it("ignores another account's alternate contact email when the real account follows it", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        response([
          record(otherId, "other@cedarville.edu", [email]),
          record(id, email),
        ]),
      );
    expect(await lookup(fetcher)(email)).toMatchObject({ entraOid: id, email });
    expect(
      new URL(fetcher.mock.calls[0][0]).searchParams.get("$filter"),
    ).not.toContain("otherMails");
  });
  it("rejects ambiguous authoritative matches across pages", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        response(
          [record(id, email)],
          "https://graph.microsoft.com/v1.0/users?$skiptoken=next",
        ),
      )
      .mockResolvedValueOnce(response([record(otherId, email)]));
    await expect(lookup(fetcher)(email)).rejects.toThrow(/multiple|ambiguous/i);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("does not grant an alternate-contact-only match", async () => {
    expect(
      await lookup(
        vi
          .fn()
          .mockResolvedValue(
            response([record(id, "other@cedarville.edu", [email])]),
          ),
      )(email),
    ).toBeNull();
  });
  it("rejects external pagination before forwarding its token", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        response([record(id, email)], "https://evil.example/users"),
      );
    await expect(lookup(fetcher)(email)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
