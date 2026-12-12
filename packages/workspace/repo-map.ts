import { createHash } from 'node:crypto';

// Self-contained by contract: the packaging test relocates this module alone,
// so digests are computed inline rather than imported from core/hash.
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
import ts from 'typescript';

export type RepoMappedFile = { path: string; mode: 'PARSED' | 'FILE_LIST_ONLY'; imports: string[]; exports: { name: string; line: number }[] };
export const REPO_MAP_PARSER = 'typescript@' + ts.version;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const ignored = /^(?:\.git|node_modules|\.env(?:\..*)?|.*\.(?:pem|key|pfx|p12)|\.harness.*|\.claude|\.codex|\.pi|\.hermes|secrets?|credentials?)$/i;
const supported = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
export const repoMapPrivateSegment = (part: string) => ignored.test(part);
export const repoMapLanguageSupported = (path: string) => supported.test(path);
export const repoMapPathAllowed = (path: string) => path.length <= 1024 && !/[\\:\u0000]/.test(path) &&
  path.split('/').every(part => part && part !== '.' && part !== '..' && !ignored.test(part));

type SourceSpan = { start: number; end: number; startLine: number; endLine: number };

function mapFile(entry: RepoMappedFile, source: string, observeExport?: (name: string, span: SourceSpan | null) => void): RepoMappedFile {
  if (Buffer.byteLength(source) > 256 * 1024) return entry;
  const { path } = entry;
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  if ((tree as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics?.length) return entry;
  entry.mode = 'PARSED';
  const edges = new Set<string>();
  const exported = (name: string, node: ts.Node, span: ts.Node | null) => {
    entry.exports.push({ name, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1 });
    observeExport?.(name, span && { start: span.getStart(tree), end: span.getEnd(),
      startLine: tree.getLineAndCharacterOfPosition(span.getStart(tree)).line + 1,
      endLine: tree.getLineAndCharacterOfPosition(span.getEnd() - 1).line + 1 });
  };
  const boundNames = (name: ts.BindingName): ts.Identifier[] => ts.isIdentifier(name) ? [name] : name.elements.flatMap(element => ts.isBindingElement(element) ? boundNames(element.name) : []);
  for (const statement of tree.statements) {
    if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)) edges.add(statement.moduleSpecifier.text);
    if (ts.isImportEqualsDeclaration(statement) && ts.isExternalModuleReference(statement.moduleReference) && statement.moduleReference.expression && ts.isStringLiteral(statement.moduleReference.expression)) edges.add(statement.moduleReference.expression.text);
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) for (const element of statement.exportClause.elements) exported(element.name.text, element.name, null);
      else if (statement.exportClause && ts.isNamespaceExport(statement.exportClause)) exported(statement.exportClause.name.text, statement.exportClause.name, null);
      continue;
    }
    if (ts.isExportAssignment(statement)) { exported(statement.isExportEquals ? 'export=' : 'default', statement, statement); continue; }
    const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
    if (!modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const defaultExport = modifiers.find(mod => mod.kind === ts.SyntaxKind.DefaultKeyword);
    if (defaultExport) { exported('default', defaultExport, statement); continue; }
    if (ts.isVariableStatement(statement)) {
      const { declarations } = statement.declarationList;
      for (const declaration of declarations) {
        for (const name of boundNames(declaration.name)) exported(name.text, name, declarations.length === 1 ? statement : declaration);
      }
      continue;
    }
    const name = ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement)
      || ts.isTypeAliasDeclaration(statement) || ts.isEnumDeclaration(statement) || ts.isModuleDeclaration(statement)
      || ts.isImportEqualsDeclaration(statement) ? statement.name : undefined;
    if (name && (ts.isIdentifier(name) || ts.isStringLiteral(name))) exported(name.text, name, statement);
  }
  // TypeScript import types are declared module dependencies even when
  // nested in another type. A runtime import() call is a different node.
  const pending: ts.Node[] = [tree];
  while (pending.length) {
    const node = pending.pop()!;
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal))
      edges.add(node.argument.literal.text);
    ts.forEachChild(node, child => { pending.push(child); });
  }
  entry.imports = [...edges].sort(compare);
  entry.exports.sort((a, b) => compare(a.name, b.name) || a.line - b.line);
  return entry;
}

/** No filesystem crawl or inferred call graph. The host supplies admitted file identities and source bytes. */
export function buildRepoMap(grantedPaths: readonly string[], readAdmitted: (path: string) => string) {
  const ordered = [...new Set(grantedPaths.filter(repoMapPathAllowed))].sort(compare);
  const files = ordered.slice(0, 128).map(path => {
    const entry: RepoMappedFile = { path, mode: 'FILE_LIST_ONLY', imports: [], exports: [] };
    return supported.test(path) ? mapFile(entry, readAdmitted(path)) : entry;
  });
  return { files, omittedFiles: Math.max(0, ordered.length - files.length) };
}

/** Deterministic ranking over an existing map: explicit requested-path match first, then referenced-symbol
 * count descending, then normalized path and first matching symbol ascending. Never mutates the map. */
export function rankRepoMap<T extends RepoMappedFile>(map: { files: readonly T[] }, request: { paths?: readonly string[]; symbols?: readonly string[] }) {
  const paths = new Set((request.paths ?? []).filter(path => typeof path === 'string' && repoMapPathAllowed(path)));
  const symbols = [...new Set((request.symbols ?? []).filter(symbol => typeof symbol === 'string' && symbol.length > 0))].sort(compare);
  const ranked = map.files.map(file => {
    const matched = symbols.filter(symbol => file.exports.some(entry => entry.name === symbol));
    return { ...file, imports: [...file.imports], exports: file.exports.map(entry => ({ ...entry })),
      requestedPath: paths.has(file.path), referencedSymbols: matched.length, matchedSymbols: matched };
  });
  ranked.sort((a, b) => Number(b.requestedPath) - Number(a.requestedPath) || b.referencedSymbols - a.referencedSymbols ||
    compare(a.path, b.path) || compare(a.matchedSymbols[0] ?? '', b.matchedSymbols[0] ?? ''));
  return { files: ranked };
}

type RepoMapSource = { readonly path: string; readonly sourceRevision: string; readonly sha256: string };
type RepoMapSelection =
  | { readonly kind: 'lines'; readonly startLine: number; readonly endLine: number }
  | { readonly kind: 'symbol'; readonly name: string };
const sha256 = /^[a-f0-9]{64}$/;
const MAX_SNIPPET_SOURCE_BYTES = 64 * 1024;

function lineSpan(source: string, { startLine, endLine }: Extract<RepoMapSelection, { kind: 'lines' }>): SourceSpan | null {
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) return null;
  let line = 1, lineStart = 0, start = 0;
  // Match TypeScript's line breaks without parsing source for an explicit range.
  for (const delimiter of source.matchAll(/\r\n|[\r\n\u2028\u2029]/g)) {
    if (line === endLine) return { start, end: delimiter.index, startLine, endLine };
    lineStart = delimiter.index + delimiter[0].length;
    if (++line === startLine) start = lineStart;
  }
  // A final terminator closes the preceding line, without adding a source line.
  return line === endLine && lineStart < source.length ? { start, end: source.length, startLine, endLine } : null;
}

function symbolSpan(path: string, source: string, name: string): SourceSpan | null {
  if (!repoMapLanguageSupported(path) || !name || name.length > 1024) return null;
  const matches: (SourceSpan | null)[] = [];
  mapFile({ path, mode: 'FILE_LIST_ONLY', imports: [], exports: [] }, source, (exported, span) => {
    if (exported === name) matches.push(span);
  });
  return matches.length === 1 ? matches[0] : null;
}

/** Select from exact bytes a host has independently reauthorized and read
 * under current resource custody. The expected locator does not grant access.
 * Byte offsets identify the recoverable slice in the original source. */
export function readRepoMapSnippet(expected: RepoMapSource, current: (RepoMapSource & { readonly bytes: Uint8Array }) | null,
  selection: RepoMapSelection, signal?: AbortSignal) {
  if (signal?.aborted || !current || !repoMapPathAllowed(expected.path) || !sha256.test(expected.sourceRevision)
    || !sha256.test(expected.sha256) || current.path !== expected.path || current.sourceRevision !== expected.sourceRevision
    || current.sha256 !== expected.sha256 || current.bytes.byteLength > MAX_SNIPPET_SOURCE_BYTES) return null;

  const bytes = Buffer.from(current.bytes);
  if (hash(bytes) !== current.sha256) return null;
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return null; }
  if (source.includes('\0')) return null;

  const span = selection.kind === 'lines' ? lineSpan(source, selection)
    : selection.kind === 'symbol' ? symbolSpan(expected.path, source, selection.name) : null;
  if (!span) return null;
  const text = source.slice(span.start, span.end);
  const startByte = Buffer.byteLength(source.slice(0, span.start));
  const utf8Bytes = Buffer.byteLength(text);
  return { path: expected.path, sourceRevision: expected.sourceRevision, sha256: expected.sha256,
    startLine: span.startLine, endLine: span.endLine, startByte, endByte: startByte + utf8Bytes, text, utf8Bytes, digest: hash(text) };
}
