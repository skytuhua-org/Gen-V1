import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("T05 static sync-subprocess gate", () => {
  const GUARDED_FILES = [
    "packages/core/file-access.ts",
  ];

  it("forbids spawnSync, execFileSync, and execSync in guarded async runtime paths", () => {
    for (const relPath of GUARDED_FILES) {
      const source = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(source, `${relPath} must not call synchronous subprocess APIs`).not.toMatch(/\b(?:spawnSync|execFileSync|execSync)\b/);
    }
  });
});
