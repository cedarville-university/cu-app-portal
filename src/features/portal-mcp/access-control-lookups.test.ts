import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fireEvent, getByLabelText, getByRole, queryByRole, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const assets = resolve("plugins/cedarville-app-portal/skills/cu-launch-utilities/assets/access-control");
const tenant = "81c32413-015d-4ba8-a93b-e1c28e355738";
const admin = "11111111-1111-1111-1111-111111111111";
const observed = "22222222-2222-2222-2222-222222222222";
const person = "33333333-3333-3333-3333-333333333333";
const firstGroup = "44444444-4444-4444-4444-444444444444";
const secondGroup = "55555555-5555-5555-5555-555555555555";
const staff = "428f4827-0bac-492b-b44d-b31b4b41a3ce";
const initial = () => ({
  appId: "managed-app-123", revision: 1, directoryLookupEnabled: true, groups: [],
  policy: { schemaVersion: 1, tenantId: tenant, administrators: [admin], allowedUsers: [], allowedGroups: [] },
  currentUser: { objectId: admin }, csrfToken: "session-bound-csrf",
  users: [{ objectId: admin, name: "Owner", email: "owner@cedarville.edu" }, { objectId: observed, name: "Observed", email: "observed@cedarville.edu" }],
});
const reply = (kind: "user" | "group" = "user") => ({
  schemaVersion: 1, appId: "managed-app-123", tenantId: tenant, kind,
  users: kind === "user" ? [{ objectId: person, name: "<img src=x onerror=alert(1)>", email: "new@cedarville.edu" }] : [],
  groups: kind === "group" ? [{ objectId: firstGroup, name: "Shared name" }, { objectId: secondGroup, name: "Shared name" }] : [],
  hasMore: false,
});
let controller: { ready: Promise<void>; destroy(): void } | undefined;
async function mount(fetchImpl: unknown) {
  document.body.innerHTML = readFileSync(resolve(assets, "access-page.html"), "utf8");
  const { mountAccessPage } = await import(/* @vite-ignore */ pathToFileURL(resolve(assets, "access-page.mjs")).href);
  controller = mountAccessPage(document.querySelector("[data-access-control]"), { fetchImpl });
  await controller!.ready;
  return controller!;
}
const button = (name: string | RegExp) => getByRole(document.body, "button", { name });
const check = (list: string, id: string) => document.querySelector<HTMLInputElement>(`[data-list='${list}'][value='${id}']`);
function find(kind: "user" | "group", query: string) {
  fireEvent.input(getByLabelText(document.body, kind === "user" ? "Cedarville email" : "Group name starts with"), { target: { value: query } });
  fireEvent.click(button(kind === "user" ? "Find person" : "Find groups"));
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
afterEach(() => { controller?.destroy(); controller = undefined; document.body.innerHTML = ""; vi.restoreAllMocks(); });

it("requires an explicit Add person and policy confirmation while preserving every pending selection", async () => {
  const fetchImpl = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/lookup")) return Response.json(reply());
    if (options?.method === "PUT") return Response.json({ revision: 2, policy: JSON.parse(options.body as string).policy });
    return Response.json(initial());
  });
  await mount(fetchImpl);
  fireEvent.click(check("allowedUsers", observed)!);
  fireEvent.click(check("allowedGroups", staff)!);
  fireEvent.click(check("administrators", observed)!);
  find("user", "new@cedarville.edu");
  await waitFor(() => expect(queryByRole(document.body, "button", { name: /Add person/ })).not.toBeNull());
  expect(check("allowedUsers", person)).toBeNull();
  expect(document.querySelector("img")).toBeNull();
  expect(fetchImpl.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(0);
  const lookup = fetchImpl.mock.calls.find(([url]) => url.endsWith("/lookup"))![1]!;
  expect(lookup).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json", "X-CSRF-Token": "session-bound-csrf" } });
  expect(JSON.parse(lookup.body as string)).toEqual({ kind: "user", query: "new@cedarville.edu" });
  fireEvent.click(button(/Add person/));
  for (const [list, id] of [["allowedUsers", observed], ["allowedUsers", person], ["allowedGroups", staff], ["administrators", observed]]) expect(check(list, id)?.checked).toBe(true);
  expect(check("administrators", admin)?.disabled).toBe(true);
  fireEvent.click(button("Review changes"));
  expect(fetchImpl.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(0);
  expect(document.querySelector("[data-review]")?.textContent).toContain("new@cedarville.edu");
  fireEvent.click(button("Confirm and save"));
  await waitFor(() => expect(document.body.textContent).toContain("Access updated."));
  expect(document.querySelector("form > [role=status]")?.textContent).toBe("Access updated.");
  const save = fetchImpl.mock.calls.find(([, options]) => options?.method === "PUT")![1]!;
  expect(JSON.parse(save.body as string)).toEqual({ expectedRevision: 1, policy: { schemaVersion: 1, tenantId: tenant, administrators: [admin, observed], allowedUsers: [observed, person], allowedGroups: [staff] } });
});

it("distinguishes duplicate group names by ID and adds only the chosen group to the draft", async () => {
  await mount(async (url: string) => Response.json(url.endsWith("/lookup") ? { ...reply("group"), hasMore: true } : initial()));
  find("group", "Shared");
  await waitFor(() => expect(document.body.textContent).toContain(secondGroup));
  expect(check("allowedGroups", firstGroup)).toBeNull();
  expect(document.body.textContent).toMatch(/more.*(?:specific|prefix)|narrow/i);
  fireEvent.click(button(new RegExp(`Add group.*${secondGroup}`)));
  expect(check("allowedGroups", secondGroup)?.checked).toBe(true);
  expect(check("allowedGroups", firstGroup)).toBeNull();
  expect(check("allowedGroups", secondGroup)?.parentElement?.textContent).toContain("Shared name");
  fireEvent.click(button("Review changes"));
  expect(document.querySelector("[data-review]")?.textContent).toContain("Shared name");
  expect(document.querySelector("[data-review]")?.textContent).toContain(secondGroup);
});

it("retains the verified audience description when a directory result selects that audience", async () => {
  await mount(async (url: string) => Response.json(url.endsWith("/lookup") ? { ...reply("group"), groups: [{ objectId: staff, name: "Directory staff label" }] } : initial()));
  find("group", "Staff");
  await waitFor(() => expect(queryByRole(document.body, "button", { name: /Add group/ })).not.toBeNull());
  fireEvent.click(button(/Add group/));
  expect(check("allowedGroups", staff)?.checked).toBe(true);
  expect(check("allowedGroups", staff)?.parentElement?.textContent).toContain("CU staff");
});

it("uses server-resolved group labels after reload and retains all audiences and missing selected IDs", async () => {
  const payload = { ...initial(), groups: [{ objectId: firstGroup, name: "Research team" }], policy: { ...initial().policy, allowedGroups: [firstGroup, secondGroup], allowedUsers: [person] } };
  await mount(async () => Response.json(payload));
  expect(check("allowedGroups", firstGroup)?.parentElement?.textContent).toContain("Research team");
  expect(check("allowedGroups", firstGroup)?.checked).toBe(true);
  expect(check("allowedGroups", secondGroup)?.checked).toBe(true);
  expect(check("allowedUsers", person)?.checked).toBe(true);
  for (const audience of ["Employees", "Staff", "Faculty", "Students"]) expect(document.body.textContent).toContain(audience);
});

it("retains observed-person filtering when the server has no lookup capability", async () => {
  await mount(async () => Response.json({ ...initial(), directoryLookupEnabled: undefined }));
  expect(queryByRole(document.body, "button", { name: "Find person" })).toBeNull();
  expect(queryByRole(document.body, "button", { name: "Find groups" })).toBeNull();
  const filter = getByLabelText(document.body, "Find a person");
  fireEvent.input(filter, { target: { value: "observed@cedarville.edu" } });
  expect(check("allowedUsers", observed)?.parentElement?.hidden).toBe(false);
  expect(check("allowedUsers", admin)?.parentElement?.hidden).toBe(true);
  expect(document.body.textContent).toMatch(/sign in once/i);
});

it("ignores older same-kind results and responses for an edited query", async () => {
  const pending: Array<(response: Response) => void> = [];
  await mount(async (url: string) => url.endsWith("/lookup") ? new Promise<Response>(resolve => pending.push(resolve)) : Response.json(initial()));
  find("user", "old@cedarville.edu");
  find("user", "new@cedarville.edu");
  pending[1](Response.json(reply()));
  await waitFor(() => expect(queryByRole(document.body, "button", { name: /Add person/ })).not.toBeNull());
  pending[0](Response.json({ ...reply(), users: [{ objectId: secondGroup, name: "Old response", email: "old@cedarville.edu" }] }));
  await tick();
  expect(document.body.textContent).not.toContain("Old response");
  find("user", "third@cedarville.edu");
  fireEvent.input(getByLabelText(document.body, "Cedarville email"), { target: { value: "edited@cedarville.edu" } });
  pending[2](Response.json({ ...reply(), users: [{ objectId: firstGroup, name: "Edited response", email: "third@cedarville.edu" }] }));
  await tick();
  expect(document.body.textContent).not.toContain("Edited response");
  expect(queryByRole(document.body, "button", { name: /Add person/ })).toBeNull();
});

it("ignores pending lookups after disposal", async () => {
  let resolveLookup!: (response: Response) => void;
  const old = await mount(async (url: string) => url.endsWith("/lookup") ? new Promise<Response>(resolve => { resolveLookup = resolve; }) : Response.json(initial()));
  find("user", "new@cedarville.edu");
  old.destroy();
  document.body.textContent = "Replacement screen";
  resolveLookup(Response.json(reply()));
  await tick();
  expect(document.body.textContent).toBe("Replacement screen");
});

it("cancels pending lookup results and freezes lookup controls while a save is pending", async () => {
  let resolveLookup!: (response: Response) => void;
  let resolveSave!: (response: Response) => void;
  await mount(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/lookup")) return new Promise<Response>(resolve => { resolveLookup = resolve; });
    if (options?.method === "PUT") return new Promise<Response>(resolve => { resolveSave = resolve; });
    return Response.json(initial());
  });
  find("user", "new@cedarville.edu");
  fireEvent.click(check("allowedGroups", staff)!);
  fireEvent.click(button("Review changes")); fireEvent.click(button("Confirm and save"));
  expect((button("Find person") as HTMLButtonElement).disabled).toBe(true);
  expect((getByLabelText(document.body, "Group name starts with") as HTMLInputElement).disabled).toBe(true);
  resolveLookup(Response.json(reply())); await tick();
  expect(queryByRole(document.body, "button", { name: /Add person/ })).toBeNull();
  resolveSave(Response.json({ revision: 2, policy: { ...initial().policy, allowedGroups: [staff] } }));
  await waitFor(() => expect(document.body.textContent).toContain("Access updated."));
  expect(check("allowedGroups", staff)?.checked).toBe(true);
  expect((button("Find person") as HTMLButtonElement).disabled).toBe(false);
});

it("keeps a stale save frozen for explicit reload even after a lookup resolves", async () => {
  let resolveLookup!: (response: Response) => void;
  const fetchImpl = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith("/lookup")) return new Promise<Response>(resolve => { resolveLookup = resolve; });
    return options?.method === "PUT" ? new Response("secret", { status: 409 }) : Response.json(initial());
  });
  await mount(fetchImpl);
  find("group", "Shared");
  fireEvent.click(check("allowedGroups", staff)!);
  fireEvent.click(button("Review changes")); fireEvent.click(button("Confirm and save"));
  await waitFor(() => expect(document.body.textContent).toMatch(/Access changed/));
  resolveLookup(Response.json(reply("group"))); await tick();
  expect(queryByRole(document.body, "button", { name: /Add group/ })).toBeNull();
  expect(check("allowedGroups", staff)?.checked).toBe(true);
  expect((button("Find groups") as HTMLButtonElement).disabled).toBe(true);
  expect(button("Reload access settings")).toBeDefined();
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it.each([
  [404, /unavailable.*configur/i], [409, /more than one|ambiguous/i],
  [429, /too many|wait|try again later/i], [503, /unavailable.*(?:try|later|administrator)/i],
  [401, /sign in again/i], [403, /administrator|permission/i],
])("shows actionable safe lookup errors for HTTP %s without discarding edits", async (status, expected) => {
  await mount(async (url: string) => url.endsWith("/lookup") ? new Response("private provider details", { status }) : Response.json(initial()));
  fireEvent.click(check("allowedGroups", staff)!);
  find("user", "new@cedarville.edu");
  await waitFor(() => expect(document.querySelector("[role=alert]")?.textContent).toMatch(expected));
  expect(document.body.textContent).not.toContain("private provider details");
  expect(check("allowedGroups", staff)?.checked).toBe(true);
});

it.each(["user", "group"] as const)("treats a missing %s lookup endpoint as configuration failure and keeps the current draft editable", async kind => {
  const fetchImpl = vi.fn(async (url: string) => url.endsWith("/lookup") ? new Response("private provider details", { status: 404 }) : Response.json(initial()));
  await mount(fetchImpl);
  fireEvent.click(check("allowedUsers", observed)!);
  fireEvent.click(check("allowedGroups", staff)!);
  fireEvent.click(check("administrators", observed)!);
  find(kind, kind === "user" ? "new@cedarville.edu" : "Shared");
  await waitFor(() => expect(document.querySelector("[role=alert]")?.textContent).toMatch(/unavailable.*configur/i));
  expect(document.body.textContent).not.toMatch(/no person found|no groups found|private provider details|sign in again/i);
  expect(document.querySelector("form")).not.toBeNull();
  for (const [list, id] of [["allowedUsers", observed], ["allowedGroups", staff], ["administrators", observed]]) {
    expect(check(list, id)?.checked).toBe(true);
    expect(check(list, id)?.disabled).toBe(false);
  }
  expect(check("administrators", admin)?.disabled).toBe(true);
  fireEvent.click(button("Review changes"));
  expect(queryByRole(document.body, "button", { name: "Confirm and save" })).not.toBeNull();
  expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(["/api/access-control", "/api/access-control/lookup"]);
});

it("explains an empty result without granting access", async () => {
  await mount(async (url: string) => Response.json(url.endsWith("/lookup") ? { ...reply(), users: [] } : initial()));
  find("user", "absent@cedarville.edu");
  await waitFor(() => expect(document.body.textContent).toMatch(/no person.*(?:email|address)/i));
  expect(queryByRole(document.body, "button", { name: /Add person/ })).toBeNull();
});

it("allows reviewing policy changes when an unsubmitted directory query is incomplete", async () => {
  await mount(async () => Response.json(initial()));
  fireEvent.input(getByLabelText(document.body, "Cedarville email"), { target: { value: "unfinished" } });
  fireEvent.click(check("allowedGroups", staff)!);
  fireEvent.click(button("Review changes"));
  expect(queryByRole(document.body, "button", { name: "Confirm and save" })).not.toBeNull();
  expect(document.querySelector("[data-review]")?.textContent).toContain("Staff");
});

it.each([
  ["version", { schemaVersion: 2 }], ["tenant", { tenantId: admin }], ["app", { appId: "foreign-app" }],
  ["kind", { kind: "group" }], ["UUID", { users: [{ objectId: "not-a-uuid", name: "Unsafe candidate", email: "new@cedarville.edu" }] }],
  ["name bound", { users: [{ objectId: person, name: "x".repeat(257), email: "new@cedarville.edu" }] }],
  ["email bound", { users: [{ objectId: person, name: "Unsafe candidate", email: "x".repeat(255) }] }],
  ["user count", { users: [reply().users[0], { objectId: firstGroup, name: "Unexpected person", email: "other@cedarville.edu" }] }],
  ["opposite results", { groups: [{ objectId: firstGroup, name: "Unexpected group" }] }],
  ["hasMore", { hasMore: "true" }], ["missing groups", { groups: undefined }],
])("rejects malformed lookup %s before exposing or merging results", async (_name, change) => {
  await mount(async (url: string) => Response.json(url.endsWith("/lookup") ? { ...reply(), ...change } : initial()));
  find("user", "new@cedarville.edu");
  await waitFor(() => expect(document.querySelector("[role=alert]")?.textContent).toMatch(/invalid|unavailable/i));
  expect(queryByRole(document.body, "button", { name: /Add person/ })).toBeNull();
  expect(check("allowedUsers", person)).toBeNull();
});

it("bounds group results before merging and requires valid local queries", async () => {
  const fetchImpl = vi.fn(async (url: string) => Response.json(url.endsWith("/lookup") ? { ...reply("group"), groups: Array.from({ length: 26 }, (_, index) => ({ objectId: `${String(index).padStart(8, "0")}-aaaa-aaaa-aaaa-aaaaaaaaaaaa`, name: "Oversized" })) } : initial()));
  await mount(fetchImpl);
  find("user", "partial");
  await waitFor(() => expect(document.querySelector("[role=alert]")?.textContent).toMatch(/exact.*(?:email|address)|full.*email/i));
  find("user", "person@example.org");
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  find("group", "x");
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  find("group", "Shared");
  await waitFor(() => expect(document.querySelector("[data-directory-lookup=group] [role=alert]")?.textContent).toMatch(/invalid|unavailable/i));
  expect(queryByRole(document.body, "button", { name: /Add group/ })).toBeNull();
});
