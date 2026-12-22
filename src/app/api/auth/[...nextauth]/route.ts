import { recordAuditEvent } from "@/lib/audit";
import type { NextRequest } from "next/server";
import NextAuth from "next-auth";
import { authConfig } from "@/auth/config";

export const dynamic = "force-dynamic";

const { handlers } = NextAuth(authConfig);

async function handle(request: NextRequest) {
  const response = await (
    request.method === "POST" ? handlers.POST : handlers.GET
  )(request);
  const location = response.headers.get("location");
  if (!location) return response;
  const target = new URL(location, request.url);
  if (target.pathname !== "/login" || !target.searchParams.has("error"))
    return response;
  const reference = "AUTH-" + crypto.randomUUID();
  const category = request.nextUrl.pathname.endsWith(
    "/callback/microsoft-entra-id",
  )
    ? "CALLBACK"
    : "OTHER";
  const interactive =
    request.cookies.has("authjs.state") ||
    request.cookies.has("__Secure-authjs.state") ||
    request.cookies.has("__Secure-authjs.pkce.code_verifier") ||
    request.cookies.has("authjs.pkce.code_verifier");
  // Only a random short-lived marker is used for grouping. Never log state, codes or cookies.
  const previous = request.cookies.get("cu-launch-retry")?.value;
  const session =
    previous && /^[0-9a-f-]{36}$/.test(previous)
      ? previous
      : crypto.randomUUID();
  await recordAuditEvent("AUTH_FAILURE", {
    supportReference: reference,
    category,
    interactive,
    session,
  });
  target.searchParams.set("ref", reference);
  const headers = new Headers(response.headers);
  headers.set("location", target.href);
  headers.append(
    "Set-Cookie",
    `cu-launch-retry=${session}; Path=/api/auth; Max-Age=900; HttpOnly; SameSite=Lax; Secure`,
  );
  return new Response(response.body, { status: response.status, headers });
}
export { handle as GET, handle as POST };
