import { recordAuditEvent } from "@/lib/audit";
import { refreshCategory } from "./refresh-error";
import { prisma } from "@/lib/db";
import { isFreshDependencyReview, savedDependencyObservation, type DependencyObservation } from "./results";
import { readDependencyReview } from "./update-service";

type Repository = { owner: string; name: string };
const refreshing = new Map<string, Promise<DependencyObservation>>();

function dependencyReviewKey(appRequestId: string, repository: string) {
  return { appRequestId, repository: repository.toLowerCase() };
}

export function getDependencyReviewRecord(appRequestId: string, repository: string) {
  return prisma.appDependencyReview.findUnique({
    where: { appRequestId_repository: dependencyReviewKey(appRequestId, repository) },
    select: { dependency: true, lastFindingAt: true },
  });
}

export async function getDependencyReviewTime(appRequestId: string, repository: string) {
  const saved = await prisma.appDependencyReview.findUnique({
    where: { appRequestId_repository: dependencyReviewKey(appRequestId, repository) },
    select: { checkedAt: true },
  });
  return saved?.checkedAt.toISOString() ?? null;
}

export class DependencyRefreshTimedOut extends Error {name="TimeoutError";}

export async function refreshDependencyReview(
  appRequestId: string,
  repositoryUrl: string,
  repository: Repository,
  force: boolean,
) {
  if (!force) {
    const saved = savedDependencyObservation(await getDependencyReviewRecord(appRequestId, repositoryUrl));
    if (saved && isFreshDependencyReview(saved, Date.now())) return saved;
  }

  const identity = dependencyReviewKey(appRequestId, repositoryUrl);
  const key = JSON.stringify(identity);
  const inProgress = refreshing.get(key);
  if (inProgress) return inProgress;

  const refresh = (async () => {
    const deadline = AbortSignal.timeout(10_000);
    const controller = new AbortController();
    try {
      const signal=AbortSignal.any([deadline,controller.signal]);
      const dependency = await readDependencyReview(repository, signal).catch(async error=>{
        if(signal.aborted || refreshCategory(error)!=="TEMPORARY") throw error;
        await new Promise(resolve=>setTimeout(resolve,400));
        signal.throwIfAborted();
        return readDependencyReview(repository,signal);
      });
      deadline.throwIfAborted();
      const checkedAt = new Date(dependency.checkedAt);
      const saved = await prisma.appDependencyReview.upsert({
        where: { appRequestId_repository: identity },
        create: { ...identity, checkedAt, dependency },
        update: { checkedAt, dependency },
        select: { dependency: true, lastFindingAt: true },
      });
      // Another process may already have stored a later GitHub check.
      const accepted = savedDependencyObservation(saved);
      if (!accepted) throw new Error("The saved GitHub review could not be read.");
      return accepted;
    } catch (error) {
      await recordAuditEvent("DEPENDENCY_REFRESH_FAILED",{requestId:appRequestId,category:deadline.aborted?"TIMEOUT":refreshCategory(error)});
      if (deadline.aborted) throw new DependencyRefreshTimedOut("GitHub review timed out");
      throw error;
    } finally {
      controller.abort();
    }
  })();
  refreshing.set(key, refresh);
  try {
    return await refresh;
  } finally {
    refreshing.delete(key);
  }
}
