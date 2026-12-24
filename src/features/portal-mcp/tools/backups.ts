import { localRestoreGuide } from "@/features/database-backups/local-restore";
import type { z } from "zod/v3";
import { getPortalApiOrigin } from "@/features/portal-api/config";
import {
  downloadInput,
  downloadPath,
  downloadRecord,
  listBackupsForPortal,
  listInput,
  requestDatabaseBackup,
  requestInput,
  scheduleInput,
  setDatabaseBackupSchedule,
} from "@/features/database-backups/service";
import {
  portalMcpInputSchema,
  portalToolFailure,
  portalToolSuccess,
} from "../result";
import type { PortalMcpServer, PortalMcpToolContext } from "../server";

export function registerBackupTools(
  server: PortalMcpServer,
  context: PortalMcpToolContext,
) {
  function register<S extends z.ZodTypeAny>(
    name: string,
    title: string,
    description: string,
    schema: S,
    readOnlyHint: boolean,
    execute: (
      userId: string,
      input: z.output<S>,
    ) => Promise<Record<string, unknown>>,
  ) {
    server.registerTool(
      name,
      {
        title,
        description,
        inputSchema: portalMcpInputSchema(schema),
        annotations: {
          readOnlyHint,
          destructiveHint: false,
          openWorldHint: true,
        },
      },
      async (raw: z.input<S>) => {
        try {
          const input = schema.parse(raw);
          const actor = context.actor.userId;
          await context.claimPortalRateLimit(actor, "read");
          const data = await execute(actor, input);
          return portalToolSuccess(
            JSON.parse(JSON.stringify(data)),
            title + " completed.",
          );
        } catch (error) {
          return portalToolFailure(error);
        }
      },
    );
  }
  register(
    "request_app_database_backup",
    "Queue a database backup",
    "Queue one encrypted PostgreSQL backup on explicit request. Owners can back up their apps. Portal administrators can request an audited maintenance backup for another owner without download, key or scheduling privileges. Reuse the UUID for retries.",
    requestInput,
    false,
    (actor, input) =>
      requestDatabaseBackup(actor, input, context.actor.isAdmin),
  );
  register(
    "set_app_database_backup_schedule",
    "Save daily backup schedule",
    "Owner only. Set a daily HH:mm UTC time. Use enabled=false to pause. Requires explicit intent and a UUID per change.",
    scheduleInput,
    false,
    setDatabaseBackupSchedule,
  );
  register(
    "list_app_database_backups",
    "List database backups",
    "Owners see their schedule and backup history. For other apps portal administrators see only receipts for their own maintenance requests. Follow nextCursor for older results.",
    listInput,
    true,
    (actor, input) => listBackupsForPortal(actor, input, context.actor.isAdmin),
  );
  register(
    "get_app_database_backup_download",
    "Get backup download",
    "Owner only. Open the returned CU Launch URL while signed in to download an encrypted archive. Open recoveryUrl for owner verification and key download. Use localRestore for Windows, macOS or Linux installation, SHA-256 verification, decryption and isolated local PostgreSQL restore commands. Keep keys and contents out of chat.",
    downloadInput,
    true,
    async (actor, input) => {
      const { digest, expiresAt, postgresVersion, extensions, snapshotAt } =
        await downloadRecord(actor, input);
      return {
        digest,
        expiresAt,
        postgresVersion,
        extensions,
        localRestore: localRestoreGuide(input.backupId, snapshotAt),
        recoveryUrl:
          getPortalApiOrigin() +
          downloadPath(input.appId, input.backupId) +
          "/key",
        downloadUrl:
          getPortalApiOrigin() + downloadPath(input.appId, input.backupId),
      };
    },
  );
}
