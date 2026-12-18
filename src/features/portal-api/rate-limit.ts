import { prisma } from "@/lib/db";
import { PortalApiError } from "./errors";

export const PORTAL_API_RATE_LIMITS = {
  adopt_existing_app: { limit: 3, windowSeconds: 3600 },
  prepare_imported_app: { limit: 6, windowSeconds: 3600 },
  verify_imported_app: { limit: 10, windowSeconds: 3600 },
  review_imported_app_login: { limit: 10, windowSeconds: 3600 },
  change_mcp_access: { limit: 20, windowSeconds: 600 },
  register_mcp_callback: { limit: 6, windowSeconds: 600 },
  set_app_security_finding_reviewed: { limit: 60, windowSeconds: 600 },
  read: { limit: 120, windowSeconds: 600 },
  create_app: { limit: 3, windowSeconds: 3600 },
  request_github_access: { limit: 10, windowSeconds: 3600 },
  publish_app_to_azure: { limit: 6, windowSeconds: 3600 },
  repair_publishing_setup: { limit: 3, windowSeconds: 3600 },
  add_app_database: { limit: 3, windowSeconds: 3600 },
  refresh_app_status: { limit: 20, windowSeconds: 600 },
  retry_publish: { limit: 6, windowSeconds: 3600 },
  set_app_environment: { limit: 10, windowSeconds: 3600 },
  set_my_github_username: { limit: 10, windowSeconds: 3600 },
} as const;

export type PortalRateLimitAction = keyof typeof PORTAL_API_RATE_LIMITS;
export type PortalRateLimitPolicy = { limit: number; windowSeconds: number };
export type PortalApiRateLimits = Record<PortalRateLimitAction, PortalRateLimitPolicy>;

export interface PortalRateLimitTransaction {
  advisoryLock(actorUserId: string, action: PortalRateLimitAction): Promise<void>;
  deleteExpired(actorUserId: string, action: PortalRateLimitAction, now: Date): Promise<void>;
  countSince(actorUserId: string, action: PortalRateLimitAction, since: Date): Promise<number>;
  oldestSince(
    actorUserId: string,
    action: PortalRateLimitAction,
    since: Date,
  ): Promise<{ createdAt: Date } | null>;
  create(event: { actorUserId: string; action: PortalRateLimitAction; createdAt: Date; expiresAt: Date }): Promise<void>;
}

export interface PortalRateLimitDatabase {
  $transaction<TResult>(
    callback: (transaction: PortalRateLimitTransaction) => Promise<TResult>,
  ): Promise<TResult>;
}

type PrismaRateLimitTransaction = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  portalApiRateLimitEvent: {
    deleteMany(args: {
      where: { actorUserId: string; action: string; expiresAt: { lte: Date } };
    }): Promise<unknown>;
    count(args: {
      where: { actorUserId: string; action: string; createdAt: { gte: Date } };
    }): Promise<number>;
    findFirst(args: {
      where: { actorUserId: string; action: string; createdAt: { gte: Date } };
      select: { createdAt: true };
      orderBy: { createdAt: "asc" };
    }): Promise<{ createdAt: Date } | null>;
    create(args: {
      data: { actorUserId: string; action: string; createdAt: Date; expiresAt: Date };
    }): Promise<unknown>;
  };
};

type PrismaRateLimitClient = {
  $transaction<TResult>(
    callback: (transaction: PrismaRateLimitTransaction) => Promise<TResult>,
  ): Promise<TResult>;
};

const rateLimitOverrideNames: Record<PortalRateLimitAction, string> = {
  adopt_existing_app: "PORTAL_MCP_RATE_IMPORT_MAX",
  prepare_imported_app: "PORTAL_MCP_RATE_PREPARE_MAX",
  verify_imported_app: "PORTAL_MCP_RATE_VERIFY_IMPORT_MAX",
  review_imported_app_login: "PORTAL_MCP_RATE_LOGIN_REVIEW_MAX",
  change_mcp_access: "PORTAL_MCP_RATE_ACCESS_MAX",
  register_mcp_callback: "PORTAL_MCP_RATE_CALLBACK_MAX",
  set_app_security_finding_reviewed: "PORTAL_MCP_RATE_FINDING_REVIEW_MAX",
  read: "PORTAL_MCP_RATE_READ_MAX",
  create_app: "PORTAL_MCP_RATE_CREATE_MAX",
  request_github_access: "PORTAL_MCP_RATE_GITHUB_ACCESS_MAX",
  publish_app_to_azure: "PORTAL_MCP_RATE_PUBLISH_MAX",
  repair_publishing_setup: "PORTAL_MCP_RATE_REPAIR_MAX",
  add_app_database: "PORTAL_MCP_RATE_DATABASE_MAX",
  refresh_app_status: "PORTAL_MCP_RATE_REFRESH_MAX",
  retry_publish: "PORTAL_MCP_RATE_RETRY_MAX",
  set_app_environment: "PORTAL_MCP_RATE_ENVIRONMENT_MAX",
  set_my_github_username: "PORTAL_MCP_RATE_PROFILE_MAX",
};

export function loadPortalApiRateLimits(
  env: Record<string, string | undefined> = process.env,
): PortalApiRateLimits {
  return Object.fromEntries(
    (Object.keys(PORTAL_API_RATE_LIMITS) as PortalRateLimitAction[]).map((action) => {
      const defaultPolicy = PORTAL_API_RATE_LIMITS[action];
      const configured = env[rateLimitOverrideNames[action]];
      if (configured === undefined || configured === "") return [action, { ...defaultPolicy }];

      const limit = Number(configured);
      if (!Number.isInteger(limit) || limit <= 0 || limit > defaultPolicy.limit) {
        throw new Error(
          `${rateLimitOverrideNames[action]} must be a positive integer no greater than ${defaultPolicy.limit}.`,
        );
      }
      return [action, { limit, windowSeconds: defaultPolicy.windowSeconds }];
    }),
  ) as PortalApiRateLimits;
}

export function createPrismaPortalRateLimitDatabase(
  client: PrismaRateLimitClient,
): PortalRateLimitDatabase {
  return {
    $transaction(callback) {
      return client.$transaction(async (transaction) =>
      callback({
        async advisoryLock(actorUserId, action) {
          await transaction.$executeRaw`
            SELECT pg_advisory_xact_lock(hashtextextended(${`${actorUserId}:${action}`}, 0))
          `;
        },
        async deleteExpired(actorUserId, action, now) {
          await transaction.portalApiRateLimitEvent.deleteMany({
            where: { actorUserId, action, expiresAt: { lte: now } },
          });
        },
        countSince(actorUserId, action, since) {
          return transaction.portalApiRateLimitEvent.count({
            where: { actorUserId, action, createdAt: { gte: since } },
          });
        },
        oldestSince(actorUserId, action, since) {
          return transaction.portalApiRateLimitEvent.findFirst({
            where: { actorUserId, action, createdAt: { gte: since } },
            select: { createdAt: true },
            orderBy: { createdAt: "asc" },
          });
        },
        async create(event) {
          await transaction.portalApiRateLimitEvent.create({ data: event });
        },
      }),
      );
    },
  };
}

const defaultDatabase = createPrismaPortalRateLimitDatabase(
  prisma as unknown as PrismaRateLimitClient,
);

export async function claimPortalRateLimit(
  actorUserId: string,
  action: PortalRateLimitAction,
  now = new Date(),
  db: PortalRateLimitDatabase = defaultDatabase,
): Promise<void> {
  const policy = loadPortalApiRateLimits()[action];
  const windowStart = new Date(now.getTime() - policy.windowSeconds * 1000);
  const windowEnd = new Date(now.getTime() + policy.windowSeconds * 1000);

  await db.$transaction(async (transaction) => {
    await transaction.advisoryLock(actorUserId, action);
    await transaction.deleteExpired(actorUserId, action, now);

    const count = await transaction.countSince(actorUserId, action, windowStart);
    if (count >= policy.limit) {
      const oldest = await transaction.oldestSince(actorUserId, action, windowStart);
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(((oldest?.createdAt.getTime() ?? now.getTime()) + policy.windowSeconds * 1000 - now.getTime()) / 1000),
      );
      throw new PortalApiError(
        "RATE_LIMITED",
        "Too many requests. Try again after the retry period.",
        retryAfterSeconds,
      );
    }

    await transaction.create({
      actorUserId,
      action,
      createdAt: now,
      expiresAt: windowEnd,
    });
  });
}
