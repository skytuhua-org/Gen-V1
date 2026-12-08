import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dependabot = readFileSync(new URL("../.github/dependabot.yml", import.meta.url), "utf8");
const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { devDependencies: Record<string, string> };

function updateBlock(ecosystem: string): string {
  const lines = dependabot.split("\n");
  const start = lines.indexOf(`  - package-ecosystem: "${ecosystem}"`);
  expect(start, `missing ${ecosystem} Dependabot update block`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((line, index) => index > start && /^  - package-ecosystem: /.test(line));
  return lines.slice(start, end === -1 ? lines.length : end).join("\n");
}

describe("Dependabot configuration", () => {
  it("keeps bun on the lint-capable canary pin and ignores automatic bun bumps", () => {
    expect(packageJson.devDependencies.bun).toBe("1.4.5-canary.20261121.1");
    expect(updateBlock("npm")).toMatch(/^    ignore:\n      - dependency-name: "bun"\n/m);
  });

  it("does not ignore unrelated npm dependencies", () => {
    expect(updateBlock("npm")).not.toContain('dependency-name: "typescript"');
  });
});
