const aliasPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizeLaunchAlias(value: string): string | null {
  const alias = value.trim().toLowerCase();
  return alias.length <= 63 && aliasPattern.test(alias) ? alias : null;
}

export function suggestLaunchAlias(appName: string): string {
  return appName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    .slice(0, 63).replace(/-$/, "");
}

export const launchTargetSelect = {
  publishStatus: true,
  lastPublishedAt: true,
  azureWebAppName: true,
  azureDefaultHostName: true,
  template: { select: { slug: true } },
} as const;

export function getLaunchTarget(app: {
  publishStatus: string;
  lastPublishedAt: Date | null;
  azureWebAppName: string | null;
  azureDefaultHostName: string | null;
  template: { slug: string };
}): string | null {
  if (app.template.slug === "mcp-server" || app.publishStatus === "DELETED" ||
      app.publishStatus === "NOT_STARTED" ||
      (app.publishStatus !== "SUCCEEDED" && !app.lastPublishedAt) ||
      !app.azureWebAppName || !/^[a-z0-9-]+$/i.test(app.azureWebAppName)) return null;

  const host = app.azureDefaultHostName ?? `${app.azureWebAppName}.azurewebsites.net`;
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.azurewebsites\.net$/i.test(host)) return null;
  return `https://${host.toLowerCase()}/`;
}

export function getLaunchShareUrl(
  alias: string,
  source: Record<string, string | undefined> = process.env,
): string {
  const normalized = normalizeLaunchAlias(alias);
  if (!normalized) throw new Error("Invalid launch alias.");
  const configuredBase = source.LAUNCH_SHARE_BASE_URL;
  const origin = source.PORTAL_APP_URL || source.AUTH_URL || source.NEXTAUTH_URL;
  if (!configuredBase && !origin) return `/launch/${normalized}`;

  const base = new URL(configuredBase || origin!);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if ((base.protocol !== "https:" && !(base.protocol === "http:" && local)) ||
      base.username || base.password || base.search || base.hash) {
    throw new Error("Launch share links require an HTTPS URL without credentials, query, or fragment.");
  }
  const prefix = configuredBase ? base.pathname.replace(/\/+$/, "") : "/launch";
  return `${base.origin}${prefix}/${normalized}`;
}
