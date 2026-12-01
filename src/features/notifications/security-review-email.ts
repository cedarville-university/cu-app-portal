import { appDetailsSectionHref } from "@/features/app-details/sections";
import { parseGitHubRepositoryUrl } from "@/features/repository-imports/repo-url";
import { checkNames, type ReviewResults } from "@/features/security-review/results";
import { renderNotificationEmail } from "./templates";

export type SecurityReviewDigestApp = {
  id: string;
  name: string;
  repository: string;
  checkedAt: Date;
  results: ReviewResults;
};

export function isCritical(finding: { severity: string }) {
  return finding.severity.trim().toLowerCase() === "critical";
}

const checkActions: Record<string, string> = {
  dependency: "Check which software needs an update in the version of your app that people use.",
  secret: "Check this promptly. Replace any exposed passwords or access keys and remove them from your app.",
  access: "Check that only the right people can use the affected parts of your app.",
  data: "Check who can see the affected information and follow the suggested steps to protect it.",
  login: "Check how people sign in to your app and follow the suggested fix.",
  "entra-sign-in": "Check how people sign in with their Cedarville account and follow the suggested fix.",
  "chrome-login": "Check how people sign in using Chrome and follow the suggested fix.",
};

const reviewDate = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });

function countFindings(findings: { severity: string }[], singular: string, plural: string) {
  const count = findings.length;
  const critical = findings.filter(isCritical).length;
  return `${count} ${count === 1 ? singular : plural}${critical ? ` (${critical} critical)` : ""}`;
}

function githubRepositoryUrl(repository: string) {
  try {
    return parseGitHubRepositoryUrl(repository).normalizedUrl;
  } catch {
    return null;
  }
}

export function renderSecurityReviewEmail(
  portalUrl: string,
  recipientDisplayName: string,
  apps: SecurityReviewDigestApp[],
) {
  const critical = apps.some(({ results }) =>
    [results.dependency?.alerts, results.source?.findings, results.deployedSource?.findings]
      .some((findings) => findings?.some(isCritical)),
  );
  const base = portalUrl.replace(/\/$/, "");
  const rows = apps.flatMap(({ id, name, repository, checkedAt, results }) => {
    const reviewHref = `${base}/download/${encodeURIComponent(id)}${appDetailsSectionHref("security")}`;
    const repositoryHref = githubRepositoryUrl(repository);
    const findings = [{
      label: "App",
      value: name,
    }, {
      label: "Security review",
      value: reviewHref,
      href: reviewHref,
    }, ...(repositoryHref ? [{
      label: "GitHub repository",
      value: repositoryHref,
      href: repositoryHref,
    }] : []), {
      label: "Last checked",
      value: reviewDate.format(checkedAt),
    }];
    const alerts = results.dependency?.alerts ?? [];
    if (alerts.length) {
      const packages = [...new Set([...alerts.filter(isCritical), ...alerts]
        .map(({ package: name, patchedVersion }) => patchedVersion ? `${name} (update to ${patchedVersion})` : name))].slice(0, 3);
      findings.push({
        label: countFindings(alerts, "software concern", "software concerns"),
        value: `Start with ${packages.join(", ")}. Open Security review to see which updates are still needed and get help applying them.`,
      });
    }
    for (const [label, source] of [["App code", results.source], ["Live app code", results.deployedSource]] as const) {
      if (!source?.findings.length) continue;
      findings.push({
        label: `${label} · ${countFindings(source.findings, "concern", "concerns")}`,
        value: "Check whether this applies to the version of your app that people use, then follow the suggested fix in Security review.",
      });
    }
    const checks = new Set(results.checks.filter((check) => check.outcome === "finding").map((check) => check.rule));
    for (const rule of checks) {
      findings.push({
        label: checkNames[rule] ?? "Other security concern",
        value: checkActions[rule] ?? "Open Security review to see what the check found and how to fix it.",
      });
    }
    return findings;
  });
  return renderNotificationEmail({ portalUrl, recipientDisplayName }, {
    subject: "Please review your CU Launch security check",
    headline: critical
      ? "A routine security check found potential vulnerabilities. Please start with anything marked critical."
      : "A routine security check found potential vulnerabilities to review.",
    detail: "We’re sharing this early to help keep your apps and CU Launch secure. Most fixes are small and straightforward, like updating software your app uses.",
    sections: [
      {
        heading: "What to do",
        paragraphs: [
          "Open the Security review link for your app to see the suggested fixes. Sign in with your Cedarville account if prompted.",
          "To get help, open your app’s project in Codex and paste this entire email into a new chat. If you see more than one app below, tell Codex which app to start with.",
        ],
      },
      {
        heading: "Instructions for Codex",
        paragraphs: [
          "Check that the open project matches the GitHub repository listed for my app before editing. Open its Security review link in my signed-in browser. Read the latest findings and use the available copyable review, fix, or update instructions. If the review is unavailable, check what you can from the email summary and repository, then ask me for any missing review details. Ask for my permission and wait for approval before using the CU Launch connector.",
          "Confirm what still applies, make the suggested fixes locally, and run the relevant tests while preserving my existing work. Tell me what you changed, what you tested, and what still needs attention. Ask for my approval before committing, pushing, merging, or publishing.",
        ],
      },
    ],
    rows,
    cta: null,
  });
}
