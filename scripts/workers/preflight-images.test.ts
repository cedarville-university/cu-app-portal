// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function preflight(args: string[], fail = "") {
  const root = mkdtempSync(join(tmpdir(), "preflight-test-"));
  try {
    writeFileSync(join(root, "docker"), `#!/bin/sh
echo "docker $*"
if [ -n "$FAIL" ]; then
  case "$*" in *"$FAIL"*) exit 1 ;; esac
fi
`, { mode: 0o700 });
    return spawnSync("sh", ["scripts/workers/preflight-images.sh", ...args], {
      encoding: "utf8",
      env: { ...process.env, PATH: root + ":" + process.env.PATH, TMPDIR: root, FAIL: fail },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("worker preflight image selection", () => {
  it.each([
    { args: [], workers: ["repository-import", "publish"] },
    { args: ["--all"], workers: ["repository-import", "publish", "mcp-enrollment", "database-backup"] },
    { args: ["database-backup"], workers: ["database-backup"] },
    { args: ["mcp-enrollment"], workers: ["mcp-enrollment"] },
  ])("prints, rebuilds and scans exactly $workers", ({ args, workers }) => {
    const result = preflight(args);
    expect(result.status).toBe(0);
    expect(result.stdout.split("\n")[0]).toBe("Selected worker images: " + workers.join(" "));
    expect([...result.stdout.matchAll(/--file workers\/([^/]+)\/Dockerfile/g)].map(match => match[1])).toEqual(workers);
    expect(result.stdout.match(/--exit-code 1 --ignore-unfixed --severity CRITICAL,HIGH/g)).toHaveLength(workers.length);
  });

  it("treats a mixed --all selection as a usage error before invoking Docker", () => {
    const result = preflight(["publish", "--all"]);
    expect(result.status).toBe(2);
    expect(result.stdout).not.toContain("docker");
    expect(result.stderr).toContain("--all");
  });

  it("checks remaining images but preserves a failed build status", () => {
    const result = preflight(["--all"], "workers/publish/Dockerfile");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Failed: publish");
    expect(result.stdout).toContain("Passed: mcp-enrollment");
  });
});
