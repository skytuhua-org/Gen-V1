import { z } from 'zod';
import type { ArtifactRecord, InputRequest, Operation, ResourceGrant, Thread, UserStateRecord, DataRecord } from '../contracts/index.ts';
import { HarnessError } from '../contracts/index.ts';
import type { Store } from '../storage/store.ts';
import { taskMemories } from './task-memory.ts';
import { threadData } from './ui-admission.ts';
import { checkedWorkspaceState, invalidWorkspaceState, storedWorkspaceValue } from './workspace-authority-state.ts';

const jsonBytes = (entry: unknown) => Buffer.byteLength(JSON.stringify(entry));
const highSurrogate = (value: number) => value >= 0xd800 && value <= 0xdbff;
const lowSurrogate = (value: number) => value >= 0xdc00 && value <= 0xdfff;

function clipUtf8Evidence(value: string, maximumBytes: number): string {
  if (jsonBytes(value) - 2 <= maximumBytes) return value;
  let end = 0, bytes = 0;
  for (const character of value) {
    const width = jsonBytes(character) - 2;
    if (bytes + width > maximumBytes - 3) break;
    bytes += width; end += character.length;
  }
  return value.slice(0, end) + '…';
}

function clipUtf16Evidence(value: string, maximumUnits: number): string {
  if (value.length <= maximumUnits) return value;
  let end = maximumUnits;
  if (end > 0 && end < value.length && highSurrogate(value.charCodeAt(end - 1)) && lowSurrogate(value.charCodeAt(end))) end--;
  return value.slice(0, end);
}

function utf16EvidencePage(value: string, requestedOffset: number, requestedLength: number): { text: string; offset: number; end: number } {
  let offset = requestedOffset;
  if (offset > 0 && offset < value.length && lowSurrogate(value.charCodeAt(offset)) && highSurrogate(value.charCodeAt(offset - 1))) offset++;
  let end = Math.min(value.length, offset + requestedLength);
  if (end > offset && end < value.length && highSurrogate(value.charCodeAt(end - 1)) && lowSurrogate(value.charCodeAt(end))) end--;
  return { text: value.slice(offset, end), offset, end };
}

function sourcePage(store: Store, threadId: string, args: Record<string, unknown>) {
  if (typeof args.dataId !== 'string' || args.revision !== undefined && (!Number.isSafeInteger(args.revision) || Number(args.revision) < 1)) throw new HarnessError('INVALID_DATA_REF', 'Choose a same-thread data ID and a valid revision.');
  const data = threadData(store, threadId, args.dataId, args.revision as number | undefined);
  let value: unknown = data.value; const pointer = args.pointer ?? '';
  if (typeof pointer !== 'string' || pointer.length > 2048 || pointer !== '' && !pointer.startsWith('/')) throw new HarnessError('INVALID_DATA_REF', 'Pointers are relative to data.value.');
  if (pointer) for (const token of pointer.slice(1).split('/')) {
    if (/~(?![01])/.test(token)) throw new HarnessError('INVALID_DATA_REF', 'This data path has invalid JSON Pointer escaping.');
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(value) && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length))
      throw new HarnessError('INVALID_DATA_REF', 'This data path is unavailable.');
    if (['__proto__', 'prototype', 'constructor'].includes(key) || !value || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new HarnessError('INVALID_DATA_REF', 'This data path is unavailable.');
    value = (value as Record<string, unknown>)[key];
  }
  const offset = args.offset ?? 0, limit = args.limit ?? (typeof value === 'string' ? 2000 : 30), maximum = typeof value === 'string' ? 4000 : 100;
  if (!Number.isSafeInteger(offset) || Number(offset) < 0 || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > maximum) throw new HarnessError('INVALID_INPUT', `Use a nonnegative offset and a limit of 1–${maximum}.`);
  const meta: { id: string; revision: number; provenance: string; pointer?: string } = { id: data.id, revision: data.revision, provenance: '', pointer };
  // Reserve enough space for paging metadata and at least a short value.
  // Large escaped pointer strings need not be echoed to page the same source.
  if (jsonBytes(meta) > 7000) delete meta.pointer;
  let remainingMetaBytes = 7000 - jsonBytes(meta);
  for (const point of typeof data.provenance === 'string' ? data.provenance : '') {
    const pointBytes = jsonBytes(point) - 2; // Exclude JSON's wrapping quotes.
    if (remainingMetaBytes - pointBytes < 0 || meta.provenance.length + point.length > 1000) break;
    remainingMetaBytes -= pointBytes;
    meta.provenance += point;
  }
  const result: Record<string, unknown> = { ...meta, value };
  if (Array.isArray(value)) {
    const page: unknown[] = []; result.value = page; result.offset = offset; result.total = value.length;
    let bytes = Buffer.byteLength(JSON.stringify(result)) + 100;
    for (const item of value.slice(Number(offset), Number(offset) + Number(limit))) {
      const size = Buffer.byteLength(JSON.stringify(item)) + 1;
      if (bytes + size > 8192) break; page.push(item); bytes += size;
    }
    if (Number(offset) + page.length < value.length) result.nextOffset = Number(offset) + page.length;
    if (!page.length && Number(offset) < value.length) { delete result.nextOffset; result.detailQuery = `Extend the selected pointer through array index ${offset} to a smaller field.`; result.tooLarge = true; }
  } else if (typeof value === 'string') {
    let length = Math.min(Number(limit), Math.max(0, value.length - Number(offset)));
    let page = utf16EvidencePage(value, Number(offset), length);
    result.value = page.text; result.offset = page.offset; result.total = value.length; result.units = 'UTF-16 code units';
    while (length > 1 && jsonBytes(result) > 8100) {
      length = Math.max(1, Math.floor(length / 2));
      page = utf16EvidencePage(value, Number(offset), length);
      result.value = page.text; result.offset = page.offset;
    }
    if (page.end < value.length && page.text.length) result.nextOffset = page.end;
    if (!page.text && Number(offset) < value.length) {
      result.tooLarge = true;
      result.detailQuery = 'Use a Unicode code-point boundary and enough UTF-16 units for a whole character.';
    }
  } else if (jsonBytes(result) > 8192) {
    delete result.value; result.tooLarge = true;
    result.detailQuery = 'Choose a narrower pointer; full source data is retained.';
    if (value && typeof value === 'object') {
      const keys: string[] = []; result.keys = keys;
      for (const key of Object.keys(value).slice(0, 30)) {
        keys.push(clipUtf16Evidence(key, 120));
        if (jsonBytes(result) > 8192) { keys.pop(); break; }
      }
    }
  }
  if (jsonBytes(result) > 8192) throw new HarnessError('RESOURCE_LIMIT', 'Retained source metadata exceeds the bounded inspection evidence limit.');
  return result;
}


const inspectionEntitySchemas = {
  artifact: z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(), stateId: z.string(), lifecycle: z.enum(['active', 'archived']), kind: z.enum(['structured', 'widget']) }),
  request: z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), artifactId: z.string().nullable(), revision: z.number().int().positive(), status: z.enum(['pending', 'accepted', 'withdrawn', 'superseded']) }),
  operation: z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive(), kind: z.string().min(1), status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']), approved: z.boolean() }),
  userState: z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().nonnegative(), schemaVersion: z.number().int().nonnegative() }),
};
// Summary projection compatibility is narrower than exact detail reads: legacy
// rows may omit later canonical metadata, but any projected field that is present
// must still have the type the summary interprets.
const inspectionSummarySchemas = {
  artifact: z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), title: z.string().nullish(), revision: z.number().int().positive().nullish(), stateId: z.string().nullish(), lifecycle: z.enum(['active', 'archived']).nullish(), kind: z.enum(['structured', 'widget']).nullish(), pinned: z.boolean().nullish() }),
  request: z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), title: z.string().nullish(), artifactId: z.string().nullish(), revision: z.number().int().positive().nullish(), status: z.enum(['pending', 'accepted', 'withdrawn', 'superseded']).nullish() }),
  operation: z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().positive().nullish(), kind: z.string().nullish(), description: z.string().nullish(), status: z.enum(['prepared', 'running', 'succeeded', 'failed', 'cancelled', 'unknown']).nullish(), approved: z.boolean().nullish() }),
  userState: z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), revision: z.number().int().nonnegative().nullish(), schemaVersion: z.number().int().nonnegative().nullish() }),
};

/** Read one thread's projections directly; never deserialize the global transcript. */
export function inspectTask(store: Store, thread: Thread, plan: unknown, args: Record<string, unknown>) {
  if (args.dataId !== undefined) return sourcePage(store, thread.id, args);
  // Fixed, module-owned field names: SQLite projects metadata without transferring
  // large specs, data tables or executor output into the host's JS heap.
  function metadata<T>(kind: string, fields: string[], schema?: z.ZodType<unknown>, validationFields: string[] = []): T[] {
    const projectedFields = [...new Set([...fields, ...validationFields])];
    if (projectedFields.some(field => !/^[a-zA-Z][a-zA-Z0-9]*$/.test(field))) throw new Error('Invalid inspection projection');
    const booleanFields = ['approved', 'pinned'].filter(field => projectedFields.includes(field));
    const projection = [
      ...projectedFields.flatMap(field => [`'${field}'`, `json_extract(body,'$.${field}')`]),
      ...booleanFields.flatMap(field => [`'__type_${field}'`, `json_type(body,'$.${field}')`]),
    ].join(',');
    const malformed = store.db.prepare("SELECT 1 AS found FROM entities WHERE kind=? AND thread_id=? AND CASE WHEN json_valid(body)<>1 THEN 1 WHEN json_type(body)<>'object' THEN 1 ELSE 0 END = 1 LIMIT 1").get(kind, thread.id);
    if (malformed) invalidWorkspaceState();
    const rows = store.db.prepare(`SELECT id, json_extract(body,'$.id') AS bodyId, json_object(${projection}) AS body FROM entities WHERE kind=? AND thread_id=?`).all(kind, thread.id) as { id: string; bodyId: string | null; body: string }[];
    const outputFields = new Set(fields);
    return rows.filter(row => row.bodyId === row.id).flatMap(row => {
      const value = JSON.parse(row.body) as Record<string, unknown>;
      for (const field of booleanFields) {
        const type = value[`__type_${field}`];
        if (type === 'true') value[field] = true;
        else if (type === 'false') value[field] = false;
        delete value[`__type_${field}`];
      }
      if (schema && (!schema.safeParse(value).success || value.threadId !== thread.id)) return [];
      for (const field of Object.keys(value)) if (!outputFields.has(field)) delete value[field];
      return [value as T];
    });
  }
  function own<T extends { id: string; threadId: string }>(kind: keyof typeof inspectionEntitySchemas, id: unknown): T | undefined {
    if (id === undefined) return undefined;
    if (typeof id !== 'string') throw new HarnessError('INVALID_INPUT', 'Use a valid inspection identifier.');
    const row = storedWorkspaceValue(store, kind, id);
    if (!row) throw new HarnessError('NOT_FOUND', 'This item is not available to this thread.');
    const value = checkedWorkspaceState(inspectionEntitySchemas[kind] as z.ZodType<unknown>, row.value) as unknown as T;
    if (value.id !== id || row.threadId !== value.threadId) invalidWorkspaceState();
    if (value.threadId !== thread.id) throw new HarnessError('NOT_FOUND', 'This item is not available to this thread.');
    return value;
  }
  const artifact = own<ArtifactRecord>('artifact', args.artifactId), request = own<InputRequest>('request', args.requestId), operation = own<Operation>('operation', args.operationId);
  const artifacts = metadata<Pick<ArtifactRecord,'id'|'title'|'revision'|'stateId'|'lifecycle'|'pinned'>>('artifact', ['id', 'title', 'revision', 'stateId', 'lifecycle', 'pinned'], inspectionSummarySchemas.artifact, ['threadId', 'kind']), requests = metadata<Pick<InputRequest,'id'|'title'|'revision'|'status'|'artifactId'>>('request', ['id', 'title', 'revision', 'status', 'artifactId'], inspectionSummarySchemas.request, ['threadId']), operations = metadata<Operation>('operation', ['id', 'revision', 'kind', 'description', 'status', 'approved'], inspectionSummarySchemas.operation, ['threadId']), resources = metadata<Pick<ResourceGrant,'id'|'label'|'kind'|'writable'>>('resource', ['id', 'label', 'kind', 'writable']), states = metadata<Pick<UserStateRecord,'id'|'revision'|'schemaVersion'>>('userState', ['id', 'revision', 'schemaVersion'], inspectionSummarySchemas.userState, ['threadId']), data = metadata<DataRecord>('data', ['id', 'revision', 'provenance']);
  // Explicit detail requests retain exact schemas/evidence needed for a valid revision.
  if (artifact || request || operation) return { thread, artifact, request, operation, userStates: artifact ? [own<UserStateRecord>('userState', artifact.stateId)].filter(Boolean) : [], resources };
  const threadSummary: Record<string, unknown> = { ...thread };
  for (const [key, value] of Object.entries(threadSummary)) {
    if (typeof value !== 'string') continue;
    const maximum = key === 'error' ? 1024 : key === 'title' || key === 'projectName' ? 512 : 0;
    if (maximum) threadSummary[key] = clipUtf8Evidence(value, maximum);
  }
  const summary = { thread: threadSummary, plan, artifacts, requests, resources, data: data.map(({ id, revision, provenance }) => ({ id, revision, provenance: typeof provenance === 'string' ? clipUtf16Evidence(provenance, 200) : undefined })), operations: operations.map(({ id, revision, kind, description, status, approved }) => ({ id, revision, kind, description: typeof description === 'string' ? clipUtf16Evidence(description, 160) : description, status, approved })), userStates: states, memory: taskMemories(store, thread.id).map(({ key, revision }) => ({ key, revision })), counts: { artifacts: artifacts.length, requests: requests.length, operations: operations.length, resources: resources.length, data: data.length, userStates: states.length }, truncated: false, detailQuery: 'Use artifactId for its spec/current state, requestId for the exact question, operationId for the exact receipt; task_memory list reads notes.' };
  // Bound each list before measuring the response. Never repeatedly serialize
  // thousands of rows while removing one at a time on the host event loop.
  const arrays = [summary.artifacts, summary.requests, summary.resources, summary.data, summary.operations, summary.userStates];
  for (const items of arrays) if (items.length > 20) { items.splice(0, items.length - 20); summary.truncated = true; }
  if (jsonBytes(summary) <= 8192) return summary;
  summary.truncated = true; summary.plan = undefined;
  while (jsonBytes(summary) > 8192) {
    const longest = arrays.reduce((best, items) => jsonBytes(items) > jsonBytes(best) ? items : best, arrays[0]);
    if (!longest.length) break;
    longest.splice(0, Math.max(1, Math.ceil(longest.length / 2)));
  }
  const essentialThreadKeys = new Set(['id', 'title', 'projectName', 'createdAt', 'updatedAt', 'status', 'epoch', 'runId', 'modelId']);
  while (jsonBytes(summary) > 8192) {
    let largestKey: string | undefined, largestBytes = 0;
    for (const [key, value] of Object.entries(threadSummary)) {
      if (essentialThreadKeys.has(key) || value === undefined) continue;
      const size = jsonBytes(value) + Buffer.byteLength(key);
      if (size > largestBytes) { largestKey = key; largestBytes = size; }
    }
    if (!largestKey) break;
    delete threadSummary[largestKey];
  }
  if (jsonBytes(summary) > 8192) throw new HarnessError('INVALID_INPUT', 'Thread identity exceeds the bounded inspection evidence limit.');
  return summary;
}
