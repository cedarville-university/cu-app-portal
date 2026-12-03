import { appDetailsSectionHref } from "@/features/app-details/sections";
import { parseGitHubRepositoryUrl } from "@/features/repository-imports/repo-url";
import { checkNames, hasSecurityFindings, type ReviewResults } from "@/features/security-review/results";
import { renderNotificationEmail } from "./templates";

export type SecurityReviewDigestApp = {
  id: string;
  name: string;
  repository: string;
  checkedAt: Date;
  lastPublishedAt?: string;
  results: ReviewResults;
  dependencyRecheck?: "unavailable" | "failed" | "pending";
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
const githubNextStep = {
  unavailable: "Automatic rechecks are unavailable for this app. Check the repository’s GitHub security alerts to see which updates are still needed.",
  failed: "CU Launch could not recheck GitHub for this email. Open Security review and select Refresh from GitHub to see which updates are still needed.",
  pending: "Open Security review and select Refresh from GitHub to see the current software alerts.",
};

function deploymentRecheck(observed: string | null, lastPublishedAt?: string) {
  const next = "Ask CU Launch to rerun the deployment review on the published fix.";
  if (!lastPublishedAt || (observed && Date.parse(observed) >= Date.parse(lastPublishedAt))) return next;
  const published = reviewDate.format(new Date(lastPublishedAt));
  return `CU Launch recorded ${observed ? "a newer" : "a"} publish on ${published}. ${next}`;
}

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
  const onlyHistoricalAlerts = apps.every(({ dependencyRecheck, results }) =>
    dependencyRecheck && !hasSecurityFindings({ ...results, dependency: null }));
  const findingSummary = onlyHistoricalAlerts
    ? "A previous security check flagged software concerns. A fresh GitHub check is needed to confirm which are still open."
    : "A routine security check found potential vulnerabilities" + (critical ? "." : " to review.");
  const base = portalUrl.replace(/\/$/, "");
  const rows = apps.flatMap(({ id, name, repository, checkedAt, lastPublishedAt, results, dependencyRecheck }) => {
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
      label: "Most recent saved check",
      value: reviewDate.format(checkedAt),
    }];
    const dependency = results.dependency;
    if (dependencyRecheck === "pending") {
      findings.push({ label: "GitHub check pending", value: githubNextStep.pending });
    } else if (dependency?.alerts.length) {
      const alerts = dependency.alerts;
      const packages = [...new Set([...alerts.filter(isCritical), ...alerts]
        .map(({ package: name, patchedVersion }) => patchedVersion ? `${name} (update to ${patchedVersion})` : name))].slice(0, 3);
      const observed = reviewDate.format(new Date(dependency.checkedAt));
      const nextStep = dependencyRecheck ? githubNextStep[dependencyRecheck] : "Open Security review for update details.";
      findings.push({
        label: `${dependencyRecheck ? "Previously reported · " : ""}${countFindings(alerts, "software concern", "software concerns")}`,
        value: `GitHub reported ${packages.join(", ")} on ${observed}. ${nextStep}`,
      });
    }
    const sourceLabel = !results.source?.mainRevision && results.revision ? "Last reviewed deployment" : "App code";
    for (const [label, source] of [[sourceLabel, results.source], ["Last reviewed deployment", results.deployedSource]] as const) {
      if (!source?.findings.length) continue;
      const observed = reviewDate.format(new Date(source.checkedAt));
      const revision = source.mainRevision ?? results.revision;
      const version = revision ? ` at commit ${revision.slice(0, 8)}` : "";
      const nextStep = label === "Last reviewed deployment"
        ? deploymentRecheck(source.checkedAt, lastPublishedAt)
        : "After your fix reaches GitHub, compare its commit with the next complete scan in Security review.";
      findings.push({
        label: `${label} · ${countFindings(source.findings, "concern", "concerns")}`,
        value: `The ${source.complete ? "scan" : "partial scan"} reported this on ${observed}${version}. ${nextStep}`,
      });
    }
    const shown = new Set<string>();
    for (const { rule, outcome, checkedAt: observed } of results.checks) {
      if (outcome !== "finding") continue;
      const evidence = observed ? `The deployment review recorded this on ${reviewDate.format(new Date(observed))}.`
        : "The date of the original deployment check is unknown.";
      if (shown.has(rule + evidence)) continue;
      shown.add(rule + evidence);
      findings.push({
        label: checkNames[rule] ?? "Other security concern",
        value: `${evidence} ${checkActions[rule] ?? "Open Security review for details."} ${deploymentRecheck(observed, lastPublishedAt)}`,
      });
    }
    return findings;
  });
  return renderNotificationEmail({ portalUrl, recipientDisplayName }, {
    subject: "Please review your CU Launch security check",
    headline: findingSummary + (critical ? " Please start with anything marked critical." : ""),
    detail: onlyHistoricalAlerts ? undefined : "We’re sharing this early to help keep your apps and CU Launch secure. Most fixes are small and straightforward, like updating software your app uses.",
    sections: [
      {
        heading: "What to do",
        paragraphs: [
          apps.length > 1
            ? "Choose one app and paste its request below into a new Codex chat. If you paste this entire email, tell Codex which app to review. You can start before opening an app project."
            : "Paste the request below into a new Codex chat. You can start before opening your app’s project.",
          "If Codex cannot read the saved review or you prefer to review it yourself, open your app’s Security review link. Sign in with your Cedarville account if prompted. You can copy findings from that page into the chat.",
        ],
      },
      {
        heading: "Instructions for Codex",
        paragraphs: apps.map(({ id, name }) =>
          `Use CU Launch to read the saved security review for my app ${name} (app ID ${id}). Tell me when the checks ran, what I should address first, and what the checks could have missed. Keep this review read-only. Get my approval before editing files, committing or pushing changes, merging updates, or publishing.`),
      },
    ],
    rows,
    cta: null,
  });
}
