import { defineConfig } from "vitest/config";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

// Windows runners can expose TEMP through an 8.3 alias; fixtures use canonical paths.
if (process.platform === "win32") process.env.TEMP = process.env.TMP = realpathSync.native(tmpdir());

// With --changed (pull-request feedback), a change to any of these selects every
// test: they are read at run time or shape every test, so the module graph
// cannot tell which tests depend on them. The merge queue always runs everything.
// Vitest matches these against absolute paths, so each starts with **/, and
// dot directories are named because ** does not enter them.
const forceRerunTriggers = [
  "**/package.json/**", "**/{vitest,vite}.config.*/**", "**/pnpm-lock.yaml", "**/pnpm-workspace.yaml", "**/tsconfig*.json",
  "**/patches/**", "**/.github/**", "**/scripts/**", "**/tests/fixtures/**", "**/tests/e2e/**", "**/third-party/**",
  "**/docs/**", "**/plugins/**", "**/.{gitattributes,gitignore,node-version,nvmrc}",
  "**/*.{json,yml,yaml,md,py,html,css,txt,toml,sql,sh,ps1}",
  // Spawned entries are not necessarily imported by the test module graph. Keep
  // this list synchronized with scripts/spawned-entry-points.json; .py and .ps1
  // entries are already covered by the extension triggers above.
  "**/apps/server/main.ts",
  "**/apps/web/src/pdf-draft.worker.ts",
  "**/packages/capabilities/pdf-worker.ts",
  "**/packages/capabilities/sqlite-worker.mjs",
  "**/packages/core/trusted-module-resolution-preload.ts",
  "**/packages/core/windows-appcontainer-launcher.cs",
  "**/packages/core/windows-path-guard.cs",
  "**/packages/core/windows-service-worker.mjs",
  "**/packages/integrations/promptfoo-provider.mjs",
  "**/packages/runtime-hermes/acp-server.ts",
  "**/packages/runtime-login/index.ts",
  "**/packages/runtime-official/cursor-worker.ts",
  "**/packages/runtime-official/history-command.ts",
  "**/packages/runtime-pi/worker.ts",
  "**/packages/runtime/tool-program-worker-child.mjs",
];

export default defineConfig({
  test: {
    include: ["tests/**/*.test.{ts,tsx,js,jsx,mjs,cjs,mts,cts}"],
    exclude: ["tests/plugin-api-package.test.mjs"],
    // Most tests finish in well under ten seconds on the measured Windows
    // shards; 20s keeps roughly double headroom while slower native/setup
    // cases carry explicit deadlines nearby.
    testTimeout: 20000,
    hookTimeout: 30000,
    expect: { poll: { timeout: 10000 } },
    forceRerunTriggers,
    coverage: {
      provider: "v8",
      include: ["apps/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}", "packages/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
      exclude: ["third-party/**", "tests/**", "**/dist/**", "**/*.d.ts", "**/generated/**"],
      reporter: ["text-summary", "html", "json-summary", "json"],
    },
  },
});
