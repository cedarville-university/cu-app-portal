export type DirectoryGroup = { id: string; displayName: string };
const graphOrigin = "https://graph.microsoft.com";
const validId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unavailable = () =>
  new Error("Group lookup is unavailable. Try again later.");
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw unavailable();
  return value as Record<string, unknown>;
}
function group(value: unknown): DirectoryGroup {
  const data = object(value);
  if (
    typeof data.id !== "string" ||
    !validId.test(data.id) ||
    typeof data.displayName !== "string" ||
    !data.displayName.trim()
  )
    throw unavailable();
  return { id: data.id.toLowerCase(), displayName: data.displayName };
}
export function createEntraGroupClient({
  tokenProvider,
  fetchImpl = fetch,
}: {
  tokenProvider: (signal?: AbortSignal) => Promise<string>;
  fetchImpl?: typeof fetch;
}) {
  async function request(
    url: URL,
    signal: AbortSignal,
    token: string,
  ): Promise<Record<string, unknown>> {
    try {
      const response = await fetchImpl(url.href, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          ConsistencyLevel: "eventual",
        },
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (!response.ok) throw unavailable();
      return object(await response.json());
    } catch {
      throw unavailable();
    }
  }
  async function run<T>(
    callback: (signal: AbortSignal, token: string) => Promise<T>,
  ): Promise<T> {
    const signal = AbortSignal.timeout(10000);
    try {
      // The deadline also bounds a token provider or fetch implementation that ignores abort.
      return await Promise.race([
        (async () => callback(signal, await tokenProvider(signal)))(),
        new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(unavailable()), {
            once: true,
          }),
        ),
      ]);
    } catch {
      throw unavailable();
    }
  }
  return {
    async searchGroups(query: string): Promise<DirectoryGroup[]> {
      const name = query.trim();
      if (name.length < 2 || name.length > 100)
        throw new Error(
          "Enter between 2 and 100 characters of the group name.",
        );
      return run(async (signal, token) => {
        const url = new URL("/v1.0/groups", graphOrigin);
        url.searchParams.set("$select", "id,displayName");
        url.searchParams.set("$top", "25");
        url.searchParams.set(
          "$filter",
          `startswith(displayName,'${name.replaceAll("'", "''")}')`,
        );
        const data = await request(url, signal, token);
        if (!Array.isArray(data.value)) throw unavailable();
        return data.value.map(group);
      });
    },
    async getSecurityGroup(id: string): Promise<DirectoryGroup> {
      if (!validId.test(id)) throw unavailable();
      return run(async (signal, token) => {
        const url = new URL(`/v1.0/groups/${id.toLowerCase()}`, graphOrigin);
        url.searchParams.set("$select", "id,displayName,securityEnabled");
        const data = await request(url, signal, token);
        const result = group(data);
        if (result.id !== id.toLowerCase() || data.securityEnabled !== true) throw unavailable();
        return result;
      });
    },
    async getGroup(id: string): Promise<DirectoryGroup> {
      if (!validId.test(id)) throw new Error("Choose a valid Entra group.");
      return run(async (signal, token) => {
        const url = new URL(`/v1.0/groups/${id.toLowerCase()}`, graphOrigin);
        url.searchParams.set("$select", "id,displayName");
        const result = group(await request(url, signal, token));
        if (result.id !== id.toLowerCase()) throw unavailable();
        return result;
      });
    },
    async getUserGroupIds(id: string): Promise<string[]> {
      if (!validId.test(id)) throw unavailable();
      return run(async (signal, token) => {
        const pathname = `/v1.0/users/${id.toLowerCase()}/transitiveMemberOf`;
        let next: string | undefined = `${graphOrigin}${pathname}?$select=id`;
        const visited = new Set<string>();
        const ids = new Set<string>();
        while (next) {
          const url = new URL(next);
          if (
            url.origin !== graphOrigin ||
            url.pathname !== pathname ||
            url.username ||
            url.password ||
            url.hash ||
            visited.has(url.href) ||
            visited.size >= 100
          )
            throw unavailable();
          visited.add(url.href);
          const data = await request(url, signal, token);
          if (!Array.isArray(data.value)) throw unavailable();
          for (const value of data.value) {
            const item = object(value);
            if (typeof item["@odata.type"] !== "string") throw unavailable();
            if (item["@odata.type"] === "#microsoft.graph.group") {
              if (typeof item.id !== "string" || !validId.test(item.id))
                throw unavailable();
              ids.add(item.id.toLowerCase());
            }
          }
          const link = data["@odata.nextLink"];
          if (link !== undefined && (typeof link !== "string" || !link))
            throw unavailable();
          next = link as string | undefined;
        }
        return [...ids];
      });
    },
  };
}
/** Each process has a bounded cache; a hit never renews its original deadline. */
export function createMembershipCache(
  load: (id: string) => Promise<string[]>,
  now = () => performance.now(),
) {
  const cache = new Map<string, { expires: number; ids: string[] }>();
  const getEvidence = async (id: string) => {
    const key = id.toLowerCase();
    const started = now();
    const hit = cache.get(key);
    if (hit && hit.expires > started)
      return { expires: hit.expires, ids: [...hit.ids] };
    cache.delete(key);
    const ids = await load(key);
    if (cache.size >= 1000) cache.delete(cache.keys().next().value!);
    const evidence = { expires: started + 240000, ids: [...ids] };
    cache.set(key, evidence);
    return { expires: evidence.expires, ids: [...evidence.ids] };
  };
  return Object.assign(async (id: string) => (await getEvidence(id)).ids, {
    getEvidence,
  });
}
