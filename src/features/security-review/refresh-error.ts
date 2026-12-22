export const refreshMessages = {
  DISABLED:
    "Dependabot alerts are disabled. Ask IT to enable them for this repository.",
  PERMISSION:
    "Ask IT to check the GitHub App installation and dependency alert permissions.",
  TIMEOUT: "GitHub took too long. Wait a minute before refreshing.",
  TEMPORARY: "GitHub is temporarily unavailable. Try again later.",
  RATE_LIMIT: "GitHub limited requests. Wait before trying again.",
  UNKNOWN: "Check the repository connection or contact IT if this continues.",
};
export function refreshCategory(error: unknown) {
  const status = Number(
    error && typeof error === "object" && "status" in error ? error.status : 0,
  );
  const text = error instanceof Error ? error.message : "";
  if (/dependabot.*disabled|alerts.*disabled/i.test(text)) return "DISABLED";
  if (status === 429 || /rate limit/i.test(text)) return "RATE_LIMIT";
  if ([401, 403].includes(status)) return "PERMISSION";
  if (error instanceof Error && error.name === "TimeoutError") return "TIMEOUT";
  if (status >= 500 || /fetch failed|ECONNRESET/i.test(text))
    return "TEMPORARY";
  return "UNKNOWN";
}
