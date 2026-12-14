import { isUtf8 } from "node:buffer";

// Adapter-visible cap for one checkpoint review diff payload.
const REVIEW_DIFF_LIMIT = 128 * 1024;

// Bounded unified diff (context 3) between two utf-8 texts; truncates to the
// adapter's 128 KiB response limit and reports truncation.
export function unifiedDiff(path: string, before: Buffer | null, after: Buffer | null): { diff: string | null; truncated: boolean } {
  if (before !== null && after !== null && before.equals(after)) return { diff: null, truncated: false };
  // A lossy decode can map different byte revisions to the same text. Keep
  // the original checkpoint intact and report that its preview is unavailable.
  if ((before !== null && !isUtf8(before)) || (after !== null && !isUtf8(after)))
    return { diff: `Text preview unavailable for non-UTF-8 file ${path}.`, truncated: true };
  // Split without the phantom empty line a trailing newline produces. A last
  // line that lacks one is a different line from the same text that ends with
  // one, so it carries a sentinel: the sentinel is compared, never printed.
  const lines = (value: Buffer | null) => {
    const text = (value ?? Buffer.alloc(0)).toString("utf8");
    if (!text) return [] as string[];
    const parts = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
    if (!text.endsWith("\n")) parts[parts.length - 1] += "\n";
    return parts;
  };
  const a = lines(before), b = lines(after);
  const m = a.length, n = b.length;
  // LCS table for modest files; bounded by the 8 MiB file cap but keep it cheap.
  if (m * n > 4_000_000) return { diff: `Binary or oversized content differs for ${path}.`, truncated: true };
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const ops: { kind: " " | "-" | "+"; text: string }[] = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { ops.push({ kind: " ", text: a[i]! }); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { ops.push({ kind: "-", text: a[i]! }); i++; }
    else { ops.push({ kind: "+", text: b[j]! }); j++; }
  }
  while (i < m) ops.push({ kind: "-", text: a[i++]! });
  while (j < n) ops.push({ kind: "+", text: b[j++]! });
  // Group changes with 3 lines of context into hunks.
  const hunks: string[] = [];
  const context = 3;
  let at = 0, covered = 0, oldCursor = 0, newCursor = 0;
  while (at < ops.length) {
    while (at < ops.length && ops[at]!.kind === " ") at++;
    if (at >= ops.length) break;
    const start = Math.max(covered, at - context);
    let lastChange = at;
    // Adjacent edits belong to one hunk when their context windows meet.
    for (let scan = at + 1; scan < ops.length && scan - lastChange <= context * 2 + 1; scan++) {
      if (ops[scan]!.kind !== " ") lastChange = scan;
    }
    const end = Math.min(ops.length, lastChange + context + 1);
    const slice = ops.slice(start, end);
    while (covered < start) { if (ops[covered]!.kind !== "+") oldCursor++; if (ops[covered]!.kind !== "-") newCursor++; covered++; }
    const oldLines = slice.filter((o) => o.kind !== "+").length;
    const newLines = slice.filter((o) => o.kind !== "-").length;
    const oldStart = oldLines ? oldCursor + 1 : oldCursor, newStart = newLines ? newCursor + 1 : newCursor;
    for (const op of slice) { if (op.kind !== "+") oldCursor++; if (op.kind !== "-") newCursor++; }
    const body: string[] = [];
    for (const op of slice) {
      // The sentinel never reaches the output; the marker line stands in for
      // the missing newline, exactly as git prints it.
      const marked = op.text.endsWith("\n");
      body.push(op.kind + (marked ? op.text.slice(0, -1) : op.text));
      if (marked) body.push("\\ No newline at end of file");
    }
    hunks.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@\n` + body.join("\n"));
    at = end;
    covered = end;
  }
  const header = `--- a/${path}\n+++ b/${path}\n`;
  let diff = header + (hunks.length ? hunks.join("\n") + "\n" : "");
  const truncated = Buffer.byteLength(diff, "utf8") > REVIEW_DIFF_LIMIT;
  if (truncated) {
    const bytes = Buffer.from(diff, "utf8");
    let end = REVIEW_DIFF_LIMIT;
    while ((bytes[end]! & 0xc0) === 0x80) end--;
    diff = bytes.subarray(0, end).toString("utf8");
  }
  return { diff: diff === header ? null : diff, truncated };
}
