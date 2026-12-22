// @vitest-environment node
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";
import { recordAuditEvent } from "@/lib/audit";
import { GET } from "./route";

const handler = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  default: () => ({ handlers: { GET: handler, POST: handler } }),
}));
vi.mock("@/auth/config", () => ({ authConfig: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAuditEvent: vi.fn() }));

it("correlates failed sign-ins without recording authorization codes or cookie values", async () => {
  handler.mockResolvedValue(
    new Response(null, {
      status: 302,
      headers: {
        location: "https://launch.example/login?error=Configuration",
        "set-cookie": "clear=1",
      },
    }),
  );
  const response = await GET(
    new NextRequest(
      "https://launch.example/api/auth/callback/microsoft-entra-id?code=private-code",
      { headers: { cookie: "__Secure-authjs.state=private-state" } },
    ),
  );
  expect(response.headers.get("location")).toContain("ref=AUTH-");
  expect(response.headers.get("set-cookie")).toContain("clear=1");
  expect(recordAuditEvent).toHaveBeenCalledWith(
    "AUTH_FAILURE",
    expect.objectContaining({ category: "CALLBACK", interactive: true }),
  );
  expect(JSON.stringify(vi.mocked(recordAuditEvent).mock.calls)).not.toContain(
    "private",
  );
});
