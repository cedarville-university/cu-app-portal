import {
  isCedarvilleMemberUser,
  type EntraUserRecord,
  type EligibleDirectoryUser,
} from "./entra-directory";
export class AccessUserLookupError extends Error {}
const origin = "https://graph.microsoft.com";
const validId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Authorization grants use authoritative addresses, never alternate contact mail. */
export function createAccessUserLookup({
  tokenProvider,
  fetchImpl = fetch,
}: {
  tokenProvider: (signal?: AbortSignal) => Promise<string>;
  fetchImpl?: typeof fetch;
}) {
  return async (email: string): Promise<EligibleDirectoryUser | null> => {
    const normalized = email.trim().toLowerCase();
    if (!/^[^@\s]+@cedarville\.edu$/.test(normalized)) return null;
    const signal = AbortSignal.timeout(10000);
    const operation = async () => {
      const token = await tokenProvider(signal);
      const first = new URL("/v1.0/users", origin);
      const escaped = normalized.replaceAll("'", "''");
      first.searchParams.set(
        "$select",
        "id,displayName,mail,userPrincipalName,userType,proxyAddresses",
      );
      first.searchParams.set(
        "$filter",
        `mail eq '${escaped}' or userPrincipalName eq '${escaped}' or proxyAddresses/any(p:p eq 'smtp:${escaped}') or proxyAddresses/any(p:p eq 'SMTP:${escaped}')`,
      );
      let next: string | undefined = first.href;
      const visited = new Set<string>();
      const matches = new Map<string, EligibleDirectoryUser>();
      while (next) {
        const url: URL = new URL(next);
        if (
          url.origin !== origin ||
          url.pathname !== "/v1.0/users" ||
          url.username ||
          url.password ||
          url.hash ||
          visited.has(url.href) ||
          visited.size >= 100
        )
          throw new Error("Invalid directory page.");
        visited.add(url.href);
        const response: Response = await fetchImpl(url.href, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
          redirect: "error",
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Directory request failed.");
        const data: { value?: unknown; "@odata.nextLink"?: unknown } =
          await response.json();
        if (!data || !Array.isArray(data.value))
          throw new Error("Invalid directory evidence.");
        for (const user of data.value as EntraUserRecord[]) {
          if (
            !user ||
            typeof user.id !== "string" ||
            !validId.test(user.id) ||
            (user.proxyAddresses != null &&
              (!Array.isArray(user.proxyAddresses) ||
                user.proxyAddresses.some((value) => typeof value !== "string")))
          )
            throw new Error("Invalid directory identity.");
          const authoritative = [
            user.mail,
            user.userPrincipalName,
            ...(user.proxyAddresses ?? []).map((value) =>
              value.replace(/^smtp:/i, ""),
            ),
          ]
            .filter((value): value is string => typeof value === "string")
            .map((value) => value.trim().toLowerCase());
          if (
            !authoritative.includes(normalized) ||
            !isCedarvilleMemberUser(
              { ...user, otherMails: [] },
              normalized,
              "cedarville.edu",
            )
          )
            continue;
          matches.set(user.id.toLowerCase(), {
            entraOid: user.id.toLowerCase(),
            email: normalized,
            displayName: user.displayName || normalized,
            aliases: [
              ...new Set(
                authoritative.filter((value) =>
                  value.endsWith("@cedarville.edu"),
                ),
              ),
            ],
          });
          if (matches.size > 1)
            throw new AccessUserLookupError(
              "Multiple Cedarville accounts match this address. Ask IT to resolve the directory entries before approving access.",
            );
        }
        const link: unknown = data["@odata.nextLink"];
        if (link !== undefined && (typeof link !== "string" || !link))
          throw new Error("Invalid directory page.");
        next = link as string | undefined;
      }
      return matches.values().next().value ?? null;
    };
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new Error("Directory deadline exceeded.")),
            { once: true },
          ),
        ),
      ]);
    } catch (error) {
      if (error instanceof AccessUserLookupError) throw error;
      throw new Error(
        "The Cedarville directory is unavailable. Please try again later.",
      );
    }
  };
}
