export type PortalIdentity = { entraOid: string; email: string };
export type AccessDecision = {
  allowed: boolean;
  reason: "open" | "user" | "group" | "denied" | "unavailable";
};
export type AccessPolicy = {
  enabled: boolean;
  allowedUserIds: readonly string[];
  allowedGroupIds: readonly string[];
};
export function isCedarvilleIdentity(identity: PortalIdentity) {
  return (
    Boolean(identity.entraOid.trim()) &&
    /^[^@\s]+@cedarville\.edu$/i.test(identity.email.trim())
  );
}
/** Inputs must come from verified authentication and server-owned policy. */
export async function decidePortalAccess(
  identity: PortalIdentity,
  policy: AccessPolicy,
  getGroupIds: () => Promise<readonly string[]>,
): Promise<AccessDecision> {
  if (!isCedarvilleIdentity(identity))
    return { allowed: false, reason: "denied" };
  if (!policy.enabled) return { allowed: true, reason: "open" };
  const oid = identity.entraOid.trim().toLowerCase();
  if (policy.allowedUserIds.some((id) => id.toLowerCase() === oid))
    return { allowed: true, reason: "user" };
  if (!policy.allowedGroupIds.length)
    return { allowed: false, reason: "denied" };
  try {
    const memberships = new Set(
      (await getGroupIds()).map((id) => id.toLowerCase()),
    );
    return policy.allowedGroupIds.some((id) =>
      memberships.has(id.toLowerCase()),
    )
      ? { allowed: true, reason: "group" }
      : { allowed: false, reason: "denied" };
  } catch {
    return { allowed: false, reason: "unavailable" };
  }
}
export class PortalAccessError extends Error {
  constructor(readonly reason: "denied" | "unavailable") {
    super(
      reason === "denied"
        ? "Your account does not have access to CU Launch. Contact a CU Launch administrator."
        : "CU Launch could not verify your access. Please try again shortly.",
    );
    this.name = "PortalAccessError";
  }
}

export class AccessManagementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccessManagementError";
  }
}
