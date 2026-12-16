import { Prisma, type RepositoryAccessStatus } from "@prisma/client";
import { enrichAuditDetails, type AuditContextDb } from "@/lib/audit-context";
import { prisma } from "@/lib/db";
import {
  parseGitHubUsername,
  parseRepositoryAccessActorUsername,
} from "./access";

type ActorAccessDb = AuditContextDb & {
  repositoryAccessGrant: {
    findUnique(args: Prisma.RepositoryAccessGrantFindUniqueArgs): Promise<GrantOutcome | null>;
  };
  auditLog: {
    findFirst(
      args: Prisma.AuditLogFindFirstArgs,
    ): Promise<{ event: string; details: Prisma.JsonValue } | null>;
    create(args: Prisma.AuditLogCreateArgs): Promise<unknown>;
  };
};

type ActorAccessInput = {
  requestId: string;
  actorUserId: string;
  githubUsername: string | null;
  legacyStatus: RepositoryAccessStatus;
  legacyNote: string | null;
};

export type ActorRepositoryAccess = {
  status: RepositoryAccessStatus;
  note: string | null;
};

type RepositoryAccessOutcomeStatus = Extract<
  RepositoryAccessStatus,
  "INVITED" | "GRANTED" | "FAILED"
>;

function repositoryAccessSummary(
  status: RepositoryAccessOutcomeStatus,
  githubUsername: string,
) {
  const actorUsername = parseGitHubUsername(githubUsername);

  switch (status) {
    case "INVITED":
      return `GitHub invited @${actorUsername} to this repository.`;
    case "GRANTED":
      return `GitHub access is ready for @${actorUsername}.`;
    case "FAILED":
      return `GitHub could not confirm repository access for @${actorUsername}. Check the username and try again.`;
  }
}

function detailsObject(details: Prisma.JsonValue) {
  return details && typeof details === "object" && !Array.isArray(details)
    ? details
    : null;
}

function outcomeFromAudit(
  audit: { event: string; details: Prisma.JsonValue } | null,
  githubUsername: string,
): ActorRepositoryAccess | null {
  const details = audit ? detailsObject(audit.details) : null;
  if (!audit || !details) return null;

  const recordedUsername = details.githubUsername;
  if (
    typeof recordedUsername !== "string" ||
    recordedUsername.toLowerCase() !== githubUsername.toLowerCase()
  ) {
    return null;
  }

  const status =
    (audit.event === "REPOSITORY_ACCESS_FAILED" || audit.event === "REPOSITORY_ACCESS_CONFIRMATION_FAILED")
      ? "FAILED"
      : details.accessStatus === "INVITED" ||
          details.accessStatus === "GRANTED"
        ? details.accessStatus
        : null;

  return status
    ? { status, note: repositoryAccessSummary(status, githubUsername) }
    : null;
}

function legacyOutcome(
  input: ActorAccessInput,
  githubUsername: string,
): ActorRepositoryAccess {
  if (
    input.legacyStatus !== "INVITED" &&
    input.legacyStatus !== "GRANTED" &&
    input.legacyStatus !== "FAILED"
  ) {
    return { status: "NOT_REQUESTED", note: null };
  }

  const legacyUsername = parseRepositoryAccessActorUsername(input.legacyNote);
  if (legacyUsername?.toLowerCase() !== githubUsername.toLowerCase()) {
    return { status: "NOT_REQUESTED", note: null };
  }

  return {
    status: input.legacyStatus,
    note: repositoryAccessSummary(input.legacyStatus, githubUsername),
  };
}

const accessEvents = [
  "REPOSITORY_ACCESS_SUCCEEDED", "REPOSITORY_ACCESS_FAILED",
  "REPOSITORY_ACCESS_CONFIRMATION_SUCCEEDED", "REPOSITORY_ACCESS_CONFIRMATION_FAILED",
];

type GrantOutcome = {
  status: "PENDING" | RepositoryAccessOutcomeStatus;
  revokedAt: Date | null;
  revocationRequestedAt: Date | null;
};

function outcomeFromGrant(grant: GrantOutcome, githubUsername: string): ActorRepositoryAccess {
  if (grant.revokedAt || grant.revocationRequestedAt || grant.status === "PENDING") {
    return { status: "NOT_REQUESTED", note: null };
  }
  return { status: grant.status, note: repositoryAccessSummary(grant.status, githubUsername) };
}

// Read the page's current grants once. Older apps may have only audit data.
// DISTINCT ON returns at most one historic outcome per missing app.
export async function batchRepositoryAccessForActor(
  actorUserId: string,
  githubUsername: string | null,
  apps: Array<{ id: string; repositoryAccessStatus: RepositoryAccessStatus; repositoryAccessNote: string | null }>,
): Promise<ActorRepositoryAccess[]> {
  if (!githubUsername || !apps.length) return apps.map(() => ({ status: "NOT_REQUESTED", note: null }));
  const name = githubUsername.trim().toLowerCase();
  const grants = await prisma.repositoryAccessGrant.findMany({
    where: { actorUserId, githubUsername: name, appRequestId: { in: apps.map(app => app.id) } },
    select: { appRequestId: true, status: true, revokedAt: true, revocationRequestedAt: true },
  });
  const current = new Map(grants.map(grant => [grant.appRequestId, outcomeFromGrant(grant, name)]));
  const missing = apps.filter(app => !current.has(app.id)).map(app => app.id);
  if (missing.length) {
    const audits = await prisma.$queryRaw<Array<{ requestId: string; event: string; details: Prisma.JsonValue }>>`
      SELECT DISTINCT ON ("details"->>'requestId') "details"->>'requestId' AS "requestId", "event", "details"
      FROM "AuditLog" WHERE "event" IN (${Prisma.join(accessEvents)})
        AND "details"->>'actorUserId' = ${actorUserId}
        AND "details"->>'requestId' IN (${Prisma.join(missing)})
      ORDER BY "details"->>'requestId', "createdAt" DESC, "id" DESC
    `;
    for (const audit of audits) {
      const outcome = outcomeFromAudit(audit, name);
      if (outcome) current.set(audit.requestId, outcome);
    }
  }
  return apps.map(app => current.get(app.id) ?? legacyOutcome({
    requestId: app.id, actorUserId, githubUsername: name,
    legacyStatus: app.repositoryAccessStatus, legacyNote: app.repositoryAccessNote,
  }, name));
}

export async function resolveRepositoryAccessForActor(
  input: ActorAccessInput,
  db: ActorAccessDb = prisma,
): Promise<ActorRepositoryAccess> {
  if (!input.githubUsername) {
    return { status: "NOT_REQUESTED", note: null };
  }

  const githubUsername = input.githubUsername.trim().toLowerCase();
  const grant = await db.repositoryAccessGrant.findUnique({
    where: {
      appRequestId_actorUserId_githubUsername: {
        appRequestId: input.requestId, actorUserId: input.actorUserId, githubUsername,
      },
    },
    select: { status: true, revokedAt: true, revocationRequestedAt: true },
  });
  if (grant) return outcomeFromGrant(grant, githubUsername);

  const audit = await db.auditLog.findFirst({
    where: {
      event: {
        in: accessEvents,
      },
      AND: [
        { details: { path: ["requestId"], equals: input.requestId } },
        { details: { path: ["actorUserId"], equals: input.actorUserId } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { event: true, details: true },
  });

  return (
    outcomeFromAudit(audit, input.githubUsername) ??
    legacyOutcome(input, input.githubUsername)
  );
}

export async function persistRepositoryAccessOutcome(
  input: {
    requestId: string;
    actorUserId: string;
    githubUsername: string;
    status: RepositoryAccessOutcomeStatus;
    supportReference: string;
    source: string;
    accessPurpose?: "invitation" | "confirmation";
    correlationKey?: string;
    idempotencyKey?: string;
  },
  db: ActorAccessDb = prisma,
) {
  const githubUsername = parseGitHubUsername(input.githubUsername);
  const safeSummary = repositoryAccessSummary(input.status, githubUsername);

  await db.auditLog.create({
    data: {
      event:
        input.accessPurpose === "confirmation"
          ? (input.status === "FAILED" ? "REPOSITORY_ACCESS_CONFIRMATION_FAILED" : "REPOSITORY_ACCESS_CONFIRMATION_SUCCEEDED")
          : (input.status === "FAILED" ? "REPOSITORY_ACCESS_FAILED" : "REPOSITORY_ACCESS_SUCCEEDED"),
      details: await enrichAuditDetails({
        requestId: input.requestId,
        actorUserId: input.actorUserId,
        githubUsername,
        accessStatus: input.status,
        safeSummary,
        supportReference: input.supportReference,
        source: input.source,
        ...(input.accessPurpose ? { accessPurpose: input.accessPurpose } : {}),
        ...(input.correlationKey ? { correlationKey: input.correlationKey } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
      }, db) as Prisma.InputJsonObject,
    },
  });
}

export function buildSafeRepositoryAccessNote(
  status: RepositoryAccessOutcomeStatus,
  githubUsername: string,
) {
  return repositoryAccessSummary(status, githubUsername);
}
