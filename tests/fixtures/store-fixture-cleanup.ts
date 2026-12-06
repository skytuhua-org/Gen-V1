import {afterEach} from "vitest";
import {rmSync} from "node:fs";

// Windows holds open database handles: every connection must close before any
// fixture directory is removed, and one failing cleanup must not skip the rest.
const connections: (() => void)[] = [];
const directories: string[] = [];
afterEach(() => {
  const errors: unknown[] = [];
  for (const close of connections.splice(0).reverse()) {
    try { close(); } catch (error) { errors.push(error); }
  }
  for (const dir of directories.splice(0)) {
    try { rmSync(dir, {recursive: true, force: true}); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "fixture cleanup failed");
});

// SQLite refuses a second close; a test that closes a store itself must not
// turn cleanup red, but every other close failure is collected and reported.
export function trackStoreFixtureClose(close: () => void) {
  connections.push(() => {
    try { close(); } catch (error) {
      if (error instanceof Error && error.message === "database is not open") return;
      throw error;
    }
  });
}
export function trackStoreFixtureDirectory(directory: string) {
  directories.push(directory);
}
