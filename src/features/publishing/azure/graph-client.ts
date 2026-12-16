import { prisma } from "@/lib/db";

type RegistrationLock = (registration: string, execute: () => Promise<void>) => Promise<void>;
type MicrosoftGraphClientOptions = {
  tokenProvider: () => Promise<string>;
  fetchImpl?: typeof fetch;
  withRegistrationLock?: RegistrationLock;
  sleep?: (ms: number) => Promise<void>;
};

const lockRegistration: RegistrationLock = (registration, execute) =>
  prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"browser-redirects:" + registration.toLowerCase()}, 0))`;
    await execute();
  }, { timeout: 90_000, maxWait: 10_000 });

type Redirect = {
  applicationObjectId: string;
  redirectUri: string;
  authorizeMutation?: () => Promise<void>;
};

export function createMicrosoftGraphClient({
  tokenProvider,
  fetchImpl = fetch,
  withRegistrationLock = lockRegistration,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
}: MicrosoftGraphClientOptions) {
  async function request(id: string, redirectUris?: string[], authorize?: () => Promise<void>) {
    const token = await tokenProvider();
    await authorize?.();
    const response = await fetchImpl(`https://graph.microsoft.com/v1.0/applications/${id}`, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      method: redirectUris ? "PATCH" : "GET",
      body: redirectUris ? JSON.stringify({ web: { redirectUris } }) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== (redirectUris ? 204 : 200)) {
      throw new Error(`Microsoft Graph request failed: ${response.status} ${await response.text()}`);
    }
    return response;
  }

  async function read(id: string): Promise<string[]> {
    const uris = (await (await request(id)).json()).web?.redirectUris;
    if (!Array.isArray(uris) || !uris.every(uri => typeof uri === "string")) {
      throw new Error("Microsoft Graph did not return the browser redirect list.");
    }
    return uris;
  }

  function change({ applicationObjectId: id, redirectUri, authorizeMutation }: Redirect, add: boolean) {
    return withRegistrationLock(id, async () => {
      const current = await read(id);
      if (current.includes(redirectUri) === add) return;
      const expected = add ? [...current, redirectUri] : current.filter(uri => uri !== redirectUri);
      await request(id, expected, authorizeMutation);
      // Graph can briefly return a stale list after accepting a PATCH.
      for (const delay of [0, 250, 1000]) {
        if (delay) await sleep(delay);
        const observed = await read(id);
        if (observed.includes(redirectUri) === add && expected.every(uri => observed.includes(uri))) return;
      }
      throw new Error("Microsoft Graph could not confirm the browser redirect list. Retry setup.");
    });
  }

  return {
    async hasRedirectUri({ applicationObjectId, redirectUri }: Redirect) {
      return { exists: (await read(applicationObjectId)).includes(redirectUri) };
    },
    ensureRedirectUri: (input: Redirect) => change(input, true),
    removeRedirectUri: (input: Redirect) => change(input, false),
  };
}
