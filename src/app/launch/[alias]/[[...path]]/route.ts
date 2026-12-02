import { prisma } from "@/lib/db";
import { getLaunchTarget, launchTargetSelect, normalizeLaunchAlias } from "@/features/launch-links/links";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ alias: string; path?: string[] }> };

function unavailable(status: number, head: boolean) {
  const message = status === 503
    ? "Please try this link again in a moment."
    : "This link may be incorrect, retired, or its app may not be published yet. Please contact the person who shared it.";
  return new Response(head ? null : `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Link unavailable | CU Launch</title></head><body><main><h1>Link unavailable</h1><p>${message}</p></main></body></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
      ...(status === 503 ? { "Retry-After": "60" } : {}),
    },
  });
}

async function resolve(request: Request, context: Context, head: boolean) {
  const { alias: value, path = [] } = await context.params;
  const alias = normalizeLaunchAlias(value);
  // Reject path segments which browsers, proxies, or frameworks could reinterpret.
  if (!alias || path.some(segment => segment === "." || segment === ".." || /[\/\\\x00-\x1f\x7f]/.test(segment))) {
    return unavailable(404, head);
  }

  try {
    const record = await prisma.appLaunchAlias.findUnique({
      where: { alias },
      select: { appRequest: { select: launchTargetSelect } },
    });
    if (!record) return unavailable(404, head);
    if (!record.appRequest) return unavailable(410, head);
    const target = getLaunchTarget(record.appRequest);
    if (!target) return unavailable(404, head);

    const destination = new URL(target);
    destination.pathname = `/${path.map(encodeURIComponent).join("/")}`;
    destination.search = new URL(request.url).search;
    return new Response(null, {
      status: 302,
      headers: {
        Location: destination.href,
        "Cache-Control": "public, max-age=0, s-maxage=60, must-revalidate",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch {
    console.error("Launch alias resolution failed.");
    return unavailable(503, head);
  }
}

export async function GET(request: Request, context: Context) {
  return resolve(request, context, false);
}

export async function HEAD(request: Request, context: Context) {
  return resolve(request, context, true);
}
