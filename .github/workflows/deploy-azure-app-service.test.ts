// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

const source = readFileSync(".github/workflows/deploy-azure-app-service.yml", "utf8");
const { verify, deploy } = parse(source).jobs;
type Step = { uses?: string; run?: string; env?: Record<string, string> };

describe("portal deployment checks", () => {
  it("uses the supported Ubuntu 24.04 runner for Chromium dependencies", () => {
    expect(verify["runs-on"]).toBe("ubuntu-24.04");
  });

  it("requires successful verification of the deployed SHA before Azure login", () => {
    expect(deploy.needs).toBe("verify");
    expect(deploy.if).toBeUndefined();
    expect(verify.permissions).toEqual({ contents: "read" });
    expect(verify["continue-on-error"]).toBeUndefined();
    expect(JSON.stringify(verify)).not.toMatch(/secrets\.|continue-on-error|azure\/login/);
    for (const job of [verify, deploy]) {
      const checkout = job.steps.find((step: Step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkout.with.ref).toBe("${{ github.sha }}");
      // Both the Playwright dev server and the deployment build generate release notes.
      expect(checkout.with["fetch-depth"]).toBe(0);
    }
    expect(deploy.permissions["id-token"]).toBe("write");
    expect(deploy.env?.DATABASE_URL).toBeUndefined();
  });

  it("runs unit, restricted-login, disposable database and browser tests", () => {
    expect(verify.services.postgres.image).toBe("postgres:17");
    for (const [key, value] of Object.entries<string>(verify.env)) {
      if (key.endsWith("DATABASE_URL")) expect(new URL(value).hostname, key).toBe("127.0.0.1");
    }
    expect(new URL(verify.env.MCP_ENROLLMENT_TEST_DATABASE_URL).username).not.toBe(new URL(verify.env.DATABASE_URL).username);
    const commands = verify.steps.map((step: Step) => step.run ?? "").join("\n");
    for (const step of verify.steps as Step[]) {
      if (step.run) execFileSync("bash", ["-n"], { input: step.run });
    }
    const unit = verify.steps.find((step: Step) => step.run === "npm test");
    expect(unit.env.STARTER_PYTHON).toContain("starter/bin/python");
    let previous = -1;
    for (const command of ["npm ci", "npm run prisma:migrate:deploy", "workers/mcp-enrollment/grants.sql",
      "IN ROLE cu_mcp_enrollment", "npm test", "npm run prisma:seed", "playwright install --with-deps chromium",
      "npm run test:e2e -- --workers=1", "npm run test:e2e -- --config playwright.access.config.ts"]) {
      const index = commands.indexOf(command);
      expect(index, command).toBeGreaterThan(previous);
      previous = index;
    }
  });
});
