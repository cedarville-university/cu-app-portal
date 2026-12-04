import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { availableParallelism } from "node:os";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: [
      // Tests, including worker CI, use fixed data without generating portal artifacts.
      {
        find: /^.*\/\.generated\/release-notes\.json$/,
        replacement: fileURLToPath(new URL("./src/test/fixtures/release-notes.json", import.meta.url)),
      },
      { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
    ],
  },
  test: {
    // CLI integration cases spawn Node processes; avoid oversubscribing them.
    maxWorkers: Math.min(4, availableParallelism()),
    environment: "jsdom",
    exclude: [
      ...configDefaults.exclude,
      "e2e/**",
      ".worktrees/**",
      ".claude/worktrees/**",
    ],
    setupFiles: ["./src/test/setup.ts"],
  },
});
