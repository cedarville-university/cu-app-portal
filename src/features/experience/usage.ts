import { prisma } from "@/lib/db";
import { assertPortalAdmin } from "../portal-mcp/admin/guard";
import type { PortalActor } from "../portal-api/principal";

const day = 86400000;
function median(values: number[]) {
  const a = values.sort((x, y) => x - y);
  return a.length
    ? Math.round(
        (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) /
          120000,
      )
    : null;
}

export async function experienceReport(actor: Pick<PortalActor, "isAdmin">) {
  assertPortalAdmin(actor);
  const since = new Date(Date.now() - 30 * day);
  const [apps, admins, events] = await Promise.all([
    prisma.appRequest.findMany({
      select: {
        id: true,
        userId: true,
        user: { select: { entraOid: true } },
        appName: true,
        createdAt: true,
        publishStatus: true,
        repositoryImport: { select: { preparationStatus: true } },
        publishAttempts: {
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: {
            id: true,
            createdAt: true,
            status: true,
            finishedAt: true,
            actorUserId: true,
            githubWorkflowRunId: true,
            errorSummary: true,
          },
        },
      },
    }),
    prisma.userRole.findMany({
      where: { role: "ADMIN" },
      select: { userId: true },
    }),
    prisma.auditLog.findMany({
      where: { OR: [{ createdAt: { gte: since } }, { event: "SIGN_IN" }] },
      orderBy: { createdAt: "asc" },
      select: { event: true, details: true, createdAt: true },
    }),
  ]);
  const administrative = new Set(admins.map((x) => x.userId));
  const signedIn = new Set<string>();
  const firstLogin = new Map<string, number>(),
    firstApp = new Map<string, number>();
  const activity = new Set<string>(),
    repairs = new Map<string, number[]>();
  const failures = new Map<string, number>();
  const alerts: string[] = [];
  const drafts: { appId: string; category: string }[] = [];
  const metrics: Record<string, number> = {};
  const count = (key: string) => {
    metrics[key] = (metrics[key] ?? 0) + 1;
  };
  const sources = new Map<string, string>();
  const users = new Map(apps.map((app) => [app.user.entraOid, app.userId]));
  for (const event of events) {
    const d = event.details as Record<string, unknown> | null;
    const user = String(
      d?.actorUserId ?? d?.userId ?? users.get(String(d?.entraOid)) ?? "",
    );
    if (event.event === "SIGN_IN" && user && !firstLogin.has(user))
      firstLogin.set(user, +event.createdAt);
    if (event.createdAt < since) continue;
    if (event.event === "SIGN_IN") {
      count("Sign-ins");
      const identity = String(d?.entraOid ?? user);
      if (identity) signedIn.add(identity);
    }
    const id = String(d?.requestId ?? d?.appRequestId ?? d?.appId ?? "");
    if (id && user) activity.add(id);
    if (event.event === "PUBLISHING_SETUP_REPAIR_REQUESTED")
      repairs.set(id, [...(repairs.get(id) ?? []), +event.createdAt]);
    if (event.event === "AUTH_FAILURE") {
      count(d?.interactive ? "Sign-in state present" : "Sign-in state absent");
      if (typeof d?.session === "string" && d.interactive) {
        const n = (failures.get(d.session) ?? 0) + 1;
        failures.set(d.session, n);
        if (
          n === 3 &&
          typeof d.supportReference === "string" &&
          /^AUTH-[a-f0-9-]{36}$/.test(d.supportReference)
        )
          alerts.push(d.supportReference);
      }
    }
    if (
      event.event === "SUPPORT_DRAFT_CREATED" &&
      typeof d?.category === "string" &&
      /^[A-Z_]+$/.test(d.category)
    )
      drafts.push({ appId: id, category: d.category });
    if (event.event === "PUBLISH_REQUESTED")
      sources.set(String(d?.publishAttemptId), String(d?.source));
    if (
      [
        "AUTH_FAILURE",
        "DEPENDENCY_REFRESH_FAILED",
        "SUPPORT_DRAFT_CREATED",
        "REPOSITORY_PREPARATION_FAILED",
      ].includes(event.event)
    ) {
      const category = String(d?.category ?? "");
      count(
        event.event + (/^[A-Z_]{1,35}$/.test(category) ? " · " + category : ""),
      );
    }
  }
  metrics["Distinct sign-ins by account"] = signedIn.size;
  const segments: Record<string, Record<string, number>> = {};
  const attention = [];
  const publishTimes: number[] = [];
  for (const app of apps) {
    firstApp.set(
      app.userId,
      Math.min(firstApp.get(app.userId) ?? Infinity, +app.createdAt),
    );
    const cohort = /\b(test|demo|pilot|e2e|sandbox)\b/i.test(app.appName)
      ? "Possible test or pilot"
      : administrative.has(app.userId)
        ? "Administrator-owned"
        : "Other owners";
    const group = (segments[cohort] ??= {});
    const add = (label: string, n = 1) => {
      group[label] = (group[label] ?? 0) + n;
    };
    const attempts = app.publishAttempts,
      last = attempts.at(-1);
    const firstSuccess = attempts.find((a) => a.status === "SUCCEEDED");
    if (app.createdAt >= since) {
      add("Created");
      if (app.repositoryImport) {
        add("Imported records");
        if (app.repositoryImport.preparationStatus === "COMMITTED")
          add("Prepared imports");
      }
      if (firstSuccess?.finishedAt)
        publishTimes.push(+firstSuccess.finishedAt - +app.createdAt);
    }
    if (attempts[0]?.createdAt >= since) {
      add("First attempts");
      if (attempts[0].status === "SUCCEEDED") add("First attempts successful");
    }
    if (
      app.createdAt < since &&
      !activity.has(app.id) &&
      app.publishStatus !== "DELETED" &&
      (!last || last.createdAt < since)
    )
      add("No recent attributed activity");
    const times = repairs.get(app.id) ?? [];
    if (times.length) {
      add("Setup repairs", times.length);
      add(
        "Repairs before first success",
        times.filter(
          (t) =>
            !firstSuccess ||
            t < +(firstSuccess.finishedAt ?? firstSuccess.createdAt),
        ).length,
      );
    }
    const failed = new Set<string>();
    for (const a of attempts) {
      if (a.createdAt < since) continue;
      const source = sources.get(a.id);
      add(
        source === "codex-mcp"
          ? "Codex publishes"
          : source === "portal-ui"
            ? "Website publishes"
            : "Unattributed publishes",
      );
      if (!a.actorUserId) add("No recorded actor");
      else
        add(
          administrative.has(a.actorUserId)
            ? "Administrator publishes"
            : "Non-admin publishes",
        );
      if (a.githubWorkflowRunId) add("Linked GitHub runs");
      if (a.status === "FAILED" && a.errorSummary) {
        if (failed.has(a.errorSummary)) add("Repeated errors");
        failed.add(a.errorSummary);
      }
    }
    if (
      last?.status === "FAILED" &&
      last.createdAt >= since &&
      app.publishStatus === "FAILED"
    )
      attention.push({
        appId: app.id,
        name: app.appName,
        attemptId: last.id,
        runId: last.githubWorkflowRunId,
        cohort,
      });
  }
  for (const group of Object.values(segments)) {
    if (group["First attempts"])
      group["First-attempt success (%)"] = Math.round(
        (100 * (group["First attempts successful"] ?? 0)) /
          group["First attempts"],
      );
    if (group["Imported records"])
      group["Imports prepared (%)"] = Math.round(
        (100 * (group["Prepared imports"] ?? 0)) / group["Imported records"],
      );
  }
  const onboarding = [...firstApp].flatMap(([id, time]) => {
    const start = firstLogin.get(id);
    return time >= +since && start && start <= time ? [time - start] : [];
  });
  return {
    since: since.toISOString(),
    segments,
    metrics,
    attention,
    alerts,
    drafts,
    medianMinutesToFirstApp: median(onboarding),
    loginSample: onboarding.length,
    medianMinutesToPublish: median(publishTimes),
    publishSample: publishTimes.length,
    coverage:
      "30 days of portal records. Owner roles are current. Test names are estimates. Activity excludes hosted app visits. Medians include completed journeys for newly created apps. Support drafts do not confirm ticket submission. Push-only deployments may be absent.",
  };
}
