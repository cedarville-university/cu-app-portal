import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildManagedAppPortalSkill } from "@/features/generation/portal-skill";
import { parse as parseYaml } from "yaml";
import { PORTAL_TOOL_NAMES } from "./tool-catalog";

const root = process.cwd();
const pluginRoot = resolve(root, "plugins/cedarville-app-portal");
const skillRoot = resolve(
  pluginRoot,
  "skills/cedarville-app-portal-workspace",
);

function readJson(path: string) {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("CU Launch workspace plugin package", () => {
  it("ships the complete reviewed database adapter handoff inside the installed skill", () => {
    for (const file of ["database-probe.mjs", "database-probe.d.mts", "prisma-adapter.mjs", "prisma-adapter.d.mts", "express-adapter.mjs", "cu_launch_diagnostics.py", "migration.sql"]) {
      const packaged = readFileSync(resolve(skillRoot, "assets/database-diagnostics", file), "utf8");
      expect(packaged).toBe(readFileSync(resolve(root, "templates/shared/diagnostics", file), "utf8"));
    }
    expect(readFileSync(resolve(skillRoot, "references/postgresql-integration.md"), "utf8")).toContain("../assets/database-diagnostics/README.md");
  });
  it("routes hosted MCP backends to Plugin Creator without Sites or duplicate plugins", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");
    const reference = readFileSync(resolve(skillRoot, "references/mcp-server-plugin-creator.md"), "utf8");
    expect(skill).toContain("MCP Servers and Plugin Creator");
    expect(skill).toContain("Do not call Sites tools");
    expect(reference).toContain("get_app.mcp");
    expect(reference).toContain("existing MCP server");
    expect(reference).toMatch(/do not create a duplicate/i);
    expect(reference).toContain("get_server_info");
    expect(skill).toMatch(/existing.*server[\s\S]{0,220}get_app/i);
    expect(skill).toContain("Apply template discovery only when creating a server");
    expect(reference).toContain("optional PostgreSQL");
    expect(reference).toContain('default to `databaseProvider: "none"`');
  });
  it("declares the skills-only plugin and university marketplace contracts", () => {
    const plugin = readJson(resolve(pluginRoot, ".codex-plugin/plugin.json"));
    const marketplace = readJson(
      resolve(root, ".agents/plugins/marketplace.json"),
    );

    expect(plugin).toMatchObject({
      name: "cedarville-app-portal",
      skills: "./skills/",
      interface: {
        displayName: "CU Launch",
        shortDescription: "Launch and publish Cedarville-managed apps from Codex.",
        defaultPrompt: "Add this project to CU Launch or launch a new app.",
      },
    });
    expect(String(plugin.version)).toMatch(/^1\.0\.\d+\+codex\./);
    expect(plugin).not.toHaveProperty("apps");

    expect(marketplace).toMatchObject({
      name: "cedarville-university-plugins",
      interface: { displayName: "Cedarville University" },
      plugins: [
        {
          name: "cedarville-app-portal",
          source: {
            source: "local",
            path: "./plugins/cedarville-app-portal",
          },
          policy: {
            installation: "AVAILABLE",
            authentication: "ON_INSTALL",
          },
          category: "Developer Tools",
        },
      ],
    });
    expect(existsSync(resolve(pluginRoot, ".app.json"))).toBe(false);
  });

  it("keeps the workspace skill distinct and exposes every MCP tool", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");
    const tools = PORTAL_TOOL_NAMES;
    const inventory = skill.split("The supported tools are ")[1].split(". Use the connected")[0];
    expect([...inventory.matchAll(/`(\w+)`/g)].map(match => match[1]).sort()).toEqual([...tools].sort());
    const reference = readFileSync(resolve(skillRoot, "references/mcp-server-plugin-creator.md"), "utf8");
    for (const guide of [skill, reference]) {
      expect(guide).toContain("register_mcp_callback");
      expect(guide).toMatch(/read-only/i);
      expect(guide).toMatch(/self-service is disabled/i);
    }
    expect(skill).toContain("historical receipt");
    for (const field of ["dispatchReviewAt", "targetUrl", "nextOffset", "findingCounts.actionable", "existingApp"]) {
      expect(skill).toContain(field);
    }
    expect(readFileSync(resolve(pluginRoot, "skills/cu-launch-security-remediation/SKILL.md"), "utf8")).toContain("`REVIEWED`");

    expect(skill).toContain("name: cedarville-app-portal-workspace");
    for (const tool of tools) {
      expect(skill).toContain(tool);
    }
  });

  describe("packaged security remediation guidance", () => {
    const workspace = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");
    const skillPath = "../cu-launch-security-remediation/SKILL.md";
    const skill = readFileSync(resolve(skillRoot, skillPath), "utf8");

    it("requires evidence and authorization to mute individual false positives", () => {
      expect(skill).toContain("set_app_security_finding_reviewed");
      expect(skill).toContain("owner has authorized muting");
      expect(skill).toContain("applicable and uncertain findings open");
      expect(skill).toContain("reviewed: false");
      expect(skill).toContain("verify each returned `reviewed` value");
    });

    it("routes a named or identified app to the owner's saved review from any chat", () => {
      expect(workspace).toContain(`(${skillPath})`);
      expect(skill).toContain("name: cu-launch-security-remediation");
      expect(skill).toMatch(/any Codex chat/i);
      expect(skill).toMatch(/app ID[^.]*`get_app_security_review` directly/i);
      expect(skill).toMatch(/app name[^.]*`list_my_apps`/i);
      expect(skill).toMatch(/more than one[^.]*ask/i);
      for (const guide of [workspace, skill]) {
        expect(guide).toMatch(/digest[^.]*several app IDs[^.]*ask which app/i);
      }
      expect(skill).toMatch(/NOT_FOUND[^\n]*stop/);
      expect(skill).toMatch(/CONFLICT[^\n]*first page/);
      for (const anchor of ["customize-safely", "local-project-and-git-readiness", "github-connection-recovery"]) {
        expect(skill).toContain(`../cedarville-app-portal-workspace/SKILL.md#${anchor}`);
      }
    });

    it("gives separate recovery steps for missing dependency and source observations", () => {
      expect(skill).toContain("NO_SAVED_REVIEW");
      expect(skill).toContain("`securityReviewUrl`");
      expect(skill).toMatch(/canRefreshDependencies[^.]*true[^.]*Refresh from GitHub/i);
      expect(skill).toMatch(/refresh[^.]*read `get_app_security_review` again/i);
      expect(skill).toMatch(/nightly Semgrep[^.]*ready managed repositories/i);
      expect(skill).toContain("`dependency.checkedAt`");
      expect(skill).toMatch(/totalEntries[^.]*passing checks/i);
    });

    it("ships the verified resolution handoff in both security review entry points", () => {
      for (const guide of [workspace, skill]) {
        expect(guide).toContain("`resolution.state`");
        expect(guide).toContain("`ADDRESSED`");
        expect(guide).toContain("`AWAITING_VERIFICATION`");
        expect(guide).toMatch(/all findings have been addressed/i);
      }
    });

    it("checks all open Dependabot PRs including version updates and accounts for combined fixes", () => {
      expect(skill).toContain("`dependency.updateCount === null`");
      expect(skill).toMatch(/zero[^.]*linked/i);
      expect(skill).toContain("gh api --paginate");
      expect(skill).toContain("version-only");
      expect(skill).toMatch(/combined[^.]*each original PR/i);
      expect(skill).toMatch(/pagination fails[^.]*inventory incomplete/i);
    });

    it("uses the starter's Python manifest and local health check alongside configured checks", () => {
      expect(skill).toContain("python -m venv");
      expect(skill).toContain("python -m pip install -r requirements.txt");
      expect(skill).toContain("python -m pip check");
      expect(skill).toContain("python -m uvicorn main:app");
      expect(skill).toContain("http://127.0.0.1:8000/api/health");
      expect(skill).toMatch(/test and build scripts only when[^.]*configured/i);
    });

    it("ties authorized merges to a reviewed head and rechecks rebased updates", () => {
      expect(skill).toContain('gh pr merge "$number" --repo "$repo" --match-head-commit "$reviewed_head"');
      expect(skill).toMatch(/rebase[^.]*refetch[^.]*review[^.]*retest/i);
      expect(skill).toContain("branch protections");
      expect(skill).toMatch(/no CI checks configured[^.]*local checks/i);
      expect(skill).toContain("deploymentTriggerMode");
      expect(skill).toMatch(/explicit authorization[^.]*merg/i);
    });
  });

  it("teaches the approved creation, customization, and recovery boundaries", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");

    expect(skill).toContain("Launching a new app never publishes");
    expect(skill).toMatch(/launch an app.*authorizes.*`create_app`.*`request_github_access`/is);
    expect(skill).toContain("separate explicit request");
    expect(skill).toMatch(/one plain-language question at a time/i);
    expect(skill).toMatch(/public acknowledgement/i);
    expect(skill).toMatch(/reuse the same idempotency key/i);
    expect(skill).toMatch(/repository readiness.*does not prove/i);
    expect(skill).toMatch(/HTTPS.*browser or operating-system sign-in/is);
    expect(skill).toMatch(/at most six status checks over ten minutes/i);
    expect(skill).toMatch(/verified, partial, or blocked/i);
    expect(skill).toMatch(/never automatically repair or retry/i);
    expect(skill).toMatch(/do not reveal or infer.*existence.*ownership.*access/is);
    expect(skill).toMatch(/existing GitHub or local app imports/i);
    expect(skill).toMatch(/collaborator management/i);
    expect(skill).toMatch(/environment variables/i);
    expect(skill).toMatch(/push-to-deploy/i);
    expect(skill).toMatch(/deletion/i);
    expect(skill).toMatch(/CU Launch UI/i);
  });

  it("closes the observed consent, invitation, and quiet-not-found loopholes", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");

    expect(skill).toContain(
      "Codex may recommend a template, but must not select or infer one on the user's behalf.",
    );
    expect(skill).toContain(
      "The user must explicitly select the template before the launch summary, approval, or `create_app` call.",
    );
    expect(skill).toContain(
      "Only actor-specific `repositoryAccess.status === GRANTED` is clone, fetch, and push ready.",
    );
    expect(skill).toContain(
      "After the actor confirms acceptance, call `request_github_access` once with a new UUID for this deliberate access check.",
    );
    expect(skill).toContain(
      "Do not repeat `request_github_access` merely because the invitation remains pending.",
    );
    expect(skill).toContain("`FAILED` is blocked.");
    expect(skill).toContain(
      "After `NOT_FOUND`, say only that no accessible app was found and stop.",
    );
    expect(skill).toContain(
      "Do not call `list_my_apps`, retry alternate IDs, or perform further discovery unless the user separately asks to list their accessible apps.",
    );
  });

  it("uses one stable replay contract for every mutating tool", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");
    const replayContract = skill.match(
      /For every mutating tool[\s\S]*?(?=\n\n)/,
    )?.[0];
    const mutatingTools = [
      "create_app",
      "request_github_access",
      "publish_app_to_azure",
      "repair_publishing_setup",
      "add_app_database",
      "retry_publish",
      "set_app_environment",
      "set_my_github_username",
    ];

    expect(replayContract).toBeDefined();
    for (const tool of mutatingTools) {
      expect(replayContract).toContain(`\`${tool}\``);
    }
    expect(replayContract).toContain(
      "Publish and republish both use `publish_app_to_azure`.",
    );
    expect(replayContract).toContain(
      "replay it with the same UUID and identical input",
    );
    expect(replayContract).toContain(
      "A new key means a deliberately new operation",
    );
    expect(replayContract).toContain(
      "renew the user's intent before a consequential new operation",
    );
  });

  it("reuses the actor's saved GitHub identity, saving only a user-supplied missing or changed username", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8").replace(/\s+/g, " ");
    expect(skill).toMatch(/call `get_my_profile` before.*launch summary/i);
    expect(skill).toMatch(/reuse.*saved.*username without asking.*again/i);
    expect(skill).toMatch(/if.*missing.*ask.*username.*save/i);
    expect(skill).toMatch(/`set_my_github_username`.*stable.*UUID/i);
    expect(skill).toMatch(/do not infer.*email.*Git.*another.*owner/i);
    expect(skill).toMatch(/never use `admin_find_users`.*own profile/i);
    expect(skill).toMatch(/automatically call `request_github_access`.*repository.*ready/i);
    expect(skill).toMatch(/do not ask.*separate.*invitation.*approval/i);
    expect(skill).toMatch(/access failure.*does not.*undo.*creation/i);
    expect(skill).toMatch(/`get_app`.*recorded.*not.*fresh.*GitHub.*check/i);
    expect(skill).not.toContain("authorizes only the `create_app` operation");
    expect(skill).not.toContain("Request GitHub access only after the user chooses local customization.");
  });

  it("matches UI handoffs for local project, author settings, and authentication recovery", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8").replace(/\s+/g, " ");
    for (const phrase of ["primary folder", "git --version", "Company Portal", "Cedarville login scripts", "reopen Codex", "git config --local", "user.name", "user.email", "credential.helper", "osxkeychain", "git credential-manager --version", "gh auth status --hostname github.com", "gh auth login --hostname github.com --git-protocol https --web", "load_workspace_dependencies"]) {
      expect(skill).toContain(phrase);
    }
    expect(skill).toMatch(/GitHub username.*user\.name.*portal email.*user\.email/i);
    expect(skill).toMatch(/before.*commit.*merge/i);
    expect(skill).toMatch(/literal data.*safely quote/i);
    expect(skill).toMatch(/do not change global Git settings/i);
    expect(skill).toMatch(/command-scoped.*repository-local.*GitHub-specific/i);
    expect(skill).toMatch(/published checksum/i);
    expect(skill).toMatch(/plugin access does not authenticate local Git/i);
    expect(skill).toMatch(/default-branch push.*auto-deploy/i);
    expect(skill).not.toContain("do not substitute GitHub CLI or a GitHub connector");
  });

  it("guides batch environment changes and keeps secrets in CU Launch", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");
    expect(skill).toMatch(/1–100/);
    expect(skill).toMatch(/one Azure settings update/);
    expect(skill).toMatch(/never solicit credentials/i);
    expect(skill).toMatch(/secret entry and replacement[\s\S]{0,80}CU Launch UI/i);
    expect(skill).toMatch(/may briefly restart/i);
    expect(skill).toMatch(/metadata-only/i);
  });

  it("guides database addition separately from application changes and publishing", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");
    expect(skill).toContain("add_app_database");
    expect(skill).toMatch(/may briefly restart/i);
    expect(skill).toContain("DATABASE_URL");
    expect(skill).toContain("deployment-manifest.json");
    expect(skill).toMatch(/versioned.*migrations/i);
    expect(skill).toMatch(/does not.*deploy/i);
    expect(skill).toMatch(/never.*credentials/i);
  });

  it("keeps implicit invocation and the approved skill interface metadata", () => {
    const metadata = readFileSync(resolve(skillRoot, "agents/openai.yaml"), "utf8");

    expect(metadata).toContain('display_name: "CU Launch"');
    expect(metadata).toContain(
      'short_description: "Launch and publish Cedarville-managed apps from Codex."',
    );
    expect(metadata).toContain(
      'default_prompt: "Add this project to CU Launch or launch a new app."',
    );
    expect(metadata).toContain("allow_implicit_invocation: true");
  });
});


describe("existing-project adoption guidance", () => {
  it("supports adoption and requires approval for architectural migration", () => {
    const skill = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8").replace(/\s+/g, " ");
    expect(skill).toMatch(/add this to CU Launch/i);
    expect(skill).toMatch(/no.*remote.*omit.*repositoryUrl/i);
    expect(skill).toMatch(/explicit.*approval before.*architectur/i);
    expect(skill).toMatch(/preserve.*remotes.*portal/i);
    expect(skill).toMatch(/private.*source.*local upload/i);
    expect(skill).toMatch(/declines.*migration.*stop/i);
    expect(skill).toContain("verify_imported_app");
    expect(skill).not.toContain("Route existing GitHub or local app imports");
  });
});


describe("CU Launch Utilities skill", () => {
  const utilitiesRoot = resolve(pluginRoot, "skills/cu-launch-utilities");

  it("packages every relative utility reference and access runtime dependency", () => {
    for (const relative of readdirSync(utilitiesRoot, { recursive: true }).map(String).filter(file => file.endsWith(".md"))) {
      const file = resolve(utilitiesRoot, relative);
      for (const match of readFileSync(file, "utf8").matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
        if (!match[1].includes(":")) expect(existsSync(resolve(file, "..", match[1]))).toBe(true);
      }
    }
    for (const file of ["access-control.mjs", "access-control.d.mts", "access_control.py", "directory-client.mjs", "directory-client.d.mts", "directory_client.py", "audiences.mjs", "access-page.html", "access-page.mjs", "access-page.d.mts", "access-page.css", "migration.sql", "README.md"]) {
      expect(existsSync(resolve(utilitiesRoot, "assets/access-control", file))).toBe(true);
    }
  });

  it("ships discoverable utilities with the same verified WebJob guidance as app skills", () => {
    const skill = readFileSync(resolve(utilitiesRoot, "SKILL.md"), "utf8");
    expect(skill).toContain("name: cu-launch-utilities");
    expect(skill).toContain("# CU Launch Utilities");
    expect(skill).toContain("references/webjobs.md");
    expect(skill).toContain("#customize-safely");
    const reference = readFileSync(resolve(utilitiesRoot, "references/webjobs.md"), "utf8");
    const appSkill = buildManagedAppPortalSkill();
    const start = appSkill.indexOf("## Azure WebJobs and user-defined schedules");
    const end = appSkill.indexOf("\n## App Compatibility", start);
    expect(reference.trim()).toBe(appSkill.slice(start, end).trim());
    const workspace = readFileSync(resolve(skillRoot, "SKILL.md"), "utf8");
    expect(workspace).toContain("../cu-launch-utilities/SKILL.md");
    const metadata = parseYaml(readFileSync(resolve(utilitiesRoot, "agents/openai.yaml"), "utf8"));
    expect(metadata.interface.display_name).toBe("CU Launch Utilities");
    expect(metadata.policy.allow_implicit_invocation).toBe(true);
  });
});
