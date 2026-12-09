import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const assets = resolve("plugins/cedarville-app-portal/skills/cu-launch-utilities/assets/access-control");
const admin = "11111111-1111-1111-1111-111111111111";
const user = "22222222-2222-2222-2222-222222222222";
const staff = "428f4827-0bac-492b-b44d-b31b4b41a3ce";
const data = () => ({ revision: 1, policy: { schemaVersion: 1, tenantId: "81c32413-015d-4ba8-a93b-e1c28e355738", administrators: [admin], allowedUsers: [], allowedGroups: [] }, currentUser: { objectId: admin },
  users: [{ objectId: admin, name: "Owner", email: "owner@cedarville.edu" }, { objectId: user, name: "<img src=x onerror=alert(1)>", email: "student@cedarville.edu" }], csrfToken: "session-bound-csrf" });
async function mount(fetchImpl: unknown) {
  document.body.innerHTML = readFileSync(resolve(assets, "access-page.html"), "utf8");
  const { mountAccessPage } = await import(/* @vite-ignore */ pathToFileURL(resolve(assets, "access-page.mjs")).href);
  await mountAccessPage(document.querySelector("[data-access-control]"), { fetchImpl }).ready;
}
const button = (text: string) => [...document.querySelectorAll("button")].find(x => x.textContent === text)!;
afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); });

it("renders known identities safely and explains groups and unresolved people", async () => {
  await mount(async () => Response.json(data()));
  expect(document.querySelector("img")).toBeNull();
  expect(document.body.textContent).toContain("All CU employees, including student employees");
  expect(document.body.textContent).toContain("student@cedarville.edu");
  expect(document.body.textContent).toMatch(/sign in once/i);
  const self = document.querySelector<HTMLInputElement>(`[data-list=administrators][value='${admin}']`)!;
  expect(self.checked).toBe(true); expect(self.disabled).toBe(true);
});

it("reviews changes, then submits only policy/revision with session-bound CSRF", async () => {
  const fetchImpl = vi.fn(async (_url: string, options?: RequestInit) => {
    if (options?.method === "PUT") return Response.json({ ...data(), revision: 2, policy: JSON.parse(options.body as string).policy });
    return Response.json(data());
  });
  await mount(fetchImpl);
  fireEvent.click(document.querySelector(`[data-list=allowedUsers][value='${user}']`)!);
  fireEvent.click(document.querySelector(`[data-list=allowedGroups][value='${staff}']`)!);
  fireEvent.click(button("Review changes"));
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[data-review]")?.textContent).toContain("Staff");
  fireEvent.click(button("Confirm and save"));
  await waitFor(() => expect(document.body.textContent).toContain("Access updated."));
  const options = fetchImpl.mock.calls[1][1]!;
  expect(options.credentials).toBe("same-origin");
  expect(options.headers).toMatchObject({ "X-CSRF-Token": "session-bound-csrf" });
  expect(JSON.parse(options.body as string)).toEqual({ expectedRevision: 1, policy: { ...data().policy, allowedUsers: [user], allowedGroups: [staff] } });
});

it("keeps custom/resolved groups and selected user IDs absent from the current picker", async () => {
  const payload = data(); payload.policy.allowedGroups = [user] as never[]; payload.policy.allowedUsers = [staff] as never[];
  await mount(async () => Response.json(payload));
  expect(document.querySelector<HTMLInputElement>(`[data-list=allowedGroups][value='${user}']`)?.checked).toBe(true);
  expect(document.querySelector<HTMLInputElement>(`[data-list=allowedUsers][value='${staff}']`)?.checked).toBe(true);
});

it("leaves a stale draft unsaved and offers explicit reload rather than silently overwriting", async () => {
  const fetchImpl = vi.fn(async (_url: string, options?: RequestInit) => options?.method === "PUT" ? new Response("private details", { status: 409 }) : Response.json(data()));
  await mount(fetchImpl);
  fireEvent.click(button("Review changes")); fireEvent.click(button("Confirm and save"));
  await waitFor(() => expect(document.body.textContent).toMatch(/Access changed/));
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(button("Reload access settings")).toBeDefined();
  expect(document.body.textContent).not.toContain("private details");
});

it.each([401, 403, 503])("shows no administration form on failed policy read HTTP %s", async status => {
  await mount(async () => new Response("secret", { status }));
  expect(document.querySelector("form")).toBeNull();
  expect(document.querySelector("[role=alert]")?.textContent).toBeTruthy();
  expect(document.body.textContent).not.toContain("secret");
});

it("prevents an older reload from overwriting newer saved settings", async () => {
  let resolveOld!: (response: Response) => void;
  let resolveNew!: (response: Response) => void;
  const replies = [Promise.resolve(new Response("unavailable", { status: 503 })), new Promise<Response>(resolve => { resolveOld = resolve; }), new Promise<Response>(resolve => { resolveNew = resolve; })];
  const fetchImpl = vi.fn(async (_url: string, options?: RequestInit) => options?.method === "PUT" ? Response.json({ revision: 2, policy: JSON.parse(options.body as string).policy }) : replies.shift()!);
  await mount(fetchImpl);
  const reload = button("Reload access settings"); fireEvent.click(reload); fireEvent.click(reload);
  resolveNew(Response.json(data()));
  await waitFor(() => expect(button("Review changes")).toBeDefined());
  fireEvent.click(document.querySelector(`[data-list=allowedUsers][value='${user}']`)!);
  fireEvent.click(button("Review changes")); fireEvent.click(button("Confirm and save"));
  await waitFor(() => expect(document.body.textContent).toContain("Access updated."));
  resolveOld(Response.json(data()));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(document.querySelector<HTMLInputElement>(`[data-list=allowedUsers][value='${user}']`)?.checked).toBe(true);
  expect(document.body.textContent).toContain("Access updated.");
});

it("disposes an obsolete React mount and ignores its pending response", async () => {
  document.body.innerHTML = readFileSync(resolve(assets, "access-page.html"), "utf8");
  const { mountAccessPage } = await import(/* @vite-ignore */ pathToFileURL(resolve(assets, "access-page.mjs")).href);
  const root = document.querySelector("[data-access-control]");
  let resolveOld!: (response: Response) => void;
  const old = mountAccessPage(root, { fetchImpl: () => new Promise<Response>(resolve => { resolveOld = resolve; }) });
  expect(typeof old.destroy).toBe("function");
  old.destroy();
  const current = mountAccessPage(root, { fetchImpl: async () => Response.json({ ...data(), revision: 3, policy: { ...data().policy, allowedUsers: [user] } }) });
  await current.ready;
  resolveOld(Response.json(data())); await old.ready;
  expect(document.querySelector<HTMLInputElement>(`[data-list=allowedUsers][value='${user}']`)?.checked).toBe(true);
  current.destroy();
  expect(root?.textContent).toBe("");
});
