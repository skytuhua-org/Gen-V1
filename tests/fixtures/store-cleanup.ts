import { afterEach } from "vitest";
import { rm } from "node:fs/promises";
import type { Store } from "../../packages/storage/store.ts";

export function registerStoreCleanup(): { roots: string[]; stores: Store[] } {
  const roots: string[] = [];
  const stores: Store[] = [];
  afterEach(async () => {
    for (const store of stores.splice(0)) store.close();
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { roots, stores };
}
