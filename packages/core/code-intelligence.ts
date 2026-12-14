import { randomUUID } from "node:crypto";
import { sha256Hex as sha } from "./hash.ts";
import { resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { HarnessError } from "../contracts/index.ts";
import {
  CODE_INTELLIGENCE_LIMITS,
  diagnosticObservationV1Schema,
  renamePlanV1Schema,
  type CodeDiagnostic,
  type CodePosition,
  type CodeRange,
  type DiagnosticObservationV1,
  type RangeEncoding,
  type RenamePlanV1,
  type RenameRecoveryResult,
  type TextEdit,
} from "../contracts/code-intelligence.ts";
import { readBoundFile } from "./file-access.ts";
import { inside, canonical } from "./security.ts";
import { hostFlagEnabled, type RegisteredHostFlag } from "./host-flags.ts";
import { applyCodeRename, recoverCodeRename } from "./code-intelligence-rename.ts";
import {
  LanguageServerPool,
  adapterRecord,
  assertAdapterPositionInLines,
  checkedAdapterDiagnostic,
  checkedAdapterRange,
  checkedAdapterTextEdit,
  fromUtf16Offset,
  invalidAdapterOutput,
  splitLines,
  stripEol,
  toUtf16Offset,
  validateAdapterEditOrdering,
  type LanguageServerDescriptor,
  type LanguageServerFactory,
  type LspDiagnostic,
  type LspDocument,
  type NavigationKind,
  type PoolEntry,
} from "./code-intelligence-lsp.ts";
export {
  LanguageServerPool,
  StdioLspAdapter,
  applyTextEdit,
  encodedLength,
  extractTextEdit,
  fromUtf16Offset,
  toUtf16Offset,
} from "./code-intelligence-lsp.ts";
export { readRenameJournal } from "./code-intelligence-rename.ts";
export type {
  LanguageServerAdapter,
  LanguageServerDescriptor,
  LanguageServerFactory,
  LspDiagnostic,
  LspDocument,
  LspWorkspaceEdit,
  NavigationKind,
} from "./code-intelligence-lsp.ts";

// ---------------------------------------------------------------------------
// Diagnostics: bound to exact document versions/digests. A diagnostic
// observation is never task completion.
// ---------------------------------------------------------------------------

export interface ObserveInput {
  workspaceIdentity: string;
  root: string;
  language: string;
  descriptor: LanguageServerDescriptor;
  profileDigest: string;
  path: string;
  beforeDigest: string | null;
  afterDigest: string;
  text: string;
  editInvocationId: string | null;
  /** 'inline' allows a 250ms budget; 'delayed' permits up to 5 seconds. */
  wait: "inline" | "delayed";
  signal: AbortSignal;
}

const SEVERITIES: Record<number, CodeDiagnostic["severity"]> = { 1: "error", 2: "warning", 3: "information", 4: "hint" };

export class CodeIntelligence {
  readonly pool: LanguageServerPool;
  private readonly baselines = new Map<string, { seq: number; digest: string; version: number; diagnostics: CodeDiagnostic[] }>();
  private readonly debounced = new Map<string, { timer: ReturnType<typeof setTimeout>; resolve: () => void }>();
  constructor(factory: LanguageServerFactory, private readonly clock: () => number = () => Date.now()) {
    this.pool = new LanguageServerPool(factory, clock);
  }

  /** Debounce eligible writes for 100 ms per scoped document key. */
  private debounce(key: string, signal: AbortSignal, ms = CODE_INTELLIGENCE_LIMITS.debounceMs): Promise<void> {
    if (signal.aborted) return Promise.reject(new HarnessError("CANCELLED", "The diagnostic observation was cancelled."));
    const pending = this.debounced.get(key);
    if (pending) { clearTimeout(pending.timer); pending.resolve(); this.debounced.delete(key); }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        if (this.debounced.get(key)?.timer === timer) this.debounced.delete(key);
        reject(new HarnessError("CANCELLED", "The diagnostic observation was cancelled."));
      };
      const done = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      const timer = setTimeout(() => {
        if (this.debounced.get(key)?.timer === timer) this.debounced.delete(key);
        done();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
      this.debounced.set(key, { timer, resolve: done });
    });
  }

  private async syncDocument(entry: PoolEntry, input: ObserveInput): Promise<LspDocument> {
    const uri = pathToFileURL(input.path).href;
    const existing = entry.documents.get(uri);
    const version = (existing?.version ?? 0) + 1;
    const document: LspDocument = { path: input.path, uri, languageId: input.language, version, digest: input.afterDigest, text: input.text };
    if (existing) await entry.adapter.changeDocument(document, input.signal);
    else await entry.adapter.openDocument(document, input.signal);
    entry.documents.set(uri, document);
    return document;
  }

  /** Inline diagnostics get a 250 ms budget; delayed observation gets 5 s. A
   * timeout returns UNAVAILABLE without undoing a successful edit. */
  async observe(input: ObserveInput): Promise<DiagnosticObservationV1> {
    const budget = input.wait === "inline" ? CODE_INTELLIGENCE_LIMITS.inlineDiagnosticMs : CODE_INTELLIGENCE_LIMITS.delayedDiagnosticMs;
    const started = this.clock();
    const debounceKey = `${this.pool.keyFor(input.root, input.descriptor, input.profileDigest)}\0${input.workspaceIdentity}\0${input.path}`;
    try {
      await this.debounce(debounceKey, input.signal);
      const remaining = budget - (this.clock() - started);
      if (remaining <= 0) return this.unavailable(input);
      const entry = await this.pool.acquire(input.root, input.descriptor, input.profileDigest);
      try {
        const document = await this.withDeadline(this.syncDocument(entry, input), remaining, input.signal);
        const raw = await this.withDeadline(entry.adapter.pullDiagnostics(document, input.signal), budget - (this.clock() - started), input.signal);
        // A newer sync on this document or pool invalidation/revocation while
        // awaiting diagnostics makes the result superseded: report STALE
        // instead of CURRENT and never overwrite a newer baseline.
        const superseded = !this.pool.isCurrent(entry)
          || (entry.documents.get(document.uri)?.version ?? document.version) > document.version;
        const lines = splitLines(input.text);
        if (!Array.isArray(raw)) invalidAdapterOutput("diagnostic evidence must be an array");
        const diagnostics = raw.slice(0, CODE_INTELLIGENCE_LIMITS.diagnostics).map(item => this.normalize(checkedAdapterDiagnostic(item), input.path, lines, entry.adapter.encoding));
        const baselineKey = `${entry.key}\0${input.workspaceIdentity}\0${input.path}`;
        const baseline = this.baselines.get(baselineKey);
        const baselineStatus = baseline && baseline.seq === entry.seq && input.beforeDigest !== null && baseline.digest === input.beforeDigest ? "AVAILABLE" : "UNAVAILABLE";
        if (!superseded)
          this.baselines.set(baselineKey, { seq: entry.seq, digest: input.afterDigest, version: document.version, diagnostics });
        return diagnosticObservationV1Schema.parse({
          version: 1, workspaceIdentity: input.workspaceIdentity, language: input.language,
          serverIdentity: entry.adapter.serverIdentity, editInvocationId: input.editInvocationId,
          documentVersion: document.version, beforeDigest: input.beforeDigest, afterDigest: input.afterDigest,
          rangeEncoding: "UTF16", baselineStatus, diagnostics,
          state: superseded ? "STALE" : "CURRENT", observedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (error instanceof HarnessError && error.code === "UNAVAILABLE") {
          // The server may be wedged; drop it from the pool now and let its
          // shutdown run in the background — awaiting it could stall the
          // UNAVAILABLE answer behind a hung server's shutdown timeout.
          this.pool.retire(entry.key);
          return this.unavailable(input);
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof HarnessError && error.code === "UNAVAILABLE") return this.unavailable(input);
      throw error;
    }
  }

  /** Server ranges arrive in the negotiated encoding; observations are
   * stored in canonical UTF-16 units against the synced text. */
  private normalize(item: LspDiagnostic, path: string, lines: readonly string[], encoding: RangeEncoding): CodeDiagnostic {
    const line = (index: number) => stripEol(lines[index] ?? "");
    const convert = (position: CodePosition): CodePosition => {
      assertAdapterPositionInLines(position, lines, encoding);
      return {
        line: position.line,
        character: toUtf16Offset(line(position.line), position.character, encoding),
      };
    };
    return {
      path,
      range: { start: convert(item.range.start), end: convert(item.range.end) },
      severity: SEVERITIES[item.severity ?? 1] ?? "error",
      ...(item.code !== undefined ? { code: String(item.code).slice(0, 256) } : {}),
      message: String(item.message ?? "").slice(0, 16384),
      ...(item.source ? { source: String(item.source).slice(0, 256) } : {}),
    };
  }

  private unavailable(input: ObserveInput): DiagnosticObservationV1 {
    return diagnosticObservationV1Schema.parse({
      version: 1, workspaceIdentity: input.workspaceIdentity, language: input.language,
      serverIdentity: "unavailable", editInvocationId: input.editInvocationId,
      documentVersion: 0, beforeDigest: input.beforeDigest, afterDigest: input.afterDigest,
      rangeEncoding: "UTF16", baselineStatus: "UNAVAILABLE", diagnostics: [],
      state: "UNAVAILABLE", observedAt: new Date().toISOString(),
    });
  }

  /** Mark an observation stale when the document moved on after it. */
  async markStale(input: ObserveInput, observation: DiagnosticObservationV1): Promise<DiagnosticObservationV1> {
    const key = `${this.pool.keyFor(input.root, input.descriptor, input.profileDigest)}\0${input.workspaceIdentity}\0${input.path}`;
    const current = this.baselines.get(key);
    if (current && current.digest !== observation.afterDigest)
      return { ...observation, state: "STALE" };
    return observation;
  }

  /** Introduced or worsened diagnostics: only when the before/after comparison
   * is valid. An unavailable earlier baseline yields the whole result as
   * baseline-unavailable — never calls every existing error new. */
  diffDiagnostics(before: DiagnosticObservationV1 | null, after: DiagnosticObservationV1): { introduced: CodeDiagnostic[]; existing: CodeDiagnostic[]; baselineStatus: "AVAILABLE" | "UNAVAILABLE" } {
    if (!before || after.baselineStatus === "UNAVAILABLE" || before.state !== "CURRENT" || before.afterDigest !== after.beforeDigest)
      return { introduced: [], existing: [...after.diagnostics], baselineStatus: "UNAVAILABLE" };
    const seen = new Set(before.diagnostics.map(d => JSON.stringify([d.path, d.range, d.severity, d.message])));
    const introduced = after.diagnostics.filter(d => !seen.has(JSON.stringify([d.path, d.range, d.severity, d.message])));
    const existing = after.diagnostics.filter(d => seen.has(JSON.stringify([d.path, d.range, d.severity, d.message])));
    return { introduced, existing, baselineStatus: "AVAILABLE" };
  }

  private async withDeadline<T>(work: Promise<T>, budgetMs: number, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw new HarnessError("CANCELLED", "The diagnostic observation was cancelled.");
    if (budgetMs <= 0) throw new HarnessError("UNAVAILABLE", "The diagnostic observation exceeded its budget.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_a, reject) => {
          timer = setTimeout(() => reject(new HarnessError("UNAVAILABLE", "The diagnostic observation exceeded its budget.")), budgetMs);
          onAbort = () => reject(new HarnessError("CANCELLED", "The diagnostic observation was cancelled."));
          signal.addEventListener("abort", onAbort, { once: true });
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
    }
  }

  // -------------------------------------------------------------------------
  // Bounded navigation: read-only; URIs restricted to granted roots; at most
  // 100 returned locations with an explicit truncation marker.
  // -------------------------------------------------------------------------

  async navigate(input: {
    root: string; path: string; language: string; descriptor: LanguageServerDescriptor; profileDigest: string;
    kind: NavigationKind; position: CodePosition; grantedRoots: readonly string[]; signal: AbortSignal;
    text: string; afterDigest: string;
  }): Promise<{ locations: { path: string; range: CodeRange }[]; truncated: boolean; hover?: string }> {
    const entry = await this.pool.acquire(input.root, input.descriptor, input.profileDigest);
    const document = await this.syncDocument(entry, {
      workspaceIdentity: "", root: input.root, language: input.language, descriptor: input.descriptor,
      profileDigest: input.profileDigest, path: input.path, beforeDigest: null, afterDigest: input.afterDigest,
      text: input.text, editInvocationId: null, wait: "inline", signal: input.signal,
    });
    const position: CodePosition = {
      line: input.position.line,
      character: fromUtf16Offset(splitLines(input.text)[input.position.line] ?? "", input.position.character, entry.adapter.encoding),
    };
    const raw = await entry.adapter.navigate(input.kind, document, position, input.signal);
    if (input.kind === "hover") {
      const contents = (raw as { contents?: unknown } | null)?.contents;
      const text = typeof contents === "string" ? contents
        : contents && typeof contents === "object" && "value" in (contents as Record<string, unknown>) ? String((contents as { value: unknown }).value)
        : "";
      return { locations: [], truncated: false, hover: text.slice(0, 16384) };
    }
    const canonicalRoots = await Promise.all(input.grantedRoots.map(root => canonical(root).catch(() => resolve(root))));
    const canonicalDocPath = await canonical(input.path).catch(() => resolve(input.path));
    const encoding = entry.adapter.encoding;
    const linesByPath = new Map<string, string[]>();
    const loadLines = async (targetPath: string): Promise<string[]> => {
      const cached = linesByPath.get(targetPath);
      if (cached) return cached;
      const text = targetPath === canonicalDocPath
        ? input.text
        : (await readBoundFile(targetPath, 32 * 1024 * 1024)).toString("utf8");
      const lines = splitLines(text);
      linesByPath.set(targetPath, lines);
      return lines;
    };
    const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const locations: { path: string; range: CodeRange }[] = [];
    let truncated = false;
    for (const item of items) {
      const record = adapterRecord(item);
      if (!record) invalidAdapterOutput("navigation location evidence must be an object");
      const uri = record.uri, rawRange = record.range;
      if (uri === undefined || rawRange === undefined) invalidAdapterOutput("navigation location evidence is not a supported location");
      if (typeof uri !== "string") invalidAdapterOutput("a navigation URI must be a string");
      let range = checkedAdapterRange(rawRange);
      let path: string;
      try { path = await canonical(fileURLToPath(uri)); }
      catch { continue; }
      // File URIs outside every current granted root are refused.
      if (!canonicalRoots.some(root => inside(root, path))) continue;
      if (locations.length >= CODE_INTELLIGENCE_LIMITS.navigationResults) { truncated = true; break; }
      if (encoding !== "UTF16") {
        let lines: string[];
        try { lines = await loadLines(path); }
        catch { continue; }
        const convert = (pos: CodePosition): CodePosition => {
          assertAdapterPositionInLines(pos, lines, encoding);
          return { line: pos.line, character: toUtf16Offset(stripEol(lines[pos.line] ?? ""), pos.character, encoding) };
        };
        range = { start: convert(range.start), end: convert(range.end) };
      }
      locations.push({ path, range });
    }
    if (items.length > CODE_INTELLIGENCE_LIMITS.navigationResults) truncated = true;
    return { locations, truncated };
  }

  // -------------------------------------------------------------------------
  // Rename: preview, exact approval, then guarded apply under the workspace
  // mutation lock. A multi-file filesystem operation is not a database
  // transaction — recovery reconciles each path.
  // -------------------------------------------------------------------------

  /** Build a rename plan from a server WorkspaceEdit. Only text edits to
   * existing files inside the granted root survive; create/delete/move/
   * resource operations and ungranted roots reject the whole plan. */
  async planRename(input: {
    root: string; descriptor: LanguageServerDescriptor; profileDigest: string;
    path: string; language: string; position: CodePosition; newName: string;
    grantedRoots: readonly string[]; workspaceIdentity: string; approvalId: string;
    signal: AbortSignal; text: string; afterDigest: string;
  }): Promise<RenamePlanV1> {
    const entry = await this.pool.acquire(input.root, input.descriptor, input.profileDigest);
    const document = await this.syncDocument(entry, {
      workspaceIdentity: input.workspaceIdentity, root: input.root, language: input.language,
      descriptor: input.descriptor, profileDigest: input.profileDigest, path: input.path,
      beforeDigest: null, afterDigest: input.afterDigest, text: input.text,
      editInvocationId: null, wait: "inline", signal: input.signal,
    });
    // Positions inside the rename exchange use the negotiated adapter encoding;
    // plan ranges are canonicalized to UTF16 for storage and apply.
    const encoding = entry.adapter.encoding;
    const lineAt = (text: string, line: number) => stripEol(splitLines(text)[line] ?? "");
    const serverPosition = { line: input.position.line, character: fromUtf16Offset(lineAt(input.text, input.position.line), input.position.character, encoding) };
    const edit = await entry.adapter.rename(document, serverPosition, input.newName, input.signal);
    if (!adapterRecord(edit)) invalidAdapterOutput("rename evidence must be an object");
    if (edit.changes !== undefined && !adapterRecord(edit.changes)) invalidAdapterOutput("rename changes must use URI object evidence");
    if (edit.documentChanges !== undefined && !Array.isArray(edit.documentChanges)) invalidAdapterOutput("rename document changes must be an array");
    // Resource operations (create/delete/move/rename-file) are not supported.
    if (Array.isArray(edit.documentChanges) && edit.documentChanges.some(change => {
      const record = adapterRecord(change);
      if (!record) invalidAdapterOutput("a document change must be an object");
      const kinds = record!.kind;
      return kinds === "create" || kinds === "rename" || kinds === "delete";
    })) throw new HarnessError("CAPABILITY_DENIED", "The rename requires file resource operations, which this plan does not support.");
    const edits: { path: string; edits: TextEdit[] }[] = [];
    const collect = (uri: unknown, list: unknown) => {
      if (typeof uri !== "string") invalidAdapterOutput("a rename target URI must be a string");
      if (!Array.isArray(list)) invalidAdapterOutput("rename edits for a target must be an array");
      let path: string;
      try { path = resolve(fileURLToPath(uri)); } catch { throw new HarnessError("CAPABILITY_DENIED", "The rename targets an unreadable file URI."); }
      if (!input.grantedRoots.some(root => inside(root, path)))
        throw new HarnessError("CAPABILITY_DENIED", "The rename targets a file outside the granted roots.");
      edits.push({ path, edits: list.map(checkedAdapterTextEdit) });
    };
    if (edit.changes) for (const [uri, list] of Object.entries(edit.changes)) collect(uri, list);
    if (Array.isArray(edit.documentChanges)) {
      for (const change of edit.documentChanges) {
        const doc = adapterRecord(change);
        if (!doc) invalidAdapterOutput("a document change must be an object");
        const textDocument = adapterRecord(doc!.textDocument);
        if (!textDocument || !Array.isArray(doc!.edits))
          throw new HarnessError("CAPABILITY_DENIED", "The rename returned an unsupported change shape.");
        collect(textDocument.uri, doc!.edits);
      }
    }
    if (edits.length > CODE_INTELLIGENCE_LIMITS.renameFiles) throw new HarnessError("RESOURCE_LIMIT", "The rename exceeds the file bound.");
    const targetIdentities = new Set<string>();
    for (const target of edits) {
      let identity: string;
      try { identity = await canonical(target.path); }
      catch (error) {
        if (error instanceof HarnessError && error.code === "INVALID_RESOURCE")
          throw new HarnessError("CAPABILITY_DENIED", "The rename targets a missing or unreadable file.");
        throw error;
      }
      if (targetIdentities.has(identity)) invalidAdapterOutput("rename evidence repeats a target file");
      targetIdentities.add(identity);
    }
    const expectedBeforeDigests: { path: string; digest: string }[] = [];
    const sourceVersions: RenamePlanV1["sourceVersions"] = [];
    for (const target of edits) {
      const bytes = await readBoundFile(target.path, 32 * 1024 * 1024).catch(() => { throw new HarnessError("CAPABILITY_DENIED", "The rename targets a missing or unreadable file."); });
      const text = bytes.toString("utf8");
      if (target.path === resolve(input.path) && sha(bytes) !== input.afterDigest)
        throw new HarnessError("PRECONDITION_FAILED", "The document on disk differs from the synced text; sync the document before renaming.");
      // Convert server ranges (adapter encoding) into canonical UTF16 ranges.
      const lines = splitLines(text);
      const convert = (position: CodePosition): CodePosition => {
        assertAdapterPositionInLines(position, lines, encoding);
        return {
          line: position.line, character: toUtf16Offset(lineAt(text, position.line), position.character, encoding),
        };
      };
      target.edits = target.edits.map(item => ({ range: { start: convert(item.range.start), end: convert(item.range.end) }, newText: item.newText }));
      validateAdapterEditOrdering(target.edits);
      expectedBeforeDigests.push({ path: target.path, digest: sha(bytes) });
      const doc = entry.documents.get(pathToFileURL(target.path).href);
      sourceVersions.push({ path: target.path, documentVersion: doc?.version ?? 0, digest: sha(bytes) });
    }
    return renamePlanV1Schema.parse({
      version: 1, planId: randomUUID(), workspaceIdentity: input.workspaceIdentity,
      serverVersion: entry.adapter.serverIdentity, sourceVersions, textEdits: edits,
      expectedBeforeDigests, exactApprovalId: input.approvalId,
    });
  }

  /** Guarded apply: validate every target/preimage while holding the workspace
   * mutation lock; write the durable recovery journal and backups before the
   * first change. */
  async applyRename(input: Parameters<typeof applyCodeRename>[0]): Promise<RenameRecoveryResult> {
    return applyCodeRename(input);
  }

  /** Post-crash reconcile: each path independently. Restores a path only when
   * its current bytes match the bundle's written postimage; an external edit
   * stops recovery with PARTIAL_RECOVERY_REQUIRED — never a silent overwrite. */
  async recoverRename(input: Parameters<typeof recoverCodeRename>[0]): Promise<RenameRecoveryResult> {
    return recoverCodeRename(input);
  }

  async dispose(): Promise<void> { await this.pool.dispose(); }
}

// ---------------------------------------------------------------------------
// Flag gates. Only the host-owned registry keys exist; default false.
// ---------------------------------------------------------------------------

export function requireCodeIntelligenceFlag(flag: Extract<RegisteredHostFlag, `coding.${string}`>, env: Readonly<Record<string, string | undefined>> = process.env): void {
  if (!hostFlagEnabled(flag, env))
    throw new HarnessError("CAPABILITY_DENIED", `The ${flag} capability is disabled on this host.`);
}
