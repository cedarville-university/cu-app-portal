import type { Metadata } from "next";
import Link from "next/link";
import { LogoutButton } from "@/features/auth/logout-button";
export const metadata: Metadata = { title: "CU Launch Access" };
export default async function AccessDeniedPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const unavailable = (await searchParams).reason === "unavailable";
  return (
    <main className="container">
      <section className="card">
        <h1>
          {unavailable
            ? "We could not verify your access"
            : "CU Launch access is limited"}
        </h1>
        <p>
          {unavailable
            ? "Group verification is temporarily unavailable. Please try signing in again shortly."
            : "Your Cedarville account must be approved individually or through an allowed group. Contact a CU Launch administrator for access."}
        </p>
        <p>
          <Link href="/login" className="btn btn--primary-solid">
            Try signing in again
          </Link>
        </p>
        <LogoutButton />
        <p>
          <Link href="/">Return home</Link>
        </p>
      </section>
    </main>
  );
}
