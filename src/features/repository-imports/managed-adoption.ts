import { prisma } from "@/lib/db";
import type { ImportActor } from "./service";
import { repositoryImportInputError } from "./errors";

type Source = { owner: string; name: string };

function adoptionDenied() {
  return repositoryImportInputError("Ask the CU Launch owner for access or use local upload with code you control.");
}

// An installation's repository access is independent of the portal actor's.
// Never pick an arbitrary owner if the legacy database has duplicate bindings.
export async function resolveManagedAdoption(
  actor: ImportActor,
  source: Source,
  db: Pick<typeof prisma, "appRequest"> = prisma,
) {
  const apps = await db.appRequest.findMany({
    where: {
      repositoryOwner: { equals: source.owner, mode: "insensitive" },
      repositoryName: { equals: source.name, mode: "insensitive" },
    },
    select: {
      id: true,
      userId: true,
      collaborators: { where: { userId: actor.userId }, select: { userId: true } },
    },
    take: 2,
  });
  if (apps.length > 1) throw adoptionDenied();
  const app = apps[0];
  if (!actor.isAdmin && (!app || (app.userId !== actor.userId && !app.collaborators.length))) {
    throw adoptionDenied();
  }
  return app ? { requestId: app.id, existingApp: true as const } : null;
}
