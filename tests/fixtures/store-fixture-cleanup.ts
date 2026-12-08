import {afterEach} from "vitest";
import {rmSync} from "node:fs";

// Windows holds open database handles: every connection must close before any
// fixture directory is removed, and one failing cleanup must not skip the rest.
const connections: (() => void)[] = [];
const directories: string[] = [];
export async function drainFixtureCleanups(pending: (() => void | Promise<void>)[]) {
  const errors: unknown[] = [];
  while (pending.length) {
    try { await pending.pop()!(); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "fixture cleanup failed");
}

afterEach(async () => {
  const removeRoots = directories.splice(0).reverse().map(dir => () => rmSync(dir, {recursive: true, force: true}));
  await drainFixtureCleanups([...removeRoots, ...connections.splice(0)]);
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
