import type { ReactNode } from "react";
import { requirePortalPageAccess } from "@/features/portal-access/page-guard";
export default async function ProtectedPortalLayout({
  children,
}: {
  children: ReactNode;
}) {
  await requirePortalPageAccess();
  return children;
}
