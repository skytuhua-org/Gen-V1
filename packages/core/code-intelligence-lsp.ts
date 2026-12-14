import { sha256Hex as sha } from "./hash.ts";
import { HarnessError } from "../contracts/index.ts";
import {
  CODE_INTELLIGENCE_LIMITS,
  type CodePosition,
  type CodeRange,
  type RangeEncoding,
  type TextEdit,
} from "../contracts/code-intelligence.ts";

// ---------------------------------------------------------------------------
// Explicit host-adapter protocol. Nothing here assumes a method on the Hermes
// engine: the host owns one adapter boundary and every language server (real
// stdio LSP or a test double) sits behind it.
// ---------------------------------------------------------------------------

export interface LspDocument {
  /** Absolute canonical path inside the granted workspace root. */
  path: string;
  /** file:// URI the server sees. */
  uri: string;
  languageId: string;
  /** Monotonically increasing document version owned by the host. */
  version: number;
  /** sha256 of the exact bytes sent to the server. */
  digest: string;
  text: string;
}

export interface LspDiagnostic {
  range: CodeRange;
  severity?: number;
  code?: string | number;
  message: string;
  source?: string;
}

interface LspTextEdit extends TextEdit {}

/** WorkspaceEdit restricted to text edits. Resource operations
 * (create/rename/delete file, notebook edits) are rejected upstream. */
export interface LspWorkspaceEdit {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: unknown[];
}

export type NavigationKind = "definition" | "references" | "implementation" | "hover";

export interface LanguageServerAdapter {
  /** Server name+version digest reported in every observation. */
  readonly serverIdentity: string;
  /** Negotiated position encoding for every range it returns. */
  readonly encoding: RangeEncoding;
  openDocument(document: LspDocument, signal: AbortSignal): Promise<void>;
  changeDocument(document: LspDocument, signal: AbortSignal): Promise<void>;
  closeDocument(path: string, signal: AbortSignal): Promise<void>;
  pullDiagnostics(document: LspDocument, signal: AbortSignal): Promise<LspDiagnostic[]>;
  navigate(kind: NavigationKind, document: LspDocument, position: CodePosition, signal: AbortSignal): Promise<unknown>;
  rename(document: LspDocument, position: CodePosition, newName: string, signal: AbortSignal): Promise<LspWorkspaceEdit>;
  dispose(): Promise<void>;
}

/** Executable/config descriptor the pool digests into the server key. The
 * host supplies it from an operator-approved registry; nothing is downloaded. */
export interface LanguageServerDescriptor {
  language: string;
  executable: string;
  argv: string[];
  /** sha256 of executable bytes + configuration text. */
  configDigest: string;
}

export interface LanguageServerFactory {
  (descriptor: LanguageServerDescriptor, root: string): LanguageServerAdapter;
}

// ---------------------------------------------------------------------------
// Position encoding: convert between a server's negotiated encoding and the
// host's canonical UTF-16 code-unit model. Byte offsets never equal UTF-16.
// ---------------------------------------------------------------------------

/** Length of `line` measured in `encoding` units. */
export function encodedLength(line: string, encoding: RangeEncoding): number {
  if (encoding === "UTF16") return line.length;
  let units = 0;
  for (const point of line) units += encoding === "UTF8" ? Buffer.byteLength(point, "utf8") : 1;
  return units;
}

/** Convert an `encoding`-unit character offset on `line` to UTF-16 units. */
export function toUtf16Offset(line: string, character: number, encoding: RangeEncoding): number {
  if (encoding === "UTF16") return Math.min(character, line.length);
  let units = 0;
  for (const point of line) {
    const size = encoding === "UTF8" ? Buffer.byteLength(point, "utf8") : 1;
    if (units + size > character) break;
    units += size;
  }
  // The returned value is a code-point count here; UTF-16 units follow.
  let utf16 = 0, seen = 0;
  for (const point of line) {
    if (seen >= units) break;
    utf16 += point.length;
    seen += encoding === "UTF8" ? Buffer.byteLength(point, "utf8") : 1;
  }
  return utf16;
}

/** Convert a UTF-16 code-unit offset on `line` to `encoding` units. */
export function fromUtf16Offset(line: string, utf16: number, encoding: RangeEncoding): number {
  if (encoding === "UTF16") return Math.min(utf16, line.length);
  let units = 0, consumed = 0;
  for (const point of line) {
    if (consumed + point.length > utf16) break;
    consumed += point.length;
    units += encoding === "UTF8" ? Buffer.byteLength(point, "utf8") : 1;
  }
  return units;
}

/** Segments keep their line terminator so untouched regions preserve CRLF/LF.
 * A document ending in a terminator has a last, empty line — a valid edit
 * position in the LSP line model; without one there is no such line. */
export function splitLines(text: string): string[] {
  const segments = text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? [];
  if (segments.length > 1 && segments[segments.length - 1] === "" && !/[\r\n]$/.test(text)) segments.pop();
  return segments;
}
export const stripEol = (segment: string) => {
  const eol = /(?:\r\n|\r|\n)$/.exec(segment);
  return eol ? segment.slice(0, -eol[0].length) : segment;
};

export function invalidAdapterOutput(detail: string): never {
  throw new HarnessError("LANGUAGE_SERVER_OUTPUT_INVALID", `The language server returned invalid evidence: ${detail}.`);
}

export function adapterRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function checkedAdapterPosition(value: unknown): CodePosition {
  const record = adapterRecord(value);
  if (!record || !Number.isInteger(record.line) || (record.line as number) < 0 || !Number.isInteger(record.character) || (record.character as number) < 0)
    invalidAdapterOutput("a position must use nonnegative integer line and character fields");
  return { line: record.line as number, character: record.character as number };
}

export function checkedAdapterRange(value: unknown): CodeRange {
  const record = adapterRecord(value);
  if (!record) invalidAdapterOutput("a range must be an object");
  const range = { start: checkedAdapterPosition(record!.start), end: checkedAdapterPosition(record!.end) };
  if (range.start.line > range.end.line || range.start.line === range.end.line && range.start.character > range.end.character)
    invalidAdapterOutput("a range starts after it ends");
  return range;
}

export function checkedAdapterDiagnostic(value: unknown): LspDiagnostic {
  const record = adapterRecord(value);
  if (!record) invalidAdapterOutput("a diagnostic must be an object");
  const range = checkedAdapterRange(record.range);
  if (typeof record.message !== "string") invalidAdapterOutput("a diagnostic message must be a string");
  if (record.severity !== undefined && (typeof record.severity !== "number" || !Number.isFinite(record.severity)))
    invalidAdapterOutput("a diagnostic severity must be numeric");
  if (record.code !== undefined && typeof record.code !== "string" && typeof record.code !== "number")
    invalidAdapterOutput("a diagnostic code must be a string or number");
  if (record.source !== undefined && typeof record.source !== "string")
    invalidAdapterOutput("a diagnostic source must be a string");
  return {
    range,
    ...(record.severity !== undefined ? { severity: record.severity as number } : {}),
    ...(record.code !== undefined ? { code: record.code as string | number } : {}),
    message: record.message,
    ...(record.source !== undefined ? { source: record.source as string } : {}),
  };
}

export function checkedAdapterTextEdit(value: unknown): TextEdit {
  const record = adapterRecord(value);
  if (!record) invalidAdapterOutput("a text edit must be an object");
  const range = checkedAdapterRange(record.range);
  if (typeof record.newText !== "string" || record.newText.length > 4 * 1024 * 1024)
    invalidAdapterOutput("a text edit must carry bounded replacement text");
  return { range, newText: record.newText };
}

export function assertAdapterPositionInLines(position: CodePosition, lines: readonly string[], encoding: RangeEncoding): void {
  if (position.line >= lines.length) invalidAdapterOutput("a position line exceeds the synced document");
  const line = stripEol(lines[position.line] ?? "");
  if (position.character > encodedLength(line, encoding)) invalidAdapterOutput("a position character exceeds its synced document line");
}

const comparePositions = (left: CodePosition, right: CodePosition) => left.line - right.line || left.character - right.character;

export function validateAdapterEditOrdering(edits: readonly TextEdit[]): void {
  const insertions = new Set<string>();
  for (const edit of edits) {
    if (comparePositions(edit.range.start, edit.range.end) !== 0) continue;
    const point = `${edit.range.start.line}:${edit.range.start.character}`;
    if (insertions.has(point)) invalidAdapterOutput("multiple insertions at one position are ambiguous");
    insertions.add(point);
  }
  const ordered = [...edits].sort((left, right) => comparePositions(left.range.start, right.range.start));
  for (let index = 1; index < ordered.length; index++) {
    const previous = ordered[index - 1]!, current = ordered[index]!;
    if (comparePositions(current.range.start, previous.range.end) < 0)
      invalidAdapterOutput("text edits overlap");
  }
}

/** Extract the exact source text covered by an edit range. */
export function extractTextEdit(content: string, range: CodeRange, encoding: RangeEncoding): string {
  const lines = splitLines(content);
  if (range.start.line >= lines.length || range.end.line >= lines.length)
    throw new HarnessError("INVALID_INPUT", "The edit range exceeds the document.");
  const startLine = lines[range.start.line]!, endLine = lines[range.end.line]!;
  const start = toUtf16Offset(stripEol(startLine), range.start.character, encoding);
  const end = toUtf16Offset(stripEol(endLine), range.end.character, encoding);
  const startOffset = lines.slice(0, range.start.line).join("").length + startLine.slice(0, start).length;
  const endOffset = lines.slice(0, range.end.line).join("").length + endLine.slice(0, end).length;
  return content.slice(startOffset, endOffset);
}

/** Apply a text edit (positions in `encoding` units) to `content`. */
export function applyTextEdit(content: string, range: CodeRange, newText: string, encoding: RangeEncoding): string {
  const lines = splitLines(content);
  if (range.start.line >= lines.length || range.end.line >= lines.length)
    throw new HarnessError("INVALID_INPUT", "The edit range exceeds the document.");
  const startLine = lines[range.start.line]!, endLine = lines[range.end.line]!;
  const start = toUtf16Offset(stripEol(startLine), range.start.character, encoding);
  const end = toUtf16Offset(stripEol(endLine), range.end.character, encoding);
  const before = lines.slice(0, range.start.line).join("") + startLine.slice(0, start);
  const after = endLine.slice(end) + lines.slice(range.end.line + 1).join("");
  return before + newText + after;
}

/** Apply ordered edits back-to-front so earlier ranges stay valid. */
export function applyTextEdits(content: string, edits: readonly TextEdit[], encoding: RangeEncoding): string {
  const ordered = [...edits].sort((a, b) =>
    b.range.start.line - a.range.start.line || b.range.start.character - a.range.start.character);
  let out = content;
  for (const edit of ordered) out = applyTextEdit(out, edit.range, edit.newText, encoding);
  return out;
}

// The stdio JSON-RPC adapter boundary lives in `code-intelligence-lsp-stdio.ts`;
// this re-export preserves the existing public import surface.
export { StdioLspAdapter } from "./code-intelligence-lsp-stdio.ts";

// ---------------------------------------------------------------------------
// Pool: physical workspace + language + executable/config digest + profile.
// Entries invalidate on owner/root/config change and idle out after 5 minutes.
// ---------------------------------------------------------------------------

export interface PoolEntry {
  key: string;
  /** Creation ordinal of this physical server; a baseline recorded by a
   * previous instance under the same key is never comparable to it. */
  seq: number;
  adapter: LanguageServerAdapter;
  documents: Map<string, LspDocument>;
  lastUsed: number;
}

export class LanguageServerPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly pending = new Map<string, Promise<PoolEntry>>();
  private readonly retiring = new Set<Promise<void>>();
  private readonly reaper: ReturnType<typeof setInterval>;
  private seqCounter = 0;
  constructor(
    private readonly factory: LanguageServerFactory,
    private readonly now: () => number = () => Date.now(),
    private readonly idleMs: number = CODE_INTELLIGENCE_LIMITS.idleServerShutdownMs,
  ) {
    this.reaper = setInterval(() => { void this.reap(); }, Math.min(idleMs, 60_000));
    this.reaper.unref?.();
  }

  private poolKey(root: string, descriptor: LanguageServerDescriptor, profileDigest: string): string {
    return sha([root, descriptor.language, descriptor.configDigest, profileDigest].join("\0"));
  }

  /** The pool key a caller's descriptor resolves to, for provenance-keyed
   * state kept outside the pool. */
  keyFor(root: string, descriptor: LanguageServerDescriptor, profileDigest: string): string {
    return this.poolKey(root, descriptor, profileDigest);
  }

  async acquire(root: string, descriptor: LanguageServerDescriptor, profileDigest: string): Promise<PoolEntry> {
    const key = this.poolKey(root, descriptor, profileDigest);
    const existing = this.entries.get(key);
    if (existing) { existing.lastUsed = this.now(); return existing; }
    let pending = this.pending.get(key);
    if (!pending) {
      pending = (async () => {
        const adapter = this.factory(descriptor, root);
        const entry: PoolEntry = { key, seq: ++this.seqCounter, adapter, documents: new Map(), lastUsed: this.now() };
        return entry;
      })();
      this.pending.set(key, pending);
      try { await pending; } finally { this.pending.delete(key); }
    }
    const entry = await pending;
    this.entries.set(key, entry);
    entry.lastUsed = this.now();
    return entry;
  }

  /** Owner/root/config change: invalidate a workspace's servers. */
  async invalidate(predicate: (key: string, entry: PoolEntry) => boolean): Promise<number> {
    let dropped = 0;
    for (const [key, entry] of [...this.entries]) {
      if (predicate(key, entry)) {
        this.entries.delete(key); dropped++;
        await entry.adapter.dispose().catch(() => {});
      }
    }
    return dropped;
  }

  private async reap(): Promise<void> {
    const cutoff = this.now() - this.idleMs;
    await this.invalidate((_key, entry) => entry.lastUsed <= cutoff);
  }

  async release(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (entry) { this.entries.delete(key); await entry.adapter.dispose().catch(() => {}); }
  }

  /** Drop an entry immediately and finish its teardown in the background.
   * `dispose` still awaits in-flight teardowns, so a quitting host cannot
   * orphan a server whose shutdown is already under way. */
  retire(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    const teardown = entry.adapter.dispose().catch(() => {});
    this.retiring.add(teardown);
    void teardown.then(() => this.retiring.delete(teardown));
  }

  async dispose(): Promise<void> {
    clearInterval(this.reaper);
    for (const [key] of [...this.entries]) await this.release(key);
    await Promise.all([...this.retiring]);
  }

  get size(): number { return this.entries.size; }
  isCurrent(entry: PoolEntry): boolean { return this.entries.get(entry.key) === entry; }
  documentCount(key: string): number { return this.entries.get(key)?.documents.size ?? 0; }
}
