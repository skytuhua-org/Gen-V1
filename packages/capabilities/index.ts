import { z } from "zod";
import { randomUUID } from "node:crypto";
import { sha256Hex } from "../core/hash.ts";
import { readdir, stat, lstat, open, realpath } from "node:fs/promises";
import { dirname, join, relative, basename } from "node:path";
import { HarnessError, type DataRecord, type Operation } from "../contracts/index.ts";
import { toolSchemas, descriptions, type ToolName, type PdfArgs } from "./schemas.ts";
import { databaseJob, validateStatements } from "./database.ts";
import { inspectPdf, renderPdf } from "./pdf.ts";
import { gitExecutable, runProcess, type ForegroundProcessTimeoutDecision, type ForegroundProcessTimeoutOffer } from "./process.ts";
import { readBoundFile, removeOwnedFile, replaceOwnedFile, withPathGuard } from "../core/file-access.ts";
import { validateImageBytes } from "../core/generated-images.ts";
import { validateImageSavePath, writeImageFile } from "../core/image-save.ts";
import { withGitMetadata, type ManagedGitFamily } from "./git-access.ts";
import { validateCanonicalPng } from './signature-png.ts';
import { parseRepositoryTestOperation, requireRepositoryTestBinding, withRepositoryTestBinding, REPOSITORY_TEST_FOREGROUND_WAIT_MS } from './repository-test-binding.ts';
import { CodeIntelligence } from '../core/code-intelligence.ts';
import { renamePlanV1Schema } from '../contracts/code-intelligence.ts';
import { capabilityEnabled, type CapabilityFlagKey } from "../core/capability-flags.ts";
export interface DomainContext {
  threadId: string;
  signal: AbortSignal;
  resolveResource(id: string, relativePath?: string, write?: boolean): Promise<string>;
  denyFilePath?(grantRelativePath: string): boolean;
  withResource?<T>(id: string, relativePath: string | undefined, write: boolean, action: (path: string) => Promise<T>): Promise<T>;
  /** Host-owned byte read. The logical source path is preserved separately from
   * any platform descriptor used to obtain the bytes. */
  readResource?(id: string, relativePath: string | undefined, maxBytes: number): Promise<{ path: string; bytes: Buffer }>;
  managedGitFamily?(cwd: string): ManagedGitFamily | undefined | Promise<ManagedGitFamily | undefined>;
  publishData(value: unknown, provenance: string): DataRecord;
  prepareOperation(kind: string, args: Record<string, unknown>, resourceIds: string[], preconditions: Record<string, string>, description: string): Operation;
  progress(message: string, counts?: Record<string, number>): void;
  assertRepositoryTestTrust?(operation: Operation, binding: import('./repository-test-binding.ts').RepositoryTestBinding): void;
  foregroundProcessTimeout?(offer: ForegroundProcessTimeoutOffer): Promise<ForegroundProcessTimeoutDecision>;
  completedWrite?(evidence:{path:string;sha256:string;bytes:number}):void;
  preWrite?(evidence:{path:string;bytes:Uint8Array;sha256:string}):Promise<void>;
  harnessDataDir?: string;
  /** M-flagged feature reads scoped to this thread; absent on embedders without the host store. */
  readDependencyScan?(scanId?: string, cursor?: string): unknown;
}
export const DOMAIN_TOOLS = Object.entries(toolSchemas).map(([name, schema]) => ({ name, description: descriptions[name as ToolName], parameters: z.toJSONSchema(schema) as Record<string, unknown> }));
/** Domain tools hidden from discovery and denied at execution while their flag is off. */
export const FLAGGED_DOMAIN_TOOLS: Readonly<Partial<Record<ToolName, CapabilityFlagKey>>> = Object.freeze({ dependency_check_read: 'workspace.dependencyCheckV1' });

/** Domain tools currently enabled under the active host capability flags. */
export function enabledDomainTools() {
  return DOMAIN_TOOLS.filter(tool => {
    const flag = FLAGGED_DOMAIN_TOOLS[tool.name as ToolName];
    return !flag || capabilityEnabled(flag);
  });
}

function active(ctx: DomainContext) { if (ctx.signal.aborted) throw new HarnessError("CANCELLED", "Operation cancelled"); }
function parse<N extends ToolName>(name: N, args: unknown): z.infer<(typeof toolSchemas)[N]> {
  const result = toolSchemas[name].safeParse(args);
  if (!result.success) throw new HarnessError("INVALID_TOOL_ARGUMENTS", `Invalid ${name} arguments`, result.error.issues.map(i => ({ path: i.path, message: i.message })));
  return result.data as z.infer<(typeof toolSchemas)[N]>;
}
async function access<T>(ctx: DomainContext, id: string, path: string | undefined, write: boolean, action: (filename: string) => Promise<T>): Promise<T> {
  active(ctx);
  if (ctx.withResource) return ctx.withResource(id, path, write, async filename => { active(ctx); return action(filename); });
  // Embedders without the host API still receive a native pathname guard.
  const filename = await ctx.resolveResource(id, path, write);
  return withPathGuard([{ path: filename, leaf: !write }], ctx.signal, async () => { active(ctx); return action(filename); });
}
async function readResource(ctx: DomainContext, resourceId: string, path?: string, maxBytes = 8 * 1024 * 1024) {
  if (ctx.readResource) {
    active(ctx);
    const source = await ctx.readResource(resourceId, path, maxBytes);
    active(ctx);
    return { filename: source.path, bytes: source.bytes, sha256: sha256Hex(source.bytes) };
  }
  return access(ctx, resourceId, path, false, async filename => {
    const bytes = await readBoundFile(filename, maxBytes); active(ctx);
    return { filename, bytes, sha256: sha256Hex(bytes) };
  });
}
function pdfResources(args: PdfArgs): string[] {
  return [...new Set([args.resourceId, args.exportResourceId, ...(args.signatures ?? []).flatMap(mark => mark.kind === 'image' ? [mark.resourceId] : [])])];
}
async function signatureImages(ctx: DomainContext, args: PdfArgs, expected?: Record<string, string>) {
  const images = new Map<string, Uint8Array>(), hashes: Record<string, string> = {};
  for (const mark of args.signatures ?? []) {
    if (mark.kind !== 'image' || images.has(mark.resourceId)) continue;
    const image = await readResource(ctx, mark.resourceId, undefined, 512 * 1024), key = 'signature:' + mark.resourceId;
    if (expected && image.sha256 !== expected[key]) throw new HarnessError('PRECONDITION_FAILED', 'Signature image changed since preparation');
    validateCanonicalPng(image.bytes); images.set(mark.resourceId, image.bytes); hashes[key] = image.sha256;
  }
  return { images, hashes };
}
function utf8(bytes: Uint8Array): string { try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new HarnessError("UNSUPPORTED_ENCODING", "Select a UTF-8 text file"); } }
type FileReplaceWriteArgs = z.infer<typeof toolSchemas.file_replace_prepare> | z.infer<typeof toolSchemas.file_patch_prepare>;
function parseFileReplaceWriteArgs(args: unknown): FileReplaceWriteArgs {
  return args && typeof args === 'object' && Array.isArray((args as { edits?: unknown }).edits)
    ? parse('file_patch_prepare', args)
    : parse('file_replace_prepare', args);
}
function applyExactEdits(text: string, edits: z.infer<typeof toolSchemas.file_patch_prepare>['edits']): string {
  if (edits.reduce((sum, edit) => sum + Buffer.byteLength(edit.find) + Buffer.byteLength(edit.replace), 0) > 512_000)
    throw new HarnessError('RESOURCE_LIMIT', 'Exact edit payload exceeds 512 KiB');
  let result = text;
  for (const edit of edits) {
    if (edit.find === edit.replace) throw new HarnessError('INVALID_TOOL_ARGUMENTS', 'An exact edit must change its anchor text');
    const first = result.indexOf(edit.find);
    if (first < 0) throw new HarnessError('PRECONDITION_FAILED', 'Exact edit anchor is absent from the verified file');
    if (first !== result.lastIndexOf(edit.find)) throw new HarnessError('INVALID_TOOL_ARGUMENTS', 'Exact edit anchor must occur exactly once');
    result = result.slice(0, first) + edit.replace + result.slice(first + edit.find.length);
  }
  if (result === text) throw new HarnessError('INVALID_TOOL_ARGUMENTS', 'Exact edits must change the file');
  return result;
}
function fileReplaceContent(args: FileReplaceWriteArgs, sourceText: string): string {
  const content = 'content' in args ? args.content : applyExactEdits(sourceText, args.edits);
  if (Buffer.byteLength(content) > 2 * 1024 * 1024) throw new HarnessError('RESOURCE_LIMIT', 'Replacement content exceeds 2 MiB');
  return content;
}
function provenance(resourceId: string, path: string | undefined, hash: string) { return `resource:${resourceId}${path ? `/${path}` : ""}; sha256:${hash}`; }
function publish(ctx: DomainContext, value: unknown, source: string) {
  // SQLite values may include bytes or bigint; publish JSON-compatible data for every category.
  return ctx.publishData(JSON.parse(JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? { base64: Buffer.from(v).toString("base64") } : v)), source);
}
const gitPrefix = ["--no-pager", "--no-replace-objects", "-c", "core.fsmonitor=false", "-c", "diff.external=", "-c", "core.pager=cat", "-c", "core.hooksPath=", "-c", "core.untrackedCache=false", "-c", "core.attributesFile=", "-c", "core.excludesFile=", "-c", "mailmap.file=", "-c", "mailmap.blob=", "-c", "log.showSignature=false", "-c", "protocol.allow=never"];
async function gitExec(ctx: DomainContext, resourceId: string, args: string[]) {
  return access(ctx, resourceId, undefined, false, async cwd => {
  return withGitMetadata(cwd, ctx.signal, async (metadata, worktree,signal) => {
  const prefix = [...gitPrefix, `--git-dir=${metadata}`, `--work-tree=${worktree}`];
  const top = await runProcess(gitExecutable(), [...prefix, "rev-parse", "--show-toplevel"], worktree, signal, m => ctx.progress(m));
  if (top.exitCode !== 0 || top.cancelled || top.timedOut) throw new HarnessError("GIT_ERROR", "Selected resource is not an available repository", top);
  const [grantedRoot, gitRoot] = await Promise.all([realpath(worktree), realpath(top.stdout.trim())]);
  if (relative(grantedRoot, gitRoot) !== "") throw new HarnessError("GRANT_REQUIRED", "Grant the repository root explicitly");
  return runProcess(gitExecutable(), [...prefix, ...args], worktree, signal, m => ctx.progress(m));
  }, await ctx.managedGitFamily?.(cwd));
  });
}
async function git(ctx: DomainContext, resourceId: string, args: string[]) {
  const result = await gitExec(ctx, resourceId, args);
  return publish(ctx, result, `resource:${resourceId}; git ${args[0]}; actual exit:${result.exitCode}`);
}
function unquoteGitPath(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  const bytes: number[] = [], backslash = String.fromCharCode(92);
  let index = 1;
  while (index < raw.length && raw[index] !== '"') {
    const ch = raw[index++]!;
    if (ch !== backslash) { bytes.push(...Buffer.from(ch, "utf8")); continue; }
    const escaped = raw[index++];
    if (escaped === undefined) break;
    const simple: Record<string, string> = { a: String.fromCharCode(7), b: String.fromCharCode(8), f: String.fromCharCode(12), n: String.fromCharCode(10), r: String.fromCharCode(13), t: String.fromCharCode(9), v: String.fromCharCode(11) };
    if (escaped === backslash || escaped === '"') bytes.push(...Buffer.from(escaped, "utf8"));
    else if (simple[escaped] !== undefined) bytes.push(...Buffer.from(simple[escaped], "utf8"));
    else if (/[0-7]/.test(escaped)) {
      const octal = escaped + raw.slice(index, index + 2);
      if (/^[0-7]{3}$/.test(octal)) { bytes.push(parseInt(octal, 8)); index += 2; }
    }
  }
  return Buffer.from(bytes).toString("utf8");
}
function stripDiffPrefix(raw: string): string | null {
  const unquoted = unquoteGitPath(raw);
  if (!unquoted || unquoted === "/dev/null") return null;
  if (unquoted.startsWith("a/") || unquoted.startsWith("b/")) return unquoted.slice(2);
  return unquoted;
}
function diffPath(line: string): string | null {
  const raw = unquoteGitPath(line.slice(4).split(String.fromCharCode(9))[0]!);
  if (raw === "/dev/null") return null;
  const prefix = raw.startsWith("a/") ? "a/" : raw.startsWith("b/") ? "b/" : null;
  return prefix ? raw.slice(2) : null;
}
function readGitToken(text: string, start: number): { token: string; next: number } | null {
  let index = start;
  while (index < text.length && text[index] === " ") index += 1;
  if (index >= text.length) return null;
  if (text[index] === '"') {
    let end = index + 1;
    while (end < text.length) {
      if (text[end] === "\\") { end += 2; continue; }
      if (text[end] === '"') { end += 1; break; }
      end += 1;
    }
    return { token: text.slice(index, end), next: end };
  }
  const space = text.indexOf(" ", index);
  const end = space < 0 ? text.length : space;
  return { token: text.slice(index, end), next: end };
}
function diffHeaderPaths(line: string): string[] {
  if (line.startsWith("--- ") || line.startsWith("+++ ")) {
    const path = diffPath(line);
    return path ? [path] : [];
  }
  for (const prefix of ["rename from ", "rename to ", "copy from ", "copy to "]) {
    if (line.startsWith(prefix)) {
      const path = unquoteGitPath(line.slice(prefix.length).trim());
      return path ? [path] : [];
    }
  }
  if (line.startsWith("Binary files ") && line.endsWith(" differ")) {
    const inner = line.slice("Binary files ".length, -" differ".length);
    const split = inner.indexOf(" and ");
    if (split > 0) {
      return [stripDiffPrefix(inner.slice(0, split)), stripDiffPrefix(inner.slice(split + 5))].filter((p): p is string => Boolean(p));
    }
    return [];
  }
  if (line.startsWith("diff --git ")) {
    const rest = line.slice("diff --git ".length);
    if (rest.startsWith('"')) {
      const first = readGitToken(rest, 0);
      const second = first ? readGitToken(rest, first.next) : null;
      return [first?.token, second?.token].map(t => (t ? stripDiffPrefix(t) : null)).filter((p): p is string => Boolean(p));
    }
    const split = rest.indexOf(" b/");
    if (split > 0) {
      return [stripDiffPrefix(rest.slice(0, split)), stripDiffPrefix(rest.slice(split + 1))].filter((p): p is string => Boolean(p));
    }
  }
  return [];
}
export function assertDiffPatchAllowed(ctx: Pick<DomainContext, 'denyFilePath'>, patch: string): void {
  let inHunk = false;
  for (const rawLine of patch.split(String.fromCharCode(10))) {
    const line = rawLine.endsWith(String.fromCharCode(13)) ? rawLine.slice(0, -1) : rawLine;
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@ ")) { inHunk = true; continue; }
    if (inHunk) continue;
    for (const path of diffHeaderPaths(line)) {
      if (ctx.denyFilePath?.(path)) throw new HarnessError("CAPABILITY_DENIED", "The repository diff includes a file denied by agent file policy");
    }
  }
}
export function filterPorcelainStatus(stdout: string, denyFilePath: (grantRelativePath: string) => boolean): string {
  const isDenied = (raw: string): boolean => {
    const unquoted = unquoteGitPath(raw.trim());
    if (!unquoted) return false;
    const trimmed = unquoted.endsWith("/") ? unquoted.slice(0, -1) : unquoted;
    return denyFilePath(unquoted) || (trimmed !== unquoted && denyFilePath(trimmed));
  };
  const lines = stdout.split(String.fromCharCode(10));
  const kept: string[] = [];
  for (const rawLine of lines) {
    const cr = rawLine.endsWith(String.fromCharCode(13));
    const line = cr ? rawLine.slice(0, -1) : rawLine;
    if (line.length < 4) { kept.push(rawLine); continue; }
    const status = line.slice(0, 2);
    const payload = line.slice(3);
    let denied = false;
    if ((status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") && payload.includes(" -> ")) {
      const arrow = payload.indexOf(" -> ");
      denied = isDenied(payload.slice(0, arrow)) || isDenied(payload.slice(arrow + 4));
    } else {
      denied = isDenied(payload);
    }
    if (!denied) kept.push(rawLine);
  }
  return kept.join(String.fromCharCode(10));
}
export async function handleDomainTool(name: string, rawArgs: unknown, ctx: DomainContext): Promise<unknown> {
  const flag = FLAGGED_DOMAIN_TOOLS[name as ToolName];
  if (flag && !capabilityEnabled(flag)) throw new HarnessError("CAPABILITY_DENIED", "This domain tool is disabled");
  active(ctx);
  if (!Object.hasOwn(toolSchemas, name)) throw new HarnessError("UNKNOWN_TOOL", `Unknown domain tool ${name}`);
  // Dispatch parses each schema explicitly, preserving type narrowing and rejecting unknown props.
  switch (name as ToolName) {
    case "repository_files": {
      const a = parse("repository_files", rawArgs), entries: { path: string; bytes: number }[] = []; let visited = 0, truncated = false;
      async function walk(path?: string) {
        const contents = await access(ctx, a.resourceId, path, false, dir => readdir(dir, { withFileTypes: true }));
        for (const entry of contents) {
          if ([".git", "node_modules"].includes(entry.name) || entry.isSymbolicLink()) continue;
          if (++visited > 10_000 || entries.length >= (a.limit ?? 500)) { truncated = true; return; }
          const child = path ? `${path}/${entry.name}` : entry.name;
          if (ctx.denyFilePath?.(child)) continue;
          if (entry.isDirectory()) await walk(child);
          else if (entry.isFile()) { const bytes = await access(ctx, a.resourceId, child, false, async resolved => (await stat(resolved)).size); entries.push({ path: child, bytes }); }
          if (truncated) return;
        }
      }
      await walk(a.path); return publish(ctx, { entries, truncated }, `resource:${a.resourceId}; file listing`);
    }
    case "repository_search": {
      const a = parse("repository_search", rawArgs), maxMatches = a.maxMatches ?? 20;
      const matches: { path: string; line: number; text: string; occurrences?: number }[] = [];
      const sources: { path: string; bytes: number; sha256: string }[] = [];
      let visited = 0, scannedBytes = 0, scannedFiles = 0, skippedFiles = 0, excerptChars = 0, matchTotal = 0, truncated = false, scanLimited = false;
      const needle = a.caseSensitive ? a.query : a.query.toLowerCase();
      const previews: { path: string; text: string }[] = [];
      const scan = (path: string, bytes: Uint8Array) => {
        const text = utf8(bytes);
        if (previews.length < 3) previews.push({ path, text: text.slice(0, 240) });
        const lines = text.split(String.fromCharCode(10)).map(line => line.endsWith(String.fromCharCode(13)) ? line.slice(0, -1) : line);
        for (const [index, line] of lines.entries()) {
          const haystack = a.caseSensitive ? line : line.toLowerCase();
          let position = 0;
          for (;;) {
            if (matchTotal >= maxMatches) { truncated = true; scanLimited = true; return; }
            const at = haystack.indexOf(needle, position);
            if (at < 0) break;
            const start = Math.max(0, at - 160), end = Math.min(line.length, at + a.query.length + 220);
            const text = (start ? '…' : '') + line.slice(start, end) + (end < line.length ? '…' : '');
            const prior = matches.find(match => match.path === path && match.line === index + 1 && match.text === text);
            if (prior) { prior.occurrences = (prior.occurrences ?? 1) + 1; matchTotal++; }
            else {
              if (excerptChars + text.length > 8192) { truncated = true; scanLimited = true; return; }
              excerptChars += text.length;
              matches.push({ path, line: index + 1, text }); matchTotal++;
            }
            position = at + needle.length;
          }
        }
      };
      const scanFile = async (path: string) => {
        if (ctx.denyFilePath?.(path)) throw new HarnessError("CAPABILITY_DENIED", "The repository search path is denied by agent file policy");
        if (matchTotal >= maxMatches || scannedBytes >= 16 * 1024 * 1024 || scannedFiles >= 256) { truncated = true; scanLimited = true; return; }
        try {
          const source = await readResource(ctx, a.resourceId, path);
          scannedBytes += source.bytes.byteLength;
          scannedFiles++;
          scan(path, source.bytes);
          if (sources.length < 64) sources.push({ path, bytes: source.bytes.byteLength, sha256: source.sha256 });
          else { truncated = true; scanLimited = true; }
        } catch (error) {
          if (!(error instanceof HarnessError) || !['RESOURCE_LIMIT', 'UNSUPPORTED_ENCODING'].includes(error.code)) throw error;
          truncated = true;
          skippedFiles++;
        }
      };
      if (a.path) await scanFile(a.path);
      else {
        const walk = async (path?: string): Promise<void> => {
          const contents = await access(ctx, a.resourceId, path, false, dir => readdir(dir, { withFileTypes: true }));
          for (const entry of contents) {
            if ([".git", "node_modules"].includes(entry.name) || entry.isSymbolicLink()) continue;
            if (++visited > 10_000 || matchTotal >= maxMatches || scannedBytes >= 16 * 1024 * 1024 || scannedFiles >= 256) { truncated = true; scanLimited = true; return; }
            const child = path ? `${path}/${entry.name}` : entry.name;
            if (ctx.denyFilePath?.(child)) continue;
            if (entry.isDirectory()) await walk(child);
            else if (entry.isFile()) await scanFile(child);
            if (scanLimited) return;
          }
        };
        await walk();
      }
      const fullProvenance = sources.length ? sources.map(file => provenance(a.resourceId, file.path, file.sha256)).join('; ') : `resource:${a.resourceId}; no readable matching source`;
      const provenanceSuffix = '; provenance truncated; exact source hashes are in value.sources';
      const source = fullProvenance.length <= 8192 ? fullProvenance : fullProvenance.slice(0, 8192 - provenanceSuffix.length) + provenanceSuffix;
      return publish(ctx, { matches, matchCount: matchTotal, truncated, sources, ...(skippedFiles ? { skippedFiles } : {}), ...(matches.length ? {} : { previews }) }, source);
    }
    case "repository_read":
    case "text_import": {
      const a = name === "repository_read" ? parse("repository_read", rawArgs) : parse("text_import", rawArgs);
      const source = await readResource(ctx, a.resourceId, a.path);
      return publish(ctx, { text: utf8(source.bytes), sha256: source.sha256, resourceId: a.resourceId, path: a.path ?? null, ...("title" in a ? { title: a.title } : {}) }, provenance(a.resourceId, a.path, source.sha256));
    }
    case "knowledge_publish": {
      const a = parse("knowledge_publish", rawArgs), sources = [];
      if (Buffer.byteLength(JSON.stringify(a.value)) > 512 * 1024) throw new HarnessError("RESOURCE_LIMIT", "Knowledge value exceeds 512 KiB");
      for (const source of a.sources) { const file = await readResource(ctx, source.resourceId, source.path); utf8(file.bytes); sources.push({ ...source, sha256: file.sha256 }); }
      return publish(ctx, { title: a.title, value: a.value, sources }, `Derived synthesis; ${sources.map(s => provenance(s.resourceId, s.path, s.sha256)).join("; ")}`);
    }
    case "repository_status": {
      const a = parse("repository_status", rawArgs);
      const result = await gitExec(ctx, a.resourceId, ["status", "--porcelain=v1", "--untracked-files=normal", "--ignore-submodules=all"]);
      const filtered = ctx.denyFilePath && result.exitCode === 0 && !result.cancelled && !result.timedOut
        ? { ...result, stdout: filterPorcelainStatus(result.stdout, ctx.denyFilePath) }
        : result;
      return publish(ctx, filtered, `resource:${a.resourceId}; git status; actual exit:${filtered.exitCode}`);
    }
    case "repository_diff": {
      const a = parse("repository_diff", rawArgs), base = ["diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=all", ...(a.staged ? ["--cached"] : [])];
      const selectors = ["--", ...(a.path ? [a.path] : [])];
      if (a.path) await ctx.resolveResource(a.resourceId, a.path, false);
      if (ctx.denyFilePath) {
        const names = await gitExec(ctx, a.resourceId, [...base, "--name-only", "-z", ...selectors]);
        if (names.exitCode === 0 && !names.cancelled && !names.timedOut) {
          for (const path of names.stdout.split("\0")) {
            if (path && ctx.denyFilePath(path)) throw new HarnessError("CAPABILITY_DENIED", "The repository diff includes a file denied by agent file policy");
          }
        }
      }
      const result = await gitExec(ctx, a.resourceId, [...base, ...selectors]);
      if (ctx.denyFilePath && result.exitCode === 0 && !result.cancelled && !result.timedOut) assertDiffPatchAllowed(ctx, result.stdout);
      return publish(ctx, result, `resource:${a.resourceId}; git diff; actual exit:${result.exitCode}`);
    }
    case "repository_log": { const a = parse("repository_log", rawArgs); return git(ctx, a.resourceId, ["log", `-n${a.limit ?? 10}`, "--format=%H%x09%aI%x09%s", "--no-decorate"]); }
    case "file_replace_prepare":
    case "file_patch_prepare": {
      const a: FileReplaceWriteArgs = name === 'file_patch_prepare' ? parse('file_patch_prepare', rawArgs) : parse('file_replace_prepare', rawArgs);
      const source = await readResource(ctx, a.resourceId, a.path), sourceText = utf8(source.bytes);
      if (source.sha256 !== a.expectedSha256) throw new HarnessError("PRECONDITION_FAILED", "File hash changed before preparation");
      const outputSha256 = sha256Hex(fileReplaceContent(a, sourceText));
      await ctx.resolveResource(a.resourceId, a.path, true);
      return ctx.prepareOperation("file.replace", a, [a.resourceId], { sha256: source.sha256, outputSha256 }, `Replace ${a.path ?? a.resourceId} if SHA-256 ${source.sha256} still matches`);
    }
    case "repository_test_prepare": {
      const a = parse("repository_test_prepare", rawArgs);
      return access(ctx, a.resourceId, undefined, false, async cwd => {
        const testPath = await ctx.resolveResource(a.resourceId, a.testFile, false);
        return withRepositoryTestBinding(cwd, testPath, a.testFile, ctx.signal, async binding =>
          ctx.prepareOperation("repository.test", { ...a, recipe: "node-test", executionBinding: binding }, [a.resourceId],
            { testSha256: binding.test.sha256 }, `Run exactly ${binding.executable.path} --test -- ${a.testFile} in ${binding.cwd.path}; this executes granted project code with local user privileges. Foreground waiting ends after ${binding.runtime.foregroundWaitMs / 1000} seconds; total runtime is hard-limited to ${binding.runtime.hardRuntimeMs / 1000} seconds from process start, including any approved background continuation`));
      });
    }
    case "database_inspect": {
      const a = parse("database_inspect", rawArgs);
      const result = await access(ctx, a.resourceId, a.path, false, path => databaseJob({ mode: "inspect", path, table: a.table, limit: a.limit }, ctx));
      return publish(ctx, result, provenance(a.resourceId, a.path, result.resourceVersion));
    }
    case "database_prepare": {
      const a = parse("database_prepare", rawArgs); validateStatements(a);
      const result = await access(ctx, a.resourceId, a.path, false, path => databaseJob({ mode: "prepare", path, statements: a.statements }, ctx));
      return ctx.prepareOperation(`database.${a.mode}`, a, [a.resourceId], { resourceVersion: result.resourceVersion }, `Apply ${a.statements.length} SQLite statements with exact counts, rollback and resource version ${result.resourceVersion}`);
    }
    case "dependency_check_read": {
      const a = parse("dependency_check_read", rawArgs);
      if (!ctx.readDependencyScan) throw new HarnessError("CAPABILITY_DENIED", "Dependency check evidence is unavailable in this host");
      return ctx.readDependencyScan(a.scanId, a.cursor);
    }
    case "pdf_inspect": {
      const a = parse("pdf_inspect", rawArgs), source = await readResource(ctx, a.resourceId, a.path, 32 * 1024 * 1024);
      return publish(ctx, { ...await inspectPdf(source.bytes, ctx.signal), sha256: source.sha256 }, provenance(a.resourceId, a.path, source.sha256));
    }
    case "pdf_prepare": {
      const a = parse("pdf_prepare", rawArgs), source = await readResource(ctx, a.resourceId, a.path, 32 * 1024 * 1024);
      const marks = await signatureImages(ctx, a);
      const rendered = await renderPdf(source.bytes, a, marks.images, ctx.signal); // Validate before offering approval; no writes.
      return ctx.prepareOperation("pdf.export", a, pdfResources(a), { sha256: source.sha256, ...marks.hashes, output: "absent", outputSha256: sha256Hex(rendered) }, `Fill PDF and place ${(a.signatures ?? []).length} visual signature marks in new local export ${a.outputPath}; no certificate or delivery`);
    }
    case "image_save_prepare": {
      const a = parse("image_save_prepare", rawArgs);
      const source = await readResource(ctx, a.resourceId, undefined, 21 * 1024 * 1024);
      const detected = validateImageBytes(source.bytes);
      const target = validateImageSavePath(a.path, detected.format);
      const exists = async (candidate: string): Promise<boolean> => access(ctx, a.projectResourceId, candidate, true, async filename => {
        try { await lstat(filename); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
      });
      const preconditions: Record<string, string> = { sha256: source.sha256 };
      let resolved = target;
      if (a.saveAsCopy === true) {
        const extension = resolved.slice(resolved.lastIndexOf("."));
        const stem = resolved.slice(0, resolved.length - extension.length);
        resolved = "";
        for (let index = 1; index <= 999; index++) {
          const candidate = index === 1 ? target : `${stem}-${index}${extension}`;
          if (!(await exists(candidate))) { resolved = candidate; break; }
        }
        if (!resolved) throw new HarnessError("PATH_CONFLICT", "No free copy name is available");
        preconditions.output = "absent";
      } else if (a.expectedSha256) {
        const current = await access(ctx, a.projectResourceId, target, true, async filename => {
          try {
            const info = await lstat(filename);
            if (!info.isFile() || info.isSymbolicLink()) throw new HarnessError("INVALID_RESOURCE", "Overwrite target must be a regular file");
            return sha256Hex(await readBoundFile(filename, 21 * 1024 * 1024));
          } catch (error) {
            if (error instanceof HarnessError) throw error;
            if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new HarnessError("PATH_CONFLICT", "No file exists at that path to overwrite");
            throw error;
          }
        });
        if (current !== a.expectedSha256) throw new HarnessError("PRECONDITION_FAILED", "The file on disk differs from expectedSha256");
        preconditions.outputSha256 = a.expectedSha256;
      } else {
        if (await exists(target)) throw new HarnessError("PATH_CONFLICT", "A file already exists at that path");
        preconditions.output = "absent";
      }
      const args = { ...a, resolvedPath: resolved };
      return ctx.prepareOperation("image.save", args, [a.resourceId, a.projectResourceId], preconditions, `Save image into the project as ${resolved}`);
    }
  }
}
function operationResources(operation: Operation, expected: string[]) {
  if (operation.resourceIds.length !== expected.length || expected.some(id => !operation.resourceIds.includes(id))) throw new HarnessError("INVALID_OPERATION", "Operation resources differ from prepared arguments");
}
export async function executeDomainOperation(operation: Operation, ctx: DomainContext): Promise<unknown> {
  active(ctx);
  if (operation.threadId !== ctx.threadId || !operation.approved || operation.status !== "running") throw new HarnessError("OPERATION_NOT_APPROVED", "Only the owning thread's approved running operation can execute");
  ctx.progress(`Executing ${operation.kind}`);
  switch (operation.kind) {
    case "file.replace": {
      const a = parseFileReplaceWriteArgs(operation.args); operationResources(operation, [a.resourceId]);
      if (operation.preconditions.sha256 !== a.expectedSha256) throw new HarnessError("PRECONDITION_FAILED", "Prepared file hash differs from arguments");
      return access(ctx, a.resourceId, a.path, true, async filename => {
      const source = await readResource(ctx, a.resourceId, a.path);
      if (source.sha256 !== operation.preconditions.sha256) throw new HarnessError("PRECONDITION_FAILED", "File hash changed since preparation");
      const content = fileReplaceContent(a, utf8(source.bytes)), outputSha256 = sha256Hex(content);
      if (typeof operation.preconditions.outputSha256 === 'string' && operation.preconditions.outputSha256 !== outputSha256) throw new HarnessError("PRECONDITION_FAILED", "Prepared file output hash differs from arguments");
      const info = await lstat(filename); if (!info.isFile() || info.isSymbolicLink()) throw new HarnessError("INVALID_RESOURCE", "Replacement requires a regular file");
      const temp = join(dirname(filename), `.${basename(filename)}.harness-${randomUUID()}.tmp`);
      const file = await open(temp, "wx", info.mode); let moved = false;
      const identity = await file.stat({ bigint: true });
      try {
        await file.writeFile(content, "utf8"); await file.sync(); await file.close();
        active(ctx); await ctx.resolveResource(a.resourceId, a.path, true);
        const preimage = await readResource(ctx, a.resourceId, a.path);
        if (preimage.sha256 !== operation.preconditions.sha256) throw new HarnessError("PRECONDITION_FAILED", "File changed immediately before replacement");
        await ctx.preWrite?.({path:source.filename,bytes:preimage.bytes,sha256:preimage.sha256});
        await replaceOwnedFile(temp, filename, identity, outputSha256, ctx.signal, operation.preconditions.sha256); moved = true;
      } finally { await file.close().catch(() => {}); if (!moved) await removeOwnedFile(temp, identity, new AbortController().signal).catch(() => {}); }
      const result = { resourceId: a.resourceId, path: a.path ?? null, sha256: outputSha256, bytes: Buffer.byteLength(content) };
      ctx.completedWrite?.({path:filename,sha256:result.sha256,bytes:result.bytes});
      publish(ctx, result, `operation:${operation.id}; ${provenance(a.resourceId, a.path, result.sha256)}`); ctx.progress("File replacement complete", { completed: 1, total: 1 }); return result;
      });
    }
    case "repository.test": {
      const a = parseRepositoryTestOperation(operation.args); operationResources(operation, [a.resourceId]);
      if (!a.executionBinding) throw new HarnessError("PRECONDITION_FAILED", "Prepare and approve a new repository test with an exact launch binding");
      return access(ctx, a.resourceId, undefined, true, async cwd => {
        const testPath = await ctx.resolveResource(a.resourceId, a.testFile, false);
        return withRepositoryTestBinding(cwd, testPath, a.testFile, ctx.signal, async (binding, signal) => {
          requireRepositoryTestBinding(a.executionBinding, binding, operation.preconditions.testSha256);
          ctx.assertRepositoryTestTrust?.(operation, binding);
          const result = await runProcess(binding.executable.path, binding.argv, binding.cwd.path, signal, m => ctx.progress(m), REPOSITORY_TEST_FOREGROUND_WAIT_MS, {}, 256 * 1024, undefined, ctx.foregroundProcessTimeout);
          publish(ctx, result, `operation:${operation.id}; resource:${a.resourceId}; node --test -- ${a.testFile}; test sha256:${binding.test.sha256}`); return result;
        });
      });
    }
    case "database.transaction":
    case "database.migration": {
      const a = parse("database_prepare", operation.args); operationResources(operation, [a.resourceId]); validateStatements(a);
      if (operation.kind !== `database.${a.mode}` || !/^[a-f0-9]{64}$/.test(operation.preconditions.resourceVersion ?? "")) throw new HarnessError("INVALID_OPERATION", "Invalid database operation or version");
      const result = await access(ctx, a.resourceId, a.path, true, path => databaseJob({ mode: "execute", path, statements: a.statements, expectedVersion: operation.preconditions.resourceVersion }, ctx));
      ctx.progress("Database transaction committed", { completed: a.statements.length, total: a.statements.length, changes: result.changes ?? 0 });
      publish(ctx, result, `operation:${operation.id}; ${provenance(a.resourceId, a.path, result.resourceVersion)}`); return result;
    }
    case "pdf.export": {
      const a = parse("pdf_prepare", operation.args); operationResources(operation, pdfResources(a));
      if (operation.preconditions.output !== "absent") throw new HarnessError("INVALID_OPERATION", "PDF exports require an absent destination");
      const source = await readResource(ctx, a.resourceId, a.path, 32 * 1024 * 1024);
      if (source.sha256 !== operation.preconditions.sha256) throw new HarnessError("PRECONDITION_FAILED", "PDF hash changed since preparation");
      const marks = await signatureImages(ctx, a, operation.preconditions);
      return access(ctx, a.exportResourceId, a.outputPath, true, async output => {
      const bytes = await renderPdf(source.bytes, a, marks.images, ctx.signal); active(ctx);
      if (sha256Hex(bytes) !== operation.preconditions.outputSha256) throw new HarnessError("PRECONDITION_FAILED", "Rendered PDF differs from prepared export hash");
      const file = await open(output, "wx");
      try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
      const result = { resourceId: a.exportResourceId, path: a.outputPath, sha256: sha256Hex(bytes), bytes: bytes.length, fieldsFilled: Object.keys(a.fields ?? {}).length, signaturesPlaced: a.signatures?.length ?? 0 };
      publish(ctx, result, `operation:${operation.id}; source ${provenance(a.resourceId, a.path, source.sha256)}; exported ${provenance(a.exportResourceId, a.outputPath, result.sha256)}`); ctx.progress("PDF exported locally", { completed: 1, total: 1 }); return result;
      });
    }
    case "image.save": {
      const a = parse("image_save_prepare", operation.args); operationResources(operation, [a.resourceId, a.projectResourceId]);
      const source = await readResource(ctx, a.resourceId, undefined, 21 * 1024 * 1024);
      if (source.sha256 !== operation.preconditions.sha256) throw new HarnessError("PRECONDITION_FAILED", "Image changed since preparation");
      const detected = validateImageBytes(source.bytes);
      const rel = validateImageSavePath(a.resolvedPath ?? a.path, detected.format);
      const mode = operation.preconditions.outputSha256 ? "overwrite" : "fail";
      if (mode === "fail" && operation.preconditions.output !== "absent") throw new HarnessError("INVALID_OPERATION", "Image saves require an absent destination or a pinned overwrite hash");
      return access(ctx, a.projectResourceId, rel, true, async filename => {
        const written = await writeImageFile(filename, source.bytes, { mode, expectedSha256: operation.preconditions.outputSha256, signal: ctx.signal });
        const result = { resourceId: a.resourceId, projectResourceId: a.projectResourceId, path: rel, sha256: written.sha256, bytes: written.bytes };
        ctx.completedWrite?.({ path: filename, sha256: written.sha256, bytes: written.bytes });
        publish(ctx, result, `operation:${operation.id}; saved ${provenance(a.resourceId, undefined, source.sha256)} -> ${provenance(a.projectResourceId, rel, written.sha256)}`); ctx.progress("Image saved", { completed: 1, total: 1 }); return result;
      });
    }
    case "code-intelligence.rename.apply": {
      const args = z.strictObject({
        plan: renamePlanV1Schema,
        workspaceIdentity: z.string().min(1).max(512),
        exactApprovalId: z.string().min(1).max(256),
        grantedRoots: z.array(z.string().min(1).max(4096)).min(1).max(32),
      }).parse(operation.args);
      if (args.plan.exactApprovalId !== args.exactApprovalId || args.plan.workspaceIdentity !== args.workspaceIdentity)
        throw new HarnessError("PRECONDITION_FAILED", "The approved rename plan does not match its exact approval binding");
      if (!ctx.harnessDataDir) throw new HarnessError("CAPABILITY_UNAVAILABLE", "Rename recovery storage is unavailable");
      // The normal operation admission is the authorization. `exactApprovalId`
      // is the immutable approval-binding token embedded in both the reviewed
      // plan and these approved operation arguments; it is not caller-supplied
      // at execution time.
      const intelligence = new CodeIntelligence(() => { throw new HarnessError("UNSUPPORTED", "Rename apply does not launch a language server"); });
      try {
        const result = await intelligence.applyRename({
          plan: args.plan, approvalId: args.exactApprovalId, journalRoot: ctx.harnessDataDir,
          grantedRoots: args.grantedRoots, signal: ctx.signal,
        });
        if (result.state === 'PARTIAL_RECOVERY_REQUIRED')
          throw new HarnessError('OPERATION_FAILED', 'The rename stopped with per-file recovery required; inspect the retained journal before retrying.', result);
        return result;
      } finally { await intelligence.dispose(); }
    }
    default: throw new HarnessError("UNKNOWN_OPERATION", `Unknown domain operation ${operation.kind}`);
  }
}
export interface Reconciliation { status: "succeeded" | "failed" | "cancelled" | "unknown"; basis: "postcondition" | "recorded-result" | "unresolved"; result?: unknown; message: string }
/** Observe interrupted effects only; never writes, approves, reruns or prepares a retry. */
export async function reconcileDomainOperation(operation: Operation, ctx: DomainContext): Promise<Reconciliation> {
  active(ctx);
  if (operation.threadId !== ctx.threadId) throw new HarnessError("INVALID_OPERATION", "Operation belongs to another thread");
  const unknown = (message: string, result?: unknown): Reconciliation => ({ status: "unknown", basis: "unresolved", message, ...(result === undefined ? {} : { result }) });
  try { switch (operation.kind) {
    case "file.replace": {
      const a = parseFileReplaceWriteArgs(operation.args); operationResources(operation, [a.resourceId]);
      const current = await readResource(ctx, a.resourceId, a.path);
      const outputSha256 = typeof operation.preconditions.outputSha256 === 'string' ? operation.preconditions.outputSha256 : 'content' in a ? sha256Hex(a.content) : null;
      if (outputSha256 && current.sha256 === outputSha256) return { status: "succeeded", basis: "postcondition", result: { sha256: current.sha256, bytes: current.bytes.length }, message: "Current file matches the prepared replacement. This establishes the current postcondition, not which actor wrote it." };
      return unknown(current.sha256 === operation.preconditions.sha256 ? "File matches its before hash; execution history remains unknown. No automatic retry." : "File matches neither before nor after hash; preserve concurrent edits. No automatic retry.", { sha256: current.sha256 });
    }
    case "pdf.export": {
      const a = parse("pdf_prepare", operation.args); operationResources(operation, pdfResources(a));
      try {
        const exported = await readResource(ctx, a.exportResourceId, a.outputPath, 32 * 1024 * 1024);
        if (exported.sha256 === operation.preconditions.outputSha256) return { status: "succeeded", basis: "postcondition", result: { sha256: exported.sha256, resourceId: a.exportResourceId, path: a.outputPath }, message: "Export bytes match the prepared output hash; the original PDF was not changed by this operation." };
        return unknown("Export exists but its hash differs from the prepared output. Never overwrite it.", { sha256: exported.sha256 });
      } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return unknown("Export is absent; execution history remains unknown. No automatic retry."); throw error; }
    }
    case "image.save": {
      const a = parse("image_save_prepare", operation.args); operationResources(operation, [a.resourceId, a.projectResourceId]);
      const resolved = a.resolvedPath ?? a.path;
      try {
        const saved = await readResource(ctx, a.projectResourceId, resolved, 21 * 1024 * 1024);
        if (saved.sha256 === operation.preconditions.sha256) return { status: "succeeded", basis: "postcondition", result: { sha256: saved.sha256, path: resolved, projectResourceId: a.projectResourceId }, message: "Saved bytes match the prepared image hash; the source attachment was not changed by this operation." };
        return unknown("Save target exists but its hash differs from the prepared image. Never overwrite it.", { sha256: saved.sha256 });
      } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return unknown("Save target is absent; execution history remains unknown. No automatic retry."); throw error; }
    }
    case "database.transaction":
    case "database.migration": {
      const a = parse("database_prepare", operation.args); operationResources(operation, [a.resourceId]);
      const current = await access(ctx, a.resourceId, a.path, false, path => databaseJob({ mode: "inspect", path }, ctx));
      const recorded = operation.result as { resourceVersion?: unknown; changes?: unknown } | undefined;
      if (typeof recorded?.resourceVersion === "string" && recorded.resourceVersion === current.resourceVersion) return { status: "succeeded", basis: "recorded-result", result: { ...recorded, integrity: current.integrity }, message: "Database integrity is valid and bytes match the recorded committed result version." };
      return unknown(current.resourceVersion === operation.preconditions.resourceVersion ? "Database still matches its before version; execution history remains unknown." : "Database version changed but no matching committed after version was recorded. Outcome remains unknown; inspect before taking a new action.", { resourceVersion: current.resourceVersion, integrity: current.integrity });
    }
    case "repository.test": {
      const a = parseRepositoryTestOperation(operation.args); operationResources(operation, [a.resourceId]);
      await readResource(ctx, a.resourceId, a.testFile);
      const result = operation.result as { exitCode?: unknown; cancelled?: boolean; timedOut?: boolean; signal?: unknown } | undefined;
      if (result && (typeof result.exitCode === "number" || result.cancelled || result.signal)) return { status: result.cancelled ? "cancelled" : result.exitCode === 0 && !result.timedOut ? "succeeded" : "failed", basis: "recorded-result", result, message: "Recovered recorded process termination evidence. The test was not rerun." };
      return unknown("No persisted process exit evidence exists. File state cannot establish a past test outcome; no automatic rerun.");
    }
    default: return unknown(`No read-only reconciliation is defined for ${operation.kind}`);
  } } catch (error) {
    const code = error instanceof HarnessError ? error.code : (error as NodeJS.ErrnoException).code;
    if (["ENOENT", "INVALID_RESOURCE", "CAPABILITY_DENIED", "DATABASE_ERROR", "DATABASE_TIMEOUT"].includes(code ?? "")) return unknown(`Resource observation is unavailable: ${error instanceof Error ? error.message : String(error)}. Outcome remains unknown; no automatic retry.`);
    throw error;
  }
}
