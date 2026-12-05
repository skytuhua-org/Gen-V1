import { createHash } from 'node:crypto';
import type { ToolResultHandleV1 } from '../contracts/request-context.ts';
import { RESULT_CAP_BYTES, type EncodedContextResult } from './context-results.ts';

type Page = { offset: number; limit: number };
type Lines = { start: number; count: number };
type Selection =
  | { kind: 'terminal' | 'unknown' }
  | { kind: 'code'; lines: Lines; symbol?: string }
  | { kind: 'git'; hunk?: number; lines?: Lines }
  | { kind: 'database'; fields?: readonly string[]; page?: Page }
  | { kind: 'json' | 'ui'; pointer?: string; fields?: readonly string[]; page?: Page }
  | { kind: 'pdf'; page?: Page; lines?: Lines; fields?: readonly string[] };

type ResultReference = Pick<ToolResultHandleV1, 'handle' | 'sourceInvocationId' | 'digest' | 'bytes' | 'mediaType'>;

/** A host-admitted, immutable snapshot. A supplied reference must already be
 * authorized by custody; projection cannot mint or validate access grants. */
export interface ToolResultProjectionInput {
  encoded: Readonly<EncodedContextResult>;
  revision: string | number | null;
  expectedRevision?: string | number | null;
  reference: Readonly<ResultReference> | null;
  selection: Selection;
  /** Limits JSON-serialized modelValue bytes, independent of provider framing. */
  maxBytes: number;
}

export interface ToolResultProjection {
  status: 'FULL' | 'FOCUSED' | 'CANONICAL_FALLBACK' | 'FULL_RESULT_UNAVAILABLE' | 'STALE_SOURCE';
  modelValue: unknown;
  utf8Bytes: number;
  tokens: null;
}

type RecordData = Record<string, unknown>;
type ProcessStream = 'stderr' | 'stdout';
type PageUnit = 'rows' | 'schema' | 'items' | 'pages';
type Omission = {
  rawBytes: number | null;
  /** Omission from captured stream strings, independent of canonical JSON bytes. */
  outputBytes?: Partial<Record<ProcessStream, number>>;
  fields?: number;
  items?: {
    unit: PageUnit;
    available: number;
    included: number;
    omitted: number;
    offset: number;
    nextOffset: number | null;
  };
};

const protectedKeys = ['id', 'revision', 'sourceId', 'sourceRef', 'resourceVersion', 'provenance',
  'status', 'error', 'errors', 'approval', 'approvalRequired', 'approved', 'operationId', 'requestId', 'inputIds'];
const processKeys = ['status', 'exitCode', 'signal', 'cancelled', 'timedOut', 'truncated', 'transferWorkId', 'counts'];
const uiKeys = ['artifactId', 'surfaceId', 'presentationRevision', 'stateId', 'dataId', 'dataRefs', 'bindings', 'currentRevision', 'textError'];
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
// Match the canonical vault's persisted handle format.
const handleShape = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
// Respect the existing SQLite snapshot row limit even for generic array views.
const MAX_PAGE_ITEMS = 500;
const byteLength = (value: string) => Buffer.byteLength(value, 'utf8');
const record = (value: unknown): RecordData | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordData : undefined;
const positiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0;

function empty(status: 'FULL_RESULT_UNAVAILABLE' | 'STALE_SOURCE' = 'FULL_RESULT_UNAVAILABLE'): ToolResultProjection {
  return { status, modelValue: undefined, utf8Bytes: 0, tokens: null };
}

function pick(value: RecordData, keys: readonly string[]): RecordData {
  return Object.fromEntries(keys.filter(key => !forbidden.has(key) && Object.hasOwn(value, key)).map(key => [key, value[key]]));
}

function fitting(status: ToolResultProjection['status'], modelValue: unknown, maxBytes: number): ToolResultProjection | undefined {
  const utf8Bytes = byteLength(JSON.stringify(modelValue));
  return utf8Bytes <= maxBytes ? { status, modelValue, utf8Bytes, tokens: null } : undefined;
}

function snapshotData(value: unknown): { item: unknown; identity: RecordData } {
  const metadata = record(value);
  if (metadata && typeof metadata.id === 'string' && Number.isSafeInteger(metadata.revision)
    && typeof metadata.provenance === 'string' && Object.hasOwn(metadata, 'value')) {
    return { item: metadata.value, identity: pick(metadata, ['id', 'revision', 'provenance']) };
  }
  return { item: value, identity: {} };
}

function pointerValue(root: unknown, pointer: string): unknown {
  if (pointer === '') return root;
  if (!pointer.startsWith('/') || /~(?![01])/.test(pointer)) return undefined;
  let current = root;
  for (const token of pointer.slice(1).split('/')) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (forbidden.has(key) || current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) return undefined;
    if (Array.isArray(current) && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= current.length)) return undefined;
    current = (current as RecordData)[key];
  }
  return current;
}

type TextSpan = { start: number; end: number; lineStart: number };

function nextLine(text: string, start: number): number {
  const newline = text.indexOf('\n', start);
  return newline === -1 ? text.length : newline + 1;
}

function countLines(text: string, start: number, count: number): number {
  let position = start;
  for (let line = 0; line < count && position < text.length; line++) position = nextLine(text, position);
  return position;
}

function lineSpan(text: string, lines: Lines): TextSpan | undefined {
  if (!positiveInteger(lines.start) || !positiveInteger(lines.count)) return undefined;
  const start = countLines(text, 0, lines.start - 1);
  if (start === text.length && lines.start > 1) return undefined;
  return { start, end: countLines(text, start, lines.count), lineStart: lines.start };
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let next = text.indexOf('\n'); next !== -1 && next < offset; next = text.indexOf('\n', next + 1)) line++;
  return line;
}

function failureSpan(text: string): TextSpan | undefined {
  const failure = /^(?:[ \t]*)(?:not ok\b|FAIL(?:ED)?\b|[\w.]*Error:|AssertionError\b|fatal:)/m.exec(text);
  if (!failure) return undefined;
  return { start: failure.index, end: countLines(text, failure.index, 8), lineStart: lineAt(text, failure.index) };
}

function gitHunkSpan(text: string, requestedHunk: number): TextSpan | undefined {
  if (!positiveInteger(requestedHunk)) return undefined;
  const header = /^(?:@@ -\d+.* @@|diff --git )/gm;
  let hunk = 0;
  for (let match = header.exec(text); match; match = header.exec(text)) {
    if (!match[0].startsWith('@@') || ++hunk !== requestedHunk) continue;
    const start = match.index;
    return { start, end: header.exec(text)?.index ?? text.length, lineStart: lineAt(text, start) };
  }
  return undefined;
}

type EmitProjection = (data: RecordData, omission: Omission) => ToolResultProjection | undefined;

function fittingPrefix<T>(text: string, span: TextSpan, maxBytes: number, attempt: (selected: string) => T | undefined): T | undefined {
  if (span.end === span.start) return attempt('');
  let low = 1, high = Math.min(span.end - span.start, maxBytes);
  let best: T | undefined;
  // Search the largest prefix of the selected text that fits the actual JSON
  // envelope, including escaped characters, references and omission metadata.
  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    let end = span.start + length;
    const before = text.charCodeAt(end - 1), after = text.charCodeAt(end);
    if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end--;
    const selected = text.slice(span.start, end);
    const result = attempt(selected);
    if (result !== undefined) { if (selected.length) best = result; low = length + 1; }
    else high = length - 1;
  }
  return best;
}

function focusText(text: string, span: TextSpan, stream: string, metadata: RecordData, emit: EmitProjection,
  options: { maxBytes: number; exactRaw: boolean; outputBytes?: Omission['outputBytes'] }): ToolResultProjection | undefined {
  const startByte = options.exactRaw ? byteLength(text.slice(0, span.start)) : null;
  const totalBytes = options.exactRaw ? byteLength(text) : null;
  const streamBytes = stream === 'stdout' || stream === 'stderr' ? options.outputBytes?.[stream] : undefined;
  return fittingPrefix(text, span, options.maxBytes, selected => {
    const selectedBytes = byteLength(selected);
    const output = { stream, text: selected, lineStart: span.lineStart, startByte,
      endByte: startByte === null ? null : startByte + selectedBytes };
    const omission: Omission = { rawBytes: totalBytes === null ? null : totalBytes - selectedBytes };
    if (streamBytes !== undefined) omission.outputBytes = { ...options.outputBytes, [stream]: streamBytes - selectedBytes };
    return emit({ ...metadata, output }, omission);
  });
}

type SelectedItem = { value: unknown; omittedFields: number };

function paging(items: readonly unknown[], page: Page | undefined, unit: PageUnit, property: string,
  metadata: RecordData, project: (item: unknown, fits: (item: SelectedItem) => boolean) => SelectedItem | undefined,
  emit: EmitProjection): ToolResultProjection | undefined {
  const { offset, limit } = page ?? { offset: 0, limit: 30 };
  if (!Number.isSafeInteger(offset) || offset < 0 || !positiveInteger(limit)) return undefined;
  const pageLimit = Math.min(limit, MAX_PAGE_ITEMS);
  const selected: unknown[] = [];
  let fields = 0;
  function candidate(values: unknown[], omittedFields: number): ToolResultProjection | undefined {
    const next = offset + values.length;
    return emit({ ...metadata, [property]: values }, { rawBytes: null, fields: omittedFields,
      items: { unit, available: items.length, included: values.length, omitted: items.length - values.length,
        offset, nextOffset: next < items.length ? next : null } });
  }
  let fitted = candidate([], 0);
  for (let index = offset; index < items.length && index - offset < pageLimit; index++) {
    const add = (row: SelectedItem) => candidate([...selected, row.value], fields + row.omittedFields);
    const next = project(items[index], row => add(row) !== undefined);
    if (!next) break;
    const attempt = add(next);
    if (!attempt) break;
    selected.push(next.value);
    fields += next.omittedFields;
    fitted = attempt;
  }
  // A zero-width "page" with a next pointer at its own offset cannot progress.
  return offset < items.length && !selected.length ? undefined : fitted;
}

function selectItem(item: unknown, fields?: readonly string[]) {
  if (!fields) return { value: item, omittedFields: 0 };
  const object = record(item);
  if (!object) return undefined;
  const value = pick(object, [...protectedKeys, ...fields]);
  return { value, omittedFields: Object.keys(object).length - Object.keys(value).length };
}

function processFailed(process: RecordData) {
  return process.status === 'failed' || process.status === 'cancelled' || process.cancelled === true || process.timedOut === true
    || (typeof process.exitCode === 'number' && process.exitCode !== 0);
}

function processOutputBytes(process: RecordData) {
  const sizes: Partial<Record<ProcessStream, number>> = {};
  for (const stream of ['stderr', 'stdout'] as const) {
    const text = process[stream];
    if (typeof text === 'string') sizes[stream] = byteLength(text);
  }
  return sizes;
}

function terminalText(value: unknown) {
  if (typeof value === 'string') return { stream: 'text', text: value, span: failureSpan(value) ?? lineSpan(value, { start: 1, count: 8 })! };
  const object = record(value);
  if (!object) return undefined;
  const succeeded = object.exitCode === 0 && !processFailed(object);
  const streams = (['stderr', 'stdout'] as const).flatMap(stream => {
    const text = object[stream];
    return typeof text === 'string' && text.length ? [{ stream, text, failure: succeeded ? undefined : failureSpan(text) }] : [];
  });
  const preferred = succeeded ? streams.find(({ stream }) => stream === 'stdout') : streams.find(({ failure }) => failure !== undefined);
  const chosen = preferred ?? streams[0];
  return chosen && { ...chosen, span: chosen.failure ?? lineSpan(chosen.text, { start: 1, count: 8 })! };
}

function schemaItem(item: unknown, fits: (item: SelectedItem) => boolean): SelectedItem | undefined {
  const definition = record(item);
  if (!definition || typeof definition.name !== 'string' || typeof definition.type !== 'string'
    || typeof definition.tableName !== 'string') return undefined;
  const identity = ['type', 'name', 'tableName'];
  const full = selectItem(definition, [...identity, 'sql'])!;
  return fits(full) ? full : selectItem(definition, identity);
}

function selectPdfFields(forms: readonly unknown[], requested: readonly string[] | undefined, byteBudget: number) {
  const names = requested && new Set(requested);
  const selected: { value: RecordData; form: RecordData; bytes: number }[] = [];
  let remaining = byteBudget;
  let matched = 0, omittedFormFieldDetails = 0;
  for (const entry of forms) {
    const form = record(entry);
    if (!form || typeof form.name !== 'string' || (names && !names.has(form.name))) continue;
    matched++;
    const value = pick(form, ['name', 'type', 'readOnly', 'supported']);
    const bytes = byteLength(JSON.stringify(value));
    if (bytes + 1 > remaining) continue;
    selected.push({ value, form, bytes });
    remaining -= bytes + 1;
  }
  // Fit optional values and choices only after retaining all feasible identities.
  for (const entry of selected) {
    for (const key of ['value', 'options']) {
      if (!Object.hasOwn(entry.form, key)) continue;
      const value = { ...entry.value, [key]: entry.form[key] };
      const bytes = byteLength(JSON.stringify(value));
      const extra = bytes - entry.bytes;
      if (extra > remaining) { omittedFormFieldDetails++; continue; }
      remaining -= extra;
      entry.value = value;
      entry.bytes = bytes;
    }
  }
  if (matched && !selected.length) return undefined;
  return { fields: selected.map(({ value }) => value), omittedFormFields: forms.length - selected.length,
    ...(forms.length ? { omittedFormFieldDetails } : {}) };
}

function focus(value: unknown, input: ToolResultProjectionInput, emit: EmitProjection): ToolResultProjection | undefined {
  const { selection, maxBytes } = input;
  const { item, identity } = snapshotData(value);
  const body = record(item);
  const metadata = { ...(body ? pick(body, protectedKeys) : {}), ...identity };
  switch (selection.kind) {
    case 'terminal': {
      const nested = body && record(body.result);
      const process = nested && (typeof nested.stdout === 'string' || typeof nested.stderr === 'string') ? nested : body;
      const processMetadata = process ? pick(process, processKeys) : {};
      if (process && process !== body) { processMetadata.processStatus = processMetadata.status; delete processMetadata.status; }
      const selected = terminalText(process ?? item);
      const details = { exitCode: null, ...metadata, ...processMetadata };
      if (!selected) return body ? emit(details, { rawBytes: null }) : undefined;
      return focusText(selected.text, selected.span, selected.stream, details,
        emit, { maxBytes, exactRaw: typeof value === 'string' && input.encoded.mediaType === 'text/plain',
          ...(process ? { outputBytes: processOutputBytes(process) } : {}) });
    }
    case 'code':
    case 'git': {
      const details = { ...metadata, ...(body ? pick(body, [...processKeys, 'path', 'sha256', 'resourceId']) : {}) };
      const outputBytes = selection.kind === 'git' && body ? processOutputBytes(body) : undefined;
      if (selection.kind === 'git' && body && processFailed(body)) {
        const diagnostic = terminalText(body);
        return diagnostic ? focusText(diagnostic.text, diagnostic.span, diagnostic.stream, details, emit,
          { maxBytes, exactRaw: false, outputBytes }) : emit(details, { rawBytes: null });
      }
      const text = selection.kind === 'git' ? body?.stdout : body?.text;
      if (typeof text !== 'string' || !body) return undefined;
      const span = selection.kind === 'git' && selection.hunk !== undefined ? gitHunkSpan(text, selection.hunk)
        : lineSpan(text, selection.lines ?? { start: 1, count: 20 });
      if (!span) return undefined;
      const coordinates = selection.kind === 'git' ? { hunk: selection.hunk } : { symbol: selection.symbol };
      return focusText(text, span, selection.kind === 'git' ? 'stdout' : 'text',
        { ...details, ...coordinates }, emit, { maxBytes, exactRaw: false, outputBytes });
    }
    case 'database': {
      if (!body || !Array.isArray(body.rows)) return undefined;
      const details = { ...metadata, ...pick(body, ['integrity', 'rowsTruncated', 'journalMode']), totalRows: body.totalRows ?? null };
      // An empty SQLite sample can still carry useful schema. Keep the
      // distinction between an unrequested row total and a checked empty table.
      if ((body.totalRows === null || body.totalRows === 0) && body.rows.length === 0 && Array.isArray(body.schema)) {
        return paging(body.schema, selection.page, 'schema', 'schema', { ...details, rows: body.rows }, schemaItem, emit);
      }
      return paging(body.rows, selection.page, 'rows', 'rows', details, row => selectItem(row, selection.fields), emit);
    }
    case 'pdf': {
      if (!body || !Array.isArray(body.pages)) return undefined;
      const forms = Array.isArray(body.fields) ? body.fields : [];
      // Reserve the larger share of the envelope for page evidence and provenance.
      const fields = selectPdfFields(forms, selection.fields, Math.floor(maxBytes / 3));
      if (!fields) return undefined;
      return paging(body.pages, selection.page, 'pages', 'pages', {
        ...metadata, ...pick(body, ['pageCount', 'limitations', 'sha256', 'title', 'url', 'resourceId']), ...fields,
      }, (page, fits) => {
        const item = record(page);
        if (!item || typeof item.text !== 'string') return undefined;
        const extracted = item.text;
        const span = lineSpan(extracted, selection.lines ?? { start: 1, count: 12 });
        if (!span) return undefined;
        const pageIdentity = pick(item, ['page', 'rotation', 'width', 'height', 'textError']);
        const originalBytes = byteLength(extracted);
        return fittingPrefix(extracted, span, maxBytes, text => {
          const excerpt = { value: { ...pageIdentity, text, lineStart: span.lineStart,
            omittedTextBytes: originalBytes - byteLength(text) }, omittedFields: 0 };
          return fits(excerpt) ? excerpt : undefined;
        });
      }, emit);
    }
    case 'json':
    case 'ui': {
      const selected = pointerValue(item, selection.pointer ?? '');
      const extra = selection.kind === 'ui' && body ? pick(body, uiKeys) : {};
      if (selection.kind === 'ui' && body) {
        for (const key of ['artifact', 'request', 'operation']) {
          const nested = record(body[key]);
          if (nested) extra[key] = pick(nested, [...protectedKeys, ...uiKeys, 'kind', 'title', 'stateId']);
        }
      }
      const details = { ...metadata, ...extra, ...(selection.pointer ? { pointer: selection.pointer } : {}) };
      if (Array.isArray(selected)) return paging(selected, selection.page, 'items', 'items', details, row => selectItem(row, selection.fields), emit);
      const fields = record(selected);
      if (!fields || !selection.fields) return undefined;
      const chosen = pick(fields, [...protectedKeys, ...(selection.kind === 'ui' ? uiKeys : []), ...selection.fields]);
      const data = selection.kind === 'ui' ? { ...chosen, ...details } : { ...details, fields: chosen };
      return emit(data, { rawBytes: null, fields: Object.keys(fields).length - Object.keys(chosen).length });
    }
    case 'unknown': return undefined;
  }
}

export function projectToolResult(input: ToolResultProjectionInput): ToolResultProjection {
  const { encoded, maxBytes, reference, revision, expectedRevision } = input;
  if (expectedRevision !== undefined && expectedRevision !== revision) return empty('STALE_SOURCE');
  if (!positiveInteger(maxBytes)) return empty();

  let value: unknown;
  const boundedBytes = encoded.bytes && encoded.bytes.length <= RESULT_CAP_BYTES ? encoded.bytes : null;
  if (boundedBytes) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(boundedBytes);
      if (encoded.mediaType === 'text/plain') value = text;
      if (encoded.mediaType === 'application/json') value = JSON.parse(text);
      if (value !== undefined && encoded.omittedBytes === 0) {
        const full = fitting('FULL', value, maxBytes);
        if (full) return full;
      }
    } catch { /* Preserve the existing canonical preview/availability below. */ }
  }
  const admitted = reference && handleShape.test(reference.handle) && reference.sourceInvocationId.length > 0 && reference.sourceInvocationId.length <= 512
    && boundedBytes && reference.bytes === boundedBytes.length
    && reference.bytes === encoded.totalBytes && reference.mediaType === encoded.mediaType
    && reference.digest === createHash('sha256').update(boundedBytes).digest('hex');
  const source = admitted ? { handle: reference.handle, invocationId: reference.sourceInvocationId,
    digest: reference.digest, revision, totalBytes: reference.bytes } : null;
  if (source && value !== undefined) {
    const result = focus(value, input, (data, omission) => fitting('FOCUSED', { kind: input.selection.kind, source, data, omission }, maxBytes));
    if (result) return result;
  }
  const status = source ? 'CANONICAL_FALLBACK' : 'FULL_RESULT_UNAVAILABLE';
  const fallback = { status, handle: source?.handle ?? null, source, totalBytes: encoded.totalBytes };
  return fitting(status, { ...fallback, preview: encoded.preview, omittedBytes: encoded.omittedBytes }, maxBytes)
    ?? fitting(status, { ...fallback, preview: '', omittedBytes: encoded.totalBytes }, maxBytes)
    ?? empty();
}
