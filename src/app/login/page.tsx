import type { Metadata } from "next";
import React from "react";
import Link from "next/link";
import { loginAction } from "@/features/auth/login";
import { CuLaunchBrand } from "@/components/cu-launch-brand";

export const metadata: Metadata = { title: "Sign In" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string;error?:string;ref?:string }>;
}) {
  const { callbackUrl,error,ref } = await searchParams;
  const redirectTo = callbackUrl ?? "/";

  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <div className="login-card__content">
          <p className="login-card__eyebrow">Welcome to</p>
          <h1 id="login-title"><CuLaunchBrand /></h1>
          <p className="login-card__description">
            Sign in with your Cedarville account to launch, publish, and manage
            your apps.
          </p>
          {error && <p role="alert">Sign-in did not finish. Start a fresh sign-in in one tab using your Cedarville account. If it happens again, contact IT with the time and {ref && /^AUTH-[a-f0-9-]{36}$/.test(ref) ? ref : "the error page address without its query string"}.</p>}
          <form action={loginAction}>
            <input type="hidden" name="redirectTo" value={redirectTo} />
            <button type="submit" className="btn btn--primary-solid btn--full">
              Sign in with Microsoft
            </button>
          </form>
          <Link href="/" className="btn btn--ghost btn--full">
            Cancel and return home
          </Link>
        </div>
        <p className="login-card__help">
          Use your <strong>@cedarville.edu</strong> account.
        </p>
      </section>
    </main>
  );
}
