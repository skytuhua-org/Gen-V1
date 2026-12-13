import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";
import { LINUX_EXCLUDED_PATHS } from "./scripts/linux-test-exclusions.ts";

// Linux CI job (issues #1318, #3757): run only tests that do not depend on the
// Windows platform or sandboxed file-access broker. Every excluded test must be
// registered in scripts/linux-test-exclusions.ts with an explicit category,
// issue owner, and actionable rationale (enforced by tests/linux-test-exclusions.test.ts).
export default mergeConfig(
  base,
  defineConfig({ test: { exclude: LINUX_EXCLUDED_PATHS } }),
);
