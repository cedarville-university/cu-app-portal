import { z } from "zod/v3";

const setting = z.object({
  status: z.enum(["enabled", "paused", "denied", "unconfirmed"]),
  checkedAt: z.string().datetime(),
});
export const dependabotChecksSchema = z.object({ alerts: setting, updates: setting });
export type DependabotChecks = z.infer<typeof dependabotChecksSchema>;

export function uncheckedDependabotSettings(): DependabotChecks {
  const unchecked = { status: "unconfirmed" as const, checkedAt: new Date().toISOString() };
  return { alerts: unchecked, updates: unchecked };
}

export function dependabotVerified(checks: unknown) {
  const parsed = dependabotChecksSchema.safeParse(checks);
  return parsed.success && parsed.data.alerts.status === "enabled" && parsed.data.updates.status === "enabled";
}
