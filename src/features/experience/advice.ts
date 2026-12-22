export const planning = [
  [
    "Application structure",
    "Use a single root Next.js or Express app on Node 24, FastAPI on Python 3.14, or a supported Python static site. Check build, start and dependency compatibility before importing.",
  ],
  [
    "Sign-in and permissions",
    "Choose Cedarville sign-in for private sites. Enforce department, group and editor permissions on the server. Ask IT for access to institutional data before using it.",
  ],
  [
    "Integrations",
    "For Canvas, SharePoint, Kuali or student records, request the minimum fields and permissions from IT. Include the business purpose, data owner, expected volume and read or write needs.",
  ],
  [
    "Storage and recovery",
    "Use managed PostgreSQL for persistent records. Plan durable file storage separately with IT. Confirm backup retention and request a restore test before relying on recovery. A CSV export may omit relationships and attachments.",
  ],
  [
    "Operations",
    "Choose a maintainer and backup owner. For scheduled work, check WebJob installation, schedule, last successful execution and alerts independently of the website deployment.",
  ],
  [
    "ChatGPT connections",
    "Check MCP identity enrollment, deployment, callback registration and workspace approval separately. Verify an authenticated tool call after connecting.",
  ],
  [
    "Sign-in recovery",
    "Start a fresh sign-in from the portal in one tab with your Cedarville account. If it fails again, send IT the time and support reference. Never include cookies or tokens.",
  ],
] as const;

export const sharing = [
  [
    "Use the app",
    "Configure access in the application or MCP access settings. Verify access with an intended user.",
    "overview",
  ],
  [
    "Manage the app",
    "Invite a collaborator to help manage the app in CU Launch.",
    "collaborators",
  ],
  [
    "Edit source code",
    "Check GitHub access and accept the repository invitation.",
    "repository",
  ],
  [
    "Share a short address",
    "Copy or configure the launch link. Sharing a URL grants no permissions.",
    "overview",
  ],
  [
    "Help others discover it",
    "Manage the Cedarville Apps directory listing separately from sign-in permissions.",
    "listing",
  ],
] as const;

export function supportDraft(name: string, reference: string, issue: string) {
  return [
    `CU Launch assistance for ${name}`,
    `Support reference ${reference}`,
    issue,
    "Business purpose and affected users — ",
    "Requested service, data and permissions — ",
    "When it occurred and steps tried — ",
    "Please exclude secrets and personal records.",
  ].join("\n");
}

const rules = [
  [
    /no matching distribution|could not find a version|npm (?:err!|error) (?:code )?(?:ERESOLVE|ETARGET|E404)|eresolve|dependency resolution|no solution found/i,
    "DEPENDENCIES",
    "Check dependency versions against the Azure runtime and reproduce a clean install. For Python check binary wheel availability.",
    "owner",
  ],
  [
    /migration.*(?:failed|error)|prisma migrate.*failed|P30\d\d/i,
    "MIGRATION",
    "Review the failing migration and database permissions. Preserve production data and verify a backup before changes.",
    "owner",
  ],
  [
    /startup.*(?:failed|error)|missing startup|health check.*fail|did not respond|failed to start/i,
    "STARTUP",
    "Check the startup command, listening port and runtime settings in App health.",
    "owner",
  ],
  [
    /type error|build failed|failed to compile|ts\d{4}|syntaxerror/i,
    "BUILD",
    "Run the production build locally and correct compiler errors before pushing.",
    "owner",
  ],
  [
    /owner access could not be verified|temporarily unavailable|timed out|rate limit/i,
    "TRANSIENT",
    "Wait a few minutes, then refresh status before retrying once.",
    "retry",
  ],
  [
    /operator action|enroll|mcp identity/i,
    "ENROLLMENT",
    "Ask IT to verify the MCP identity, owner and approved client registration.",
    "admin",
  ],
  [
    /github.*(permission|access|403)|resource not accessible/i,
    "GITHUB",
    "Ask IT to verify the GitHub App installation and repository permissions.",
    "admin",
  ],
  [
    /aadsts|federated.*(?:failed|missing)|azure login.*failed|oidc.*error/i,
    "AZURE_IDENTITY",
    "Ask IT to verify the Azure deployment identity and federation.",
    "admin",
  ],
  [
    /administrator|permission is missing|credentials are out of date/i,
    "ACCESS",
    "Ask IT to check Azure and Microsoft Entra permissions and publishing credentials.",
    "admin",
  ],
  [
    /setup (?:failed|needs|must)|provisioning failed/i,
    "SETUP",
    "Review the failed prerequisite below. Repair only after checking that the cause is repairable.",
    "owner",
  ],
] as const;

export function diagnose(evidence: string) {
  const [, code, action, actor] = rules.find(([pattern]) =>
    pattern.test(evidence),
  ) ?? [
    null,
    "UNKNOWN",
    "Inspect the failed workflow and app health. Ask IT for help if the cause remains unclear.",
    "owner",
  ];
  return {
    code,
    action,
    retryable: actor === "retry",
    ownerActionRequired: actor === "owner",
    administratorActionRequired: actor === "admin",
  };
}
