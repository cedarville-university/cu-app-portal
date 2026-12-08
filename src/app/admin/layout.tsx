import { requirePortalPageAccess } from "@/features/portal-access/page-guard";
import Link from "next/link";
import React from "react";
import { AdminNav } from "@/features/admin/admin-nav";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requirePortalPageAccess();
  return (
    <main>
      <nav aria-label="Breadcrumb" className="breadcrumb">
        <Link href="/">Home</Link>
        <span className="breadcrumb__sep" aria-hidden="true">
          /
        </span>
        <span aria-current="page">Admin</span>
      </nav>
      <AdminNav />
      {children}
    </main>
  );
}
