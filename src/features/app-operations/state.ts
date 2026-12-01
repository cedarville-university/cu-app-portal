import type { Prisma } from "@prisma/client";

export function maintenanceAvailableWhere(now = new Date()): Prisma.AppRequestWhereInput {
  return { OR: [{ maintenanceLeaseToken: null }, { maintenanceLeaseExpiresAt: { lte: now } }] };
}

export function hasActiveMaintenance(app: { maintenanceLeaseToken?: string | null; maintenanceLeaseExpiresAt?: Date | null }, now = new Date()) {
  return Boolean(app.maintenanceLeaseToken && (!app.maintenanceLeaseExpiresAt || app.maintenanceLeaseExpiresAt > now));
}
