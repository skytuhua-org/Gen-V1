import { existsSync } from "node:fs";
import { resolve } from "node:path";

export type LinuxExclusionCategory =
  | "native-dependency"
  | "test-assumption"
  | "compatibility-defect";

export interface LinuxTestExclusion {
  readonly path: string;
  readonly category: LinuxExclusionCategory;
  readonly owner: string;
  readonly rationale: string;
}

const VALID_CATEGORIES = new Set<LinuxExclusionCategory>([
  "native-dependency",
  "test-assumption",
  "compatibility-defect",
]);

const PLACEHOLDER_RATIONALE = /^(triage|todo|tbd|wip|broken|fails|unknown|misc|other)\.?$/i;

// Ratchet cap from #3757 reconciliation on main@420361fa8564 (58 files).
// Shrink this number as Linux exclusions are retired; never grow it ad hoc.
export const HISTORICAL_LINUX_EXCLUSION_MAX = 58;

const linuxBroker = (path: string, rationale?: string): LinuxTestExclusion => ({
  path,
  category: "native-dependency",
  owner: "#1318 (linux-broker)",
  rationale:
    rationale ??
    "Exercises the Windows sandboxed file-access broker path guard; Linux checkout lacks the Windows broker semantics.",
});

const permissionModel = (path: string): LinuxTestExclusion => ({
  path,
  category: "compatibility-defect",
  owner: "#1318 (platform-permissions)",
  rationale:
    "Asserts platform path/permission 403/200 semantics that currently diverge on Linux filesystems.",
});

const bundledAssets = (path: string): LinuxTestExclusion => ({
  path,
  category: "test-assumption",
  owner: "#1318 (bundled-assets)",
  rationale:
    "Assumes bundled integration runtime assets that are absent in the Linux CI checkout.",
});

const skillCatalog = (path: string): LinuxTestExclusion => ({
  path,
  category: "test-assumption",
  owner: "#1318 (skill-catalog)",
  rationale:
    "Asserts skill catalog entries whose platform-specific inventory differs on Linux runners.",
});

const cursorExecutor = (path: string): LinuxTestExclusion => ({
  path,
  category: "native-dependency",
  owner: "#1318 (cursor-executor)",
  rationale:
    "Depends on Windows Cursor executor guard state not provisioned on Linux runners.",
});

const desktopRuntime = (path: string): LinuxTestExclusion => ({
  path,
  category: "native-dependency",
  owner: "#1318 (desktop-packaging)",
  rationale:
    "Exercises desktop/packaged runtime host artifacts built only for Windows desktop targets.",
});

const triageDefect = (path: string, rationale: string): LinuxTestExclusion => ({
  path,
  category: "compatibility-defect",
  owner: "#3757 (linux-triage)",
  rationale,
});

export const LINUX_TEST_EXCLUSIONS: readonly LinuxTestExclusion[] = [
  // Native dependency: Windows sandboxed file-access broker (39 files)
  linuxBroker("tests/account-parity.test.ts"),
  linuxBroker("tests/account-profile.test.ts"),
  linuxBroker("tests/capabilities.test.ts"),
  linuxBroker("tests/checkpoint-restore-v3.test.ts"),
  linuxBroker("tests/code-review-comparisons.test.ts"),
  linuxBroker("tests/code-review-reader.test.ts"),
  linuxBroker(
    "tests/code-intelligence-integration.test.ts",
    "Direct operation execution uses the platform file-access broker; measured Linux failure occurs outside this integration fixture.",
  ),
  linuxBroker("tests/context7-launch-errors.test.ts"),
  linuxBroker("tests/git-metadata-guard.test.ts"),
  linuxBroker(
    "tests/github-file-link-tools.test.ts",
    "Direct ProjectTools connect/prepareWorkspace uses the private managed Git family through the sandboxed file-access broker; measured Linux CAPABILITY_DENIED occurs before permalink assertions.",
  ),
  linuxBroker("tests/github-workspace.test.ts"),
  linuxBroker("tests/hermes-client.test.ts"),
  linuxBroker("tests/hermes-host.test.ts"),
  linuxBroker("tests/hermes-multi-original.test.ts"),
  linuxBroker("tests/hermes-original-integration.test.ts"),
  linuxBroker("tests/hermes-service.test.ts"),
  linuxBroker("tests/integration-context7-unit.test.ts"),
  linuxBroker("tests/managed-git-family.test.ts"),
  linuxBroker("tests/database-inspection-staging.test.ts"),
  linuxBroker("tests/git-history.test.ts"),
  linuxBroker("tests/git-sync.test.ts"),
  linuxBroker("tests/m05-evidence-log-bound.test.ts"),
  linuxBroker("tests/manual-edit-host.test.ts"),
  linuxBroker("tests/path-access.test.ts"),
  linuxBroker("tests/private-git-family.test.ts"),
  linuxBroker("tests/project-search-host.test.ts"),
  linuxBroker("tests/project-tools.test.ts"),
  linuxBroker("tests/project-trust-v3.test.ts"),
  linuxBroker("tests/review-host.test.ts"),
  linuxBroker("tests/runtime-router.test.ts"),
  linuxBroker("tests/selective-commit-v3.test.ts"),
  linuxBroker("tests/service.test.ts"),
  linuxBroker("tests/skills-integration.test.ts"),
  linuxBroker("tests/source-workbench-host-v3.test.ts"),
  linuxBroker("tests/task-memory-recovery.test.ts"),
  linuxBroker("tests/workspace-action-outcome-routes.test.ts"),
  linuxBroker("tests/workspace-action-outcomes.test.ts"),
  linuxBroker(
    "tests/workspace-outcomes-lease-integration.test.ts",
    "Real-git broker fixture (ProjectTools connect/prepareWorkspace through the sandboxed file-access broker); measured Linux CAPABILITY_DENIED at importGitFamily in run 48842262549. Platform-independent lease primitive coverage stays in tests/workspace-outcomes-lease.test.ts.",
  ),
  linuxBroker("tests/workspace-patch-export.test.ts"),

  // Compatibility defect: path/permission 403/200 model (2 files)
  permissionModel("tests/resource-tree.test.ts"),
  permissionModel("tests/server.test.ts"),

  // Test assumption: bundled integration assets absent on Linux checkout (3 files)
  bundledAssets("tests/integration-mcp.test.ts"),
  bundledAssets("tests/integration-host.test.ts"),
  bundledAssets("tests/integrations.test.ts"),

  // Test assumption: skill catalog platform inventory differs (4 files)
  skillCatalog("tests/skill-catalog.test.ts"),
  skillCatalog("tests/skill-catalog-apps.test.ts"),
  skillCatalog("tests/skill-catalog-http.test.ts"),
  skillCatalog("tests/skill-invocation.test.ts"),

  // Native dependency: cursor executor guard state (2 files)
  cursorExecutor("tests/cursor-offline-executor.test.ts"),
  cursorExecutor("tests/cursor-sdk-mcp-metadata.test.ts"),

  // Native dependency: desktop/packaged runtime (3 files)
  desktopRuntime("tests/desktop-host.test.ts"),
  desktopRuntime("tests/dev-plugin-runtime.test.ts"),
  desktopRuntime("tests/packaged-providers.test.ts"),

  // Compatibility defect: measured Linux assertion mismatches awaiting cross-platform fix (5 files)
  triageDefect(
    "tests/account-login.test.ts",
    "Measured Linux assertion mismatch in account login flow (#1318); requires cross-platform fixture reconciliation.",
  ),
  triageDefect(
    "tests/expanded-review-fixtures.test.ts",
    "Measured Linux assertion mismatch in expanded review fixture snapshot (#1318); requires platform-neutral path/output normalization.",
  ),
  triageDefect(
    "tests/interactive-control-decisions-v6.test.ts",
    "Measured Linux assertion mismatch in interactive control decisions suite (#1318); requires Linux-portable host assertion audit.",
  ),
  triageDefect(
    "tests/rename-recovery-v3.test.ts",
    "Measured Linux assertion mismatch in rename recovery suite (#1318); POSIX vs Windows rename/locking semantics diverge.",
  ),
  triageDefect(
    "tests/rename-recovery-crash-v3.test.ts",
    "Measured Linux assertion mismatch in crash-recovery rename suite (#1318); POSIX vs Windows rename/locking semantics diverge.",
  ),
];

export const LINUX_EXCLUDED_PATHS: string[] = LINUX_TEST_EXCLUSIONS.map((entry) => entry.path);

export function validateLinuxTestExclusions(
  entries: readonly LinuxTestExclusion[],
  repoRoot: string,
  maxCount = HISTORICAL_LINUX_EXCLUSION_MAX,
): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();

  if (entries.length > maxCount) {
    errors.push(
      `Linux test exclusion count (${entries.length}) exceeds ratchet cap (${maxCount}); fix or narrow exclusions instead of growing the list.`,
    );
  }

  for (const entry of entries) {
    if (!entry.path.startsWith("tests/")) {
      errors.push(`Exclusion path must stay under tests/: ${entry.path}`);
    }
    if (seen.has(entry.path)) {
      errors.push(`Duplicate Linux test exclusion: ${entry.path}`);
    }
    seen.add(entry.path);

    if (!existsSync(resolve(repoRoot, entry.path))) {
      errors.push(`Stale Linux test exclusion (file not found on disk): ${entry.path}`);
    }

    if (!VALID_CATEGORIES.has(entry.category)) {
      errors.push(`Invalid exclusion category "${String(entry.category)}" for ${entry.path}`);
    }

    if (!/#\d+/.test(entry.owner)) {
      errors.push(`Exclusion ${entry.path} must name an explicit issue owner (e.g. #1318 or #3757), got "${entry.owner}"`);
    }

    const rationale = entry.rationale.trim();
    if (rationale.length < 20 || PLACEHOLDER_RATIONALE.test(rationale)) {
      errors.push(`Exclusion ${entry.path} requires an actionable rationale (>= 20 chars), got "${rationale}"`);
    }
  }

  return errors;
}

export function validateLinuxCiLane(ciWorkflowText: string): string[] {
  const errors: string[] = [];
  if (!/^\s*test-linux:\s*$/m.test(ciWorkflowText)) {
    errors.push("CI workflow is missing the test-linux job.");
  }
  if (!/runs-on:\s*ubuntu-24\.04/.test(ciWorkflowText)) {
    errors.push("CI workflow test-linux job must run on ubuntu-24.04.");
  }
  if (!/vitest\.linux\.config\.ts/.test(ciWorkflowText)) {
    errors.push("CI workflow test-linux job must execute with --config vitest.linux.config.ts.");
  }
  if (!/test-results\/durations\/linux\.json/.test(ciWorkflowText)) {
    errors.push("CI workflow test-linux job must preserve per-file duration report at test-results/durations/linux.json.");
  }
  return errors;
}
