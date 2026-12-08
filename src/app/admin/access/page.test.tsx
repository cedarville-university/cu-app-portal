import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
const mocks = vi.hoisted(() => ({
  admin: vi.fn(),
  policy: vi.fn(),
  users: vi.fn(),
  userCount: vi.fn(),
  groups: vi.fn(),
  groupCount: vi.fn(),
  existing: vi.fn(),
  directory: vi.fn(),
}));
vi.mock("@/features/admin/guard", () => ({
  getAdminUserIdOrNull: mocks.admin,
  AdminNotAuthorized: () => <p>Not Authorized</p>,
}));
vi.mock("@/features/portal-access/access-form", () => ({
  AccessForm: ({
    children,
    label,
  }: {
    children: React.ReactNode;
    label: string;
  }) => (
    <form>
      {children}
      <button>{label}</button>
    </form>
  ),
}));
vi.mock("@/features/directory/runtime", () => ({
  getPortalDirectory: () => ({ searchGroups: mocks.directory }),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    portalAccessPolicy: { findUnique: mocks.policy },
    portalAllowedUser: { findMany: mocks.users, count: mocks.userCount },
    portalAllowedGroup: { findMany: mocks.groups, count: mocks.groupCount },
    user: { count: mocks.existing },
  },
}));
import Page from "./page";
beforeEach(() => {
  vi.resetAllMocks();
  mocks.admin.mockResolvedValue("admin");
  mocks.policy.mockResolvedValue({ enabled: false, firstActivatedAt: null });
  mocks.users.mockResolvedValue([]);
  mocks.groups.mockResolvedValue([]);
  mocks.userCount.mockResolvedValue(0);
  mocks.groupCount.mockResolvedValue(0);
  mocks.existing.mockResolvedValue(12);
  mocks.directory.mockResolvedValue([]);
});
describe("Admin Access", () => {
  it("protects reads from non-admins", async () => {
    mocks.admin.mockResolvedValue(null);
    render(await Page({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText("Not Authorized")).toBeInTheDocument();
    expect(mocks.policy).not.toHaveBeenCalled();
  });
  it("previews one-time user preservation and requires activation confirmation", async () => {
    render(await Page({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("heading", { name: "Portal Access" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/12 existing users/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeRequired();
    expect(
      screen.getByRole("button", { name: "Activate restrictions" }),
    ).toBeInTheDocument();
  });
  it("shows immutable group IDs for duplicate group names", async () => {
    mocks.directory.mockResolvedValue([
      { id: "id-one", displayName: "Staff" },
      { id: "id-two", displayName: "Staff" },
    ]);
    render(
      await Page({ searchParams: Promise.resolve({ directory: "Staff" }) }),
    );
    expect(screen.getByText("id-one")).toBeInTheDocument();
    expect(screen.getByText("id-two")).toBeInTheDocument();
  });
  it("shows safe directory failure feedback and does not claim an empty successful search", async () => {
    mocks.directory.mockRejectedValue(new Error("private Graph body"));
    render(
      await Page({ searchParams: Promise.resolve({ directory: "Staff" }) }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/unavailable/i);
    expect(screen.queryByText(/private Graph/)).toBeNull();
  });
  it("offers pause when enabled and makes OR matching clear", async () => {
    mocks.policy.mockResolvedValue({
      enabled: true,
      firstActivatedAt: new Date(),
    });
    render(await Page({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole("button", { name: "Pause restrictions" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/individually or through/i)).toBeInTheDocument();
  });
});
