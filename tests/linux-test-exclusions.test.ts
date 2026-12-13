import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HISTORICAL_LINUX_EXCLUSION_MAX,
  LINUX_EXCLUDED_PATHS,
  LINUX_TEST_EXCLUSIONS,
  validateLinuxCiLane,
  validateLinuxTestExclusions,
  type LinuxTestExclusion,
} from "../scripts/linux-test-exclusions.ts";

const repoRoot = resolve(import.meta.dirname, "..");

describe("Linux test exclusion manifest and CI lane contract (#3757)", () => {
  it("validates every exclusion in LINUX_TEST_EXCLUSIONS exists, is classified, owned, and within the ratchet cap", () => {
    const errors = validateLinuxTestExclusions(LINUX_TEST_EXCLUSIONS, repoRoot);
    expect(errors).toEqual([]);
    expect(LINUX_EXCLUDED_PATHS).toHaveLength(LINUX_TEST_EXCLUSIONS.length);

    const byCategory = new Map<string, number>();
    for (const entry of LINUX_TEST_EXCLUSIONS) {
      byCategory.set(entry.category, (byCategory.get(entry.category) ?? 0) + 1);
    }
    expect(byCategory.get("native-dependency")).toBe(44);
    expect(byCategory.get("test-assumption")).toBe(7);
    expect(byCategory.get("compatibility-defect")).toBe(7);
  });

  it("keeps .github/workflows/ci.yml wired to vitest.linux.config.ts and duration reporting", () => {
    const ciYml = readFileSync(resolve(repoRoot, ".github/workflows/ci.yml"), "utf8");
    expect(validateLinuxCiLane(ciYml)).toEqual([]);
    const linuxConfig = readFileSync(resolve(repoRoot, "vitest.linux.config.ts"), "utf8");
    expect(linuxConfig).toContain("LINUX_EXCLUDED_PATHS");
  });

  it("rejects stale paths, duplicates, missing owners, vague rationales, and ad-hoc list growth", () => {
    const validSample: LinuxTestExclusion = LINUX_TEST_EXCLUSIONS[0]!;

    expect(
      validateLinuxTestExclusions(
        [{ ...validSample, path: "tests/does-not-exist-linux.test.ts" }],
        repoRoot,
      ).join("\n"),
    ).toMatch(/Stale Linux test exclusion/);

    expect(
      validateLinuxTestExclusions([validSample, validSample], repoRoot).join("\n"),
    ).toMatch(/Duplicate Linux test exclusion/);

    expect(
      validateLinuxTestExclusions(
        [{ ...validSample, owner: "someone" }],
        repoRoot,
      ).join("\n"),
    ).toMatch(/explicit issue owner/);

    expect(
      validateLinuxTestExclusions(
        [{ ...validSample, rationale: "triage" }],
        repoRoot,
      ).join("\n"),
    ).toMatch(/actionable rationale/);

    const overgrown = [...LINUX_TEST_EXCLUSIONS, { ...validSample, path: "tests/linux-test-exclusions.test.ts" }];
    expect(
      validateLinuxTestExclusions(overgrown, repoRoot, HISTORICAL_LINUX_EXCLUSION_MAX).join("\n"),
    ).toMatch(/exceeds ratchet cap/);
  });

  it("rejects CI workflow regressions that drop vitest.linux.config.ts or duration artifacts", () => {
    const ciYml = readFileSync(resolve(repoRoot, ".github/workflows/ci.yml"), "utf8");
    const brokenConfig = ciYml.replaceAll("vitest.linux.config.ts", "vitest.config.ts");
    expect(validateLinuxCiLane(brokenConfig).join("\n")).toMatch(/vitest\.linux\.config\.ts/);

    const missingDuration = ciYml.replaceAll("test-results/durations/linux.json", "test-results/other.json");
    expect(validateLinuxCiLane(missingDuration).join("\n")).toMatch(/linux\.json/);
  });
});
