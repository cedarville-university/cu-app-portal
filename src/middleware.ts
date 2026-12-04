import NextAuth from "next-auth";
import { authConfig } from "@/auth/config";

export const middleware = NextAuth(async () => authConfig()).auth;

export const config = {
  matcher: [
    "/create/:path*",
    "/onboarding/:path*",
    "/download/:path*",
    "/apps/:path*",
    "/admin/:path*",
  ],
};
