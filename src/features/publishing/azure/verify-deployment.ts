import type { VerificationResult } from "../run-publish-attempt";

type VerifyOptions = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export class HealthEndpointFailure extends Error {
  constructor(readonly healthStatus: number | undefined, readonly rootStatus: number | undefined) {
    super(`The health endpoint /api/health failed. Status: ${healthStatus ?? "unreachable"}. Homepage / returned ${rootStatus ? "HTTP " + rootStatus : "no response"}.`);
  }
}

export async function verifyPublishedUrl(
  publishUrl: string,
  { fetchImpl = fetch, timeoutMs = 30_000 }: VerifyOptions = {},
): Promise<VerificationResult> {
  const healthUrl = new URL("/api/health", publishUrl).toString();
  const probe = (url: string) => fetchImpl(url, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });

  let healthStatus: number | undefined;
  try {
    healthStatus = (await probe(healthUrl)).status;
    if (healthStatus === 200) return { verifiedAt: new Date() };
  } catch {
    // Record homepage availability separately even if the endpoint times out.
  }

  let rootStatus: number | undefined;
  try {
    rootStatus = (await probe(new URL("/", publishUrl).toString())).status;
  } catch {
    // Preserve the health-check failure if neither endpoint can be verified.
  }

  if (rootStatus === 200 && (healthStatus === 404 || healthStatus === 410)) {
    return {
      verifiedAt: new Date(),
      warningSummary: "Published with a warning: the health check path /api/health is missing. The root path / returned HTTP 200.",
    };
  }

  throw new HealthEndpointFailure(healthStatus, rootStatus);
}
