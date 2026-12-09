import {sha256Hex as hash} from './hash.ts';
import {HarnessError} from '../contracts/index.ts';
import {WORKBENCH_LIMITS, selectedSourceV1Schema, type SelectedSourceV1, type SourceDescriptorV1, type SourceLocatorV1} from '../contracts/source-selection.ts';

export function stale(): never {throw new HarnessError('STALE_SOURCE', 'The source changed. Refresh it or explicitly keep the captured version.', {sendAccepted: false});}
function invalidRange(): never {throw new HarnessError('INVALID_SOURCE_RANGE', 'The selected source range is not valid.');}
export const locatorOf = (source: SelectedSourceV1): SourceLocatorV1 => {
  if (source.kind === 'MESSAGE') return {kind: source.kind, sourceId: source.sourceId};
  if (source.kind === 'FILE_RANGE') return {kind: source.kind, sourceId: source.sourceId, ...(source.path ? {path: source.path} : {})};
  if (source.kind === 'DIFF_HUNK') return {kind: source.kind, sourceId: source.sourceId, path: source.path, comparison: source.comparison};
  return {kind: source.kind, sourceId: source.sourceId, binding: source.binding};
};
export function jsonPointer(value: unknown, pointer: string): unknown {
  for (const encoded of pointer === '' ? [] : pointer.slice(1).split('/')) {
    const key = encoded.replace(/~1/g, '/').replace(/~0/g, '~');
    if(Array.isArray(value)&&(!/^(0|[1-9]\d*)$/.test(key)||!Number.isSafeInteger(Number(key))||Number(key)>=value.length))invalidRange();
    if (['__proto__', 'prototype', 'constructor'].includes(key) || value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) invalidRange();
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
export function sourceText(bytes: Buffer): string {
  if (bytes.length > WORKBENCH_LIMITS.maxSourceBytes) throw new HarnessError('RESOURCE_LIMIT', 'The source exceeds the bounded read limit.');
  const text = bytes.toString('utf8');
  if (bytes.includes(0) || !Buffer.from(text, 'utf8').equals(bytes)) throw new HarnessError('SOURCE_UNSUPPORTED', 'Select an ordinary UTF-8 text source.');
  return text;
}
export function preview(text: string): string {
  let value = '', bytes = 0;
  for (const part of text) {const size = Buffer.byteLength(part); if (bytes + size > WORKBENCH_LIMITS.maxPreviewBytes) break; value += part; bytes += size;}
  return value;
}
export function selectText(source: SelectedSourceV1, text: string): string {
  let selected: string;
  if (source.kind === 'MESSAGE') {
    const {start, end, selectedTextDigest} = source.range;
    const split = (offset: number) => offset > 0 && offset < text.length && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]);
    if (end > text.length || split(start) || split(end)) invalidRange();
    selected = text.slice(start, end);
    if (hash(selected) !== selectedTextDigest) stale();
  } else if (source.kind === 'ARTIFACT_REGION') selected = JSON.stringify(jsonPointer(JSON.parse(text), source.range.pointer));
  else {
    const lines = text.split('\n'); if (lines.at(-1) === '') lines.pop();
    const {startLine, endLine} = source.range;
    if (endLine > lines.length) invalidRange();
    if (source.kind === 'DIFF_HUNK') {
      if (!/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(lines[startLine - 1])) invalidRange();
      const next = lines.findIndex((line, index) => index >= startLine && /^@@ /.test(line));
      if (endLine !== (next < 0 ? lines.length : next)) invalidRange();
    }
    selected = lines.slice(startLine - 1, endLine).join('\n');
  }
  if (!selected || Buffer.byteLength(selected) > WORKBENCH_LIMITS.maxSelectedBytes) throw new HarnessError('RESOURCE_LIMIT', 'Select a nonempty source range within the context budget.');
  return selected;
}

/** Deterministic validation after an owning read service has resolved bytes.
 * This has no filesystem authority and never replaces the native read guard. */
export function validateSourceSelection(raw: unknown, observed: Pick<SourceDescriptorV1, 'text' | 'sourceRevision' | 'contentDigest'>): string {
  const source = selectedSourceV1Schema.parse(raw);
  if (source.sourceRevision !== observed.sourceRevision || source.contentDigest !== observed.contentDigest || hash(observed.text) !== source.contentDigest) stale();
  return selectText(source, observed.text);
}
