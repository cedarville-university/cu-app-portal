import { z } from "zod/v3";
import { validateAppDirectoryToken } from "@/features/app-directory/auth";
import { loadAppDirectoryConfig } from "@/features/app-directory/config";
import {
  claimRelease,
  completeRelease,
} from "@/features/database-backups/key-release";

const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("claim") }).strict(),
  z
    .object({
      action: z.literal("complete"),
      id: z.string().cuid(),
      wrapped: z
        .string()
        .regex(/^[A-Za-z0-9+/]{512}$/)
        .nullable(),
    })
    .strict(),
]);
const headers = { "Cache-Control": "private, no-store" };
const status = (status: number) => new Response(null, { status, headers });
export async function POST(request: Request) {
  try {
    const config = loadAppDirectoryConfig();
    if (!config || !process.env.BACKUP_KEY_JOB_IDENTITY) return status(403);
    const identity = await validateAppDirectoryToken(
      request.headers.get("authorization"),
      config,
    );
    if (
      identity.objectId + "/" + identity.clientId !==
      process.env.BACKUP_KEY_JOB_IDENTITY
    )
      return status(403);
  } catch {
    return status(403);
  }
  try {
    const data = input.parse(await request.json());
    if (data.action === "claim") {
      const claim = await claimRelease();
      return claim ? Response.json(claim, { headers }) : status(204);
    }
    await completeRelease(data.id, data.wrapped);
    return status(204);
  } catch {
    return status(409);
  }
}
