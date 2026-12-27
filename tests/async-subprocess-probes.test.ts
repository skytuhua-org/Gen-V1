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

import { approvedLanguageServerAvailability, languageServerDescriptor } from "../apps/server/code-intelligence-language-servers.ts";

afterEach(() => {
  childProcessMock.execFile.mockReset();
  vi.useRealTimers();
});

describe("T05 static sync-subprocess gate", () => {
  const GUARDED_FILES = [
    "apps/server/code-intelligence-language-servers.ts",
    "apps/server/code-intelligence-routes.ts",
    "packages/plugins/isolated-host.ts",
    "packages/plugins/worker-transport.ts",
    "packages/core/file-access.ts",
  ];

  it("forbids spawnSync, execFileSync, and execSync in guarded async runtime paths", () => {
    for (const relPath of GUARDED_FILES) {
      const source = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(source, `${relPath} must not call synchronous subprocess APIs`).not.toMatch(/\b(?:spawnSync|execFileSync|execSync)\b/);
    }
  });
});

describe("T05 async language-server executable lookup", () => {
  it("skips spawning when execution is unavailable and throws UNSUPPORTED for unknown languages", async () => {
    const result = await approvedLanguageServerAvailability(false);
    expect(result).toEqual({ typescript: false, javascript: false, python: false });
    expect(childProcessMock.execFile).not.toHaveBeenCalled();
    await expect(languageServerDescriptor("cobol")).rejects.toMatchObject({ code: "UNSUPPORTED" });
  });

  it("caches Windows executable probes with bounded TTL without blocking the event loop", async () => {
    if (process.platform !== "win32") return;
    const originalPath = process.env.PATH;
    process.env.PATH = `C:\\fake-t05-cache-${Date.now()}`;
    vi.useFakeTimers();
    try {
      let calls = 0;
      childProcessMock.execFile.mockImplementation((_exe: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout: string) => void) => {
        calls++;
        setTimeout(() => {
          if (args[0] === "typescript-language-server") cb(null, "C:\\tools\\typescript-language-server.cmd\r\n");
          else cb(new Error("INFO: Could not find files"), "");
        }, 25);
      });

      const pending = approvedLanguageServerAvailability(true);
      await vi.advanceTimersByTimeAsync(25);
      const first = await pending;
      expect(first).toEqual({ typescript: true, javascript: true, python: false });
      const callsAfterFirst = calls;
      expect(callsAfterFirst).toBeGreaterThan(0);

      // Within TTL: served from cache with zero additional probes.
      const second = await approvedLanguageServerAvailability(true);
      expect(second).toEqual(first);
      expect(calls).toBe(callsAfterFirst);

      // After TTL expiry (> 30s): re-probes asynchronously.
      await vi.advanceTimersByTimeAsync(31_000);
      const thirdPending = approvedLanguageServerAvailability(true);
      await vi.advanceTimersByTimeAsync(25);
      const third = await thirdPending;
      expect(third).toEqual(first);
      expect(calls).toBeGreaterThan(callsAfterFirst);
    } finally {
      process.env.PATH = originalPath;
    }
  });
});
