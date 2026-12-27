import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const childProcessMock = vi.hoisted(() => ({
  execFile: vi.fn(),
}));

vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execFile: (...args: unknown[]) => childProcessMock.execFile(...args),
  };
});

import { captureCreationToken, verifyProcessIdentity } from "../packages/core/background-work-process.ts";

afterEach(() => {
  childProcessMock.execFile.mockReset();
  vi.useRealTimers();
});

describe("T05 static sync-subprocess gate", () => {
  const GUARDED_FILES = [
    "packages/core/background-work-process.ts",
    "packages/core/background-work.ts",
    "packages/core/file-access.ts",
  ];

  it("forbids spawnSync, execFileSync, and execSync in guarded async runtime paths", () => {
    for (const relPath of GUARDED_FILES) {
      const source = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(source, `${relPath} must not call synchronous subprocess APIs`).not.toMatch(/\b(?:spawnSync|execFileSync|execSync)\b/);
    }
  });
});

describe("T05 async creation-token probes", () => {
  it("keeps the event loop schedulable while waiting on delayed Windows probes and parses WMIC/PowerShell output", async () => {
    let ticks = 0;
    const interval = setInterval(() => { ticks++; }, 5);
    try {
      childProcessMock.execFile.mockImplementationOnce((_exe: string, _args: string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
        setTimeout(() => cb(null, "\r\nCreationDate=20261213010203.123456+000\r\n"), 40);
      });
      const token = await captureCreationToken(12345, "win32");
      expect(token).toBe("20261213010203.123456+000");
      expect(ticks).toBeGreaterThan(0);

      // WMIC failure falls back to PowerShell without blocking.
      childProcessMock.execFile
        .mockImplementationOnce((_exe: string, _args: string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
          setTimeout(() => cb(new Error("wmic unavailable"), ""), 10);
        })
        .mockImplementationOnce((_exe: string, _args: string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
          setTimeout(() => cb(null, "2026-12-13T01:02:03.1234567Z\r\n"), 10);
        });
      const fallbackToken = await captureCreationToken(12345, "win32");
      expect(fallbackToken).toBe("2026-12-13T01:02:03.1234567Z");
    } finally {
      clearInterval(interval);
    }
  });

  it("rejects invalid PIDs without spawning and reports GONE/UNPROVEN on probe failures", async () => {
    expect(await captureCreationToken(0, "win32")).toBeNull();
    expect(await captureCreationToken(-1, "win32")).toBeNull();
    expect(await captureCreationToken(1.5, "win32")).toBeNull();
    expect(childProcessMock.execFile).not.toHaveBeenCalled();

    childProcessMock.execFile.mockImplementation((_exe: string, _args: string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
      cb(new Error("timeout"), "");
    });
    expect(await verifyProcessIdentity({ pid: 99999, creationToken: "tok", platform: "win32", capturedAt: "now" }, "win32")).toBe("GONE");
    expect(await verifyProcessIdentity({ pid: 99999, creationToken: "tok", platform: "darwin", capturedAt: "now" }, "darwin")).toBe("UNPROVEN");
  });
});
