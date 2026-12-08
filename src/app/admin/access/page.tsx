import type { Metadata } from "next";
import Link from "next/link";
import {
  AdminNotAuthorized,
  getAdminUserIdOrNull,
} from "@/features/admin/guard";
import { Pagination } from "@/features/admin/pagination";
import {
  ADMIN_PAGE_SIZE,
  clampPage,
  parsePage,
  parseSearch,
} from "@/features/admin/query-params";
import { formatDateTime } from "@/features/admin/status";
import { AccessForm } from "@/features/portal-access/access-form";
import { getPortalDirectory } from "@/features/directory/runtime";
import type { DirectoryGroup } from "@/features/directory/groups";
import { prisma } from "@/lib/db";
export const metadata: Metadata = { title: "Portal Access" };
export default async function PortalAccessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await getAdminUserIdOrNull())) return <AdminNotAuthorized />;
  const params = await searchParams;
  const list = params.list === "groups" ? "groups" : "users";
  const q = (parseSearch(params.q) ?? "").slice(0, 200);
  const directoryQuery = (parseSearch(params.directory) ?? "").slice(0, 100);
  const userWhere = q
    ? {
        OR: [
          { email: { contains: q, mode: "insensitive" as const } },
          { displayName: { contains: q, mode: "insensitive" as const } },
          { entraOid: { contains: q, mode: "insensitive" as const } },
        ],
      }
    : {};
  const groupWhere = q
    ? {
        OR: [
          { displayName: { contains: q, mode: "insensitive" as const } },
          { groupId: { contains: q, mode: "insensitive" as const } },
        ],
      }
    : {};
  const [policy, userCount, groupCount, existingCount] = await Promise.all([
    prisma.portalAccessPolicy.findUnique({ where: { id: "portal" } }),
    prisma.portalAllowedUser.count({ where: userWhere }),
    prisma.portalAllowedGroup.count({ where: groupWhere }),
    prisma.user.count(),
  ]);
  if (!policy)
    return (
      <div role="alert">
        The access policy is unavailable. Apply the portal access migration
        before managing access.
      </div>
    );
  const count = list === "users" ? userCount : groupCount;
  const page = clampPage(parsePage(params.page), count);
  const [users, groups] = await Promise.all([
    prisma.portalAllowedUser.findMany({
      where: userWhere,
      orderBy: [{ displayName: "asc" }, { entraOid: "asc" }],
      skip: (page - 1) * ADMIN_PAGE_SIZE,
      take: ADMIN_PAGE_SIZE,
    }),
    prisma.portalAllowedGroup.findMany({
      where: groupWhere,
      orderBy: [{ displayName: "asc" }, { groupId: "asc" }],
      skip: (page - 1) * ADMIN_PAGE_SIZE,
      take: ADMIN_PAGE_SIZE,
    }),
  ]);
  let results: DirectoryGroup[] = [];
  let directoryError = "";
  if (directoryQuery) {
    if (directoryQuery.length < 2)
      directoryError = "Enter at least two characters of the group name.";
    else
      try {
        results = await getPortalDirectory().searchGroups(directoryQuery);
      } catch {
        directoryError =
          "Group search is unavailable. Check directory permissions or try again later.";
      }
  }
  return (
    <>
      <div className="page-header">
        <h1>Portal Access</h1>
        <p>
          Allow people individually or through an Entra group. The same rules
          apply to the website and Codex plugin, including admins.
        </p>
      </div>
      <section
        className="card"
        style={{ marginBottom: "1.5rem" }}
        aria-labelledby="access-mode"
      >
        <h2 id="access-mode">
          {policy.enabled ? "Restrictions active" : "Cedarville-wide access"}
        </h2>
        <p>
          {policy.enabled
            ? "A Cedarville account must match an allowed user or an allowed group."
            : "Any Cedarville account can currently sign in. Review the lists before activating restrictions."}
        </p>
        {policy.firstActivatedAt ? (
          <p>
            First activated {formatDateTime(policy.firstActivatedAt)}.
            Reactivation keeps the saved lists and does not add users again.
          </p>
        ) : (
          <p>
            {existingCount} existing users will be added to Allowed Users on
            first activation. The final snapshot includes everyone present at
            activation.
          </p>
        )}
        <AccessForm
          label={
            policy.enabled ? "Pause restrictions" : "Activate restrictions"
          }
          danger={policy.enabled}
        >
          <input
            type="hidden"
            name="intent"
            value={policy.enabled ? "pause" : "enable"}
          />
          <label
            className="form-group"
            style={{ display: "block", marginBottom: "1rem" }}
          >
            <input type="checkbox" name="confirm" value="yes" required />{" "}
            {policy.enabled
              ? "I understand any Cedarville account will regain access."
              : "I have reviewed the lists and want to activate restrictions."}
          </label>
        </AccessForm>
        <p style={{ marginTop: "1rem", color: "var(--text-muted)" }}>
          Access changes apply to later requests within five minutes. Entra
          membership changes also depend on Microsoft directory propagation. At
          least one admin must stay explicitly allowed.
        </p>
      </section>
      <nav
        aria-label="Access lists"
        style={{ display: "flex", gap: "1rem", marginBottom: "1rem" }}
      >
        <Link
          href="/admin/access"
          aria-current={list === "users" ? "page" : undefined}
        >
          Allowed Users
        </Link>
        <Link
          href="/admin/access?list=groups"
          aria-current={list === "groups" ? "page" : undefined}
        >
          Allowed Groups
        </Link>
      </nav>
      <section className="card" style={{ marginBottom: "1.5rem" }}>
        <h2>{list === "users" ? "Allowed Users" : "Allowed Groups"}</h2>
        <form method="get" style={{ marginBottom: "1rem" }}>
          <input type="hidden" name="list" value={list} />
          <label className="form-group">
            Search allowed {list}
            <input
              className="form-control"
              name="q"
              defaultValue={q}
              placeholder="Name, email or object ID"
              maxLength={200}
            />
          </label>
          <button className="btn btn--secondary btn--sm">
            Search allowances
          </button>
        </form>
        <p>
          {count} {q ? "matching" : "allowed"} {list}.
        </p>
        {count === 0 ? (
          <p>
            {q
              ? "No allowances match your search."
              : `No ${list} have been explicitly allowed yet.`}
          </p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>
                    {list === "users" ? "Email / object ID" : "Group object ID"}
                  </th>
                  {list === "users" ? <th>Source</th> : null}
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {list === "users"
                  ? users.map((user) => (
                      <tr key={user.entraOid}>
                        <td>{user.displayName}</td>
                        <td>
                          {user.email}
                          <br />
                          <small>{user.entraOid}</small>
                        </td>
                        <td>
                          {user.source === "preserved"
                            ? "Preserved at activation"
                            : "Admin"}
                        </td>
                        <td>
                          <AccessForm
                            label={`Remove ${user.displayName}`}
                            danger
                          >
                            <input
                              type="hidden"
                              name="intent"
                              value="remove-user"
                            />
                            <input
                              type="hidden"
                              name="entraOid"
                              value={user.entraOid}
                            />
                          </AccessForm>
                        </td>
                      </tr>
                    ))
                  : groups.map((group) => (
                      <tr key={group.groupId}>
                        <td>{group.displayName}</td>
                        <td>{group.groupId}</td>
                        <td>
                          <AccessForm
                            label={`Remove ${group.displayName}`}
                            danger
                          >
                            <input
                              type="hidden"
                              name="intent"
                              value="remove-group"
                            />
                            <input
                              type="hidden"
                              name="groupId"
                              value={group.groupId}
                            />
                          </AccessForm>
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination
          page={page}
          totalCount={count}
          basePath="/admin/access"
          params={{ list, ...(q ? { q } : {}) }}
        />
        <p>
          Removing an individual allowance leaves access available through any
          allowed group they belong to.
        </p>
      </section>
      {list === "users" ? (
        <section className="card">
          <h2>Allow a user</h2>
          <p>Add a Cedarville coworker before or after their first sign-in.</p>
          <AccessForm label="Allow user">
            <input type="hidden" name="intent" value="add-user" />
            <label className="form-group">
              Cedarville email
              <input
                className="form-control"
                name="email"
                type="email"
                required
                maxLength={254}
                placeholder="name@cedarville.edu"
              />
            </label>
          </AccessForm>
        </section>
      ) : null}
      <section className="card" style={{ marginTop: "1.5rem" }}>
        <h2>Find an Entra group</h2>
        <form method="get" className="form-stack">
          <input type="hidden" name="list" value="groups" />
          <label className="form-group">
            Group name
            <input
              className="form-control"
              name="directory"
              defaultValue={directoryQuery}
              required
              minLength={2}
              maxLength={100}
              placeholder="Beginning of the group name"
            />
          </label>
          <button className="btn btn--secondary btn--sm">
            Search Entra groups
          </button>
        </form>
        {directoryError ? (
          <p role="alert">{directoryError}</p>
        ) : directoryQuery && !results.length ? (
          <p>No groups found. Try the beginning of another group name.</p>
        ) : null}
        {results.length ? (
          <>
            <p>
              Up to 25 results. Refine the name to narrow your search. Direct
              and nested members qualify.
            </p>
            <ul>
              {results.map((group) => (
                <li key={group.id} style={{ marginBottom: "1rem" }}>
                  <strong>{group.displayName}</strong>
                  <p>{group.id}</p>
                  <AccessForm label={`Allow ${group.displayName}`}>
                    <input type="hidden" name="intent" value="add-group" />
                    <input type="hidden" name="groupId" value={group.id} />
                  </AccessForm>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>
    </>
  );
}
