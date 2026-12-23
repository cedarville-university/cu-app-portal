import { registerExperience } from "./tools/experience";
import { registerBackupTools } from "./tools/backups";
import { registerImportTools } from "./tools/imports";
import { registerGetMyProfileTool } from "./tools/get-my-profile";
import { registerSetMyGitHubUsernameTool } from "./tools/set-my-github-username";
import { registerListAppTemplatesTool } from "./tools/list-app-templates";
import { registerListMyAppsTool } from "./tools/list-my-apps";
import { registerCreateAppTool } from "./tools/create-app";
import { registerGetAppTool } from "./tools/get-app";
import { registerMcpSharingTools } from "./tools/mcp-sharing";
import { registerMcpCallbackTool } from "./tools/register-mcp-callback";
import { registerSetAppSecurityFindingReviewedTool } from "./tools/set-app-security-finding-reviewed";
import { registerGetAppSecurityReviewTool } from "./tools/get-app-security-review";
import { registerRequestGitHubAccessTool } from "./tools/request-github-access";
import { registerPublishAppToAzureTool } from "./tools/publish-app-to-azure";
import { registerGetPublishStatusTool } from "./tools/get-publish-status";
import { registerRepairPublishingSetupTool } from "./tools/repair-publishing-setup";
import { registerAddAppDatabaseTool } from "./tools/add-app-database";
import { registerRefreshAppStatusTool } from "./tools/refresh-app-status";
import { registerGetAppDiagnosticsTool } from "./tools/get-app-diagnostics";
import { registerRestartAppTool } from "./tools/restart-app";
import { registerVerifyAppDatabaseTool } from "./tools/verify-app-database";
import { registerRetryPublishTool } from "./tools/retry-publish";
import { registerGetAppEnvironmentTool } from "./tools/get-app-environment";
import { registerSetAppEnvironmentTool } from "./tools/set-app-environment";
import { registerAdminListAppsTool } from "./tools/admin-list-apps";
import { registerAdminDebugAppTool } from "./tools/admin-debug-app";
import { registerAdminFindUsersTool } from "./tools/admin-find-users";
import { registerAdminGetAppLogsTool } from "./tools/admin-get-app-logs";
import type { PortalMcpServer, PortalMcpToolContext } from "./server";

export const PORTAL_MCP_SERVER_VERSION = "1.13.1";
export const PORTAL_CATALOG_REVISION = "2026-12-23.automatic-backups";
export const PORTAL_MCP_PROTOCOL_VERSION = "2026-07-28";

// The inventory and registration order travel together. Protocol-level tests
// compare actual discovery with this inventory, not a second hand-kept count.
const registrations = [
  {names:["get_launch_guide","admin_launch_experience"],register:registerExperience},
  { names: ["adopt_existing_app", "get_app_import_status", "review_imported_app_login", "prepare_imported_app", "verify_imported_app"], register: registerImportTools },
  { names: ["get_my_profile"], register: registerGetMyProfileTool },
  { names: ["set_my_github_username"], register: registerSetMyGitHubUsernameTool },
  { names: ["list_app_templates"], register: registerListAppTemplatesTool },
  { names: ["list_my_apps"], register: registerListMyAppsTool },
  { names: ["create_app"], register: registerCreateAppTool },
  { names: ["get_app"], register: registerGetAppTool },
  { names: ["list_mcp_access", "search_mcp_groups", "grant_mcp_access", "revoke_mcp_access"], register: registerMcpSharingTools },
  { names: ["register_mcp_callback"], register: registerMcpCallbackTool },
  { names: ["get_app_security_review"], register: registerGetAppSecurityReviewTool },
  { names: ["set_app_security_finding_reviewed"], register: registerSetAppSecurityFindingReviewedTool },
  { names: ["request_github_access"], register: registerRequestGitHubAccessTool },
  { names: ["publish_app_to_azure"], register: registerPublishAppToAzureTool },
  { names: ["get_publish_status"], register: registerGetPublishStatusTool },
  { names: ["repair_publishing_setup"], register: registerRepairPublishingSetupTool },
  { names: ["add_app_database"], register: registerAddAppDatabaseTool },
  { names: ["refresh_app_status"], register: registerRefreshAppStatusTool },
  { names: ["get_app_diagnostics"], register: registerGetAppDiagnosticsTool },
  { names: ["restart_app"], register: registerRestartAppTool },
  { names: ["verify_app_database"], register: registerVerifyAppDatabaseTool },
  { names: ["request_app_database_backup", "set_app_database_backup_schedule", "list_app_database_backups", "get_app_database_backup_download"], register: registerBackupTools },
  { names: ["retry_publish"], register: registerRetryPublishTool },
  { names: ["get_app_environment"], register: registerGetAppEnvironmentTool },
  { names: ["set_app_environment"], register: registerSetAppEnvironmentTool },
  { names: ["admin_list_apps"], register: registerAdminListAppsTool },
  { names: ["admin_debug_app"], register: registerAdminDebugAppTool },
  { names: ["admin_find_users"], register: registerAdminFindUsersTool },
  { names: ["admin_get_app_logs"], register: registerAdminGetAppLogsTool },
] as const;

export const PORTAL_TOOL_NAMES = Object.freeze(registrations.flatMap(entry => [...entry.names]));

export function registerPortalToolCatalog(server: PortalMcpServer, context: PortalMcpToolContext) {
  for (const entry of registrations) entry.register(server, context);
}
