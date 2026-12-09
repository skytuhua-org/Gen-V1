import { HarnessError } from "../contracts/index.ts";
import { GIT_HISTORY_LIMITS, type ComparisonFile } from "../contracts/code-review.ts";

/** Owner-scoped bounded history snapshot custody. This module owns snapshot
 * identity, expiry and comparison retention only; it does not query Git. */

type Git = (args: string[]) => Promise<string>;
export interface HistoryContext {
  git: Git;
  signal: AbortSignal;
  owner: string;
}
export interface HistoryComparison {
  oid: string;
  parentOid: string | null;
  files: ComparisonFile[];
}
export interface HistoryEntry {
  owner: string;
  id: string;
  headOid: string;
  branch: string | null;
  upstreamRef: string | null;
  upstreamOid: string | null;
  /** Null when push status could not be decided honestly. */
  unpushed: Set<string> | null;
  served: Set<string>;
  comparisons: Map<string, HistoryComparison>;
  touched: number;
}

/** Bounded, owner-scoped history snapshots. Eviction requires an explicit refresh. */
export class GitHistorySnapshots {
  private readonly entries = new Map<string, HistoryEntry>();
  save(entry: Omit<HistoryEntry, "touched">) {
    this.touch({ ...entry, touched: 0 });
    const owned = [...this.entries.values()].filter((item) => item.owner === entry.owner);
    while (owned.length > GIT_HISTORY_LIMITS.snapshotsPerOwner) {
      const oldest = owned.shift();
      if (oldest) this.entries.delete(oldest.id);
    }
    while (this.entries.size > GIT_HISTORY_LIMITS.snapshotsGlobal) {
      const oldest = this.entries.keys().next().value;
      if (oldest) this.entries.delete(oldest);
    }
    return this.entries.get(entry.id)!;
  }
  private touch(entry: HistoryEntry) {
    entry.touched = Date.now();
    // Map iteration order is least to most recently used.
    this.entries.delete(entry.id);
    this.entries.set(entry.id, entry);
  }
  private active(entry: HistoryEntry, owner: string): boolean {
    if (entry.owner !== owner) return false;
    if (Date.now() - entry.touched <= GIT_HISTORY_LIMITS.idleMs) return true;
    this.entries.delete(entry.id);
    return false;
  }
  get(owner: string, id: string): HistoryEntry {
    const entry = this.entries.get(id);
    if (!entry || !this.active(entry, owner))
      throw new HarnessError("HISTORY_EXPIRED", "Refresh history before continuing.");
    this.touch(entry);
    return entry;
  }
  comparison(owner: string, comparisonId: string) {
    for (const entry of this.entries.values()) {
      if (!this.active(entry, owner)) continue;
      const comparison = entry.comparisons.get(comparisonId);
      if (!comparison) continue;
      this.touch(entry);
      return { entry, comparison };
    }
    throw new HarnessError("HISTORY_EXPIRED", "Refresh history before reading this file.");
  }
}
