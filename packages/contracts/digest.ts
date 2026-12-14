import { createHash } from "node:crypto";

/** Canonical-JSON sha256 digest shared by the durable store and contract
 * derivation. Keys are sorted recursively so structurally equal values digest
 * identically regardless of property insertion order. This is a pure leaf:
 * it imports nothing inside the repository, so any package layer may depend
 * on it without creating a cycle. */
function normalized(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => [k, normalized(v)]));
  return value;
}
export function canonicalJson(value: unknown): string { return JSON.stringify(normalized(value)); }
export function digest(value: unknown): string { return createHash("sha256").update(canonicalJson(value)).digest("hex"); }

/** Byte/string sha256 hex primitive shared by every layer. Kept in this pure
 * leaf so workspace/runtime packages can dedupe their digest call sites
 * without growing the workspace -> core cycle edge (#3737 ratchet). */
export function sha256Hex(bytes: Uint8Array | string): string { return createHash("sha256").update(bytes).digest("hex"); }
