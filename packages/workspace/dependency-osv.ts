import {HarnessError} from '../contracts/index.ts';
import type {DependencyOccurrence} from '../contracts/dependency-check.ts';

/**
 * Bounded OSV adapter (plan r1 §OSV): fixed-host HTTPS only, no redirects, no
 * credentials, no project data beyond {ecosystem, name, version} tuples.
 * Transport is injected so tests never touch the network.
 */

export const OSV_LIMITS = {
  queriesPerBatch: 100,
  maxConcurrent: 4,
  maxTotalBytes: 16 * 1024 * 1024,
  scanDeadlineMs: 30_000,
  /** Additional page/detail requests allowed after the initial query batches. */
  maxFollowups: 100,
  maxRetryAfterMs: 5_000,
  maxVulnIdLength: 128,
} as const;

const OSV_ORIGIN = 'https://api.osv.dev';
const QUERY_BATCH = OSV_ORIGIN + '/v1/querybatch';
const VULN_DETAIL = OSV_ORIGIN + '/v1/vulns/';
const ECOSYSTEM_MAP: Record<string, string> = {npm: 'npm', pypi: 'PyPI', 'crates.io': 'crates.io', go: 'Go'};

interface OsvTransportResponse {status: number; headers: {get(name: string): string | null}; body: ReadableStream<Uint8Array> | null}
export type OsvTransport = (url: string, init: {method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; signal: AbortSignal}) => Promise<OsvTransportResponse>;

/** Production transport: global fetch with redirects refused and no credentials. */
export const osvTransport: OsvTransport = async (url, init) => {
  const response = await fetch(url, {method: init.method, headers: init.headers, body: init.body, signal: init.signal, redirect: 'error', credentials: 'omit'});
  return {status: response.status, headers: response.headers, body: response.body};
};

interface OsvVulnRef {id: string; modified: string}
interface OsvQueryOutcome {index: number; vulns: OsvVulnRef[]; indeterminate: boolean}
export interface OsvScanResult {
  status: 'complete' | 'partial' | 'unavailable';
  /** Per input query index, in input order. */
  outcomes: OsvQueryOutcome[];
  /** Distinct advisory detail records by id (provider JSON schema-checked before storage). */
  details: Record<string, unknown>;
  coverage: string[];
}

interface OsvQuery {package: {ecosystem: string; name: string}; version: string; page_token?: string}

const transient = (error: unknown) => !(error instanceof HarnessError);
const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => {clearTimeout(timer); reject(signal.reason);}, {once: true});
});

type OsvByteBudget = {bytes: number; exhausted: boolean; listeners: Set<() => void>};

const responseLimitError = () => new HarnessError('OSV_RESPONSE_LIMIT', 'OSV response exceeded the scan budget.');
const cancelledError = () => new HarnessError('OSV_CANCELLED', 'Dependency check was cancelled.');

function exceedByteBudget(budget: OsvByteBudget): void {
  if (budget.exhausted) return;
  budget.exhausted = true;
  for (const listener of [...budget.listeners]) listener();
}

async function cancelBody(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {await reader.cancel();} catch { /* Cancellation is best-effort cleanup. */ }
}

/** Consume a response as received bytes, not UTF-16 code units. The byte budget
 * is shared across concurrent replies; exhausting it wakes and cancels every
 * active body rather than letting an already-started download become clean. */
async function responseText(response: OsvTransportResponse, signal: AbortSignal, budget: OsvByteBudget): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let rejectBudget!: (error: HarnessError) => void;
  let rejectAbort!: (error: HarnessError) => void;
  const budgetWatch = new Promise<never>((_resolve, reject) => {rejectBudget = reject;});
  const abortWatch = new Promise<never>((_resolve, reject) => {rejectAbort = reject;});
  const onBudget = () => {void cancelBody(reader); rejectBudget(responseLimitError());};
  const onAbort = () => {void cancelBody(reader); rejectAbort(cancelledError());};
  budget.listeners.add(onBudget);
  signal.addEventListener('abort', onAbort, {once: true});
  try {
    for (;;) {
      if (signal.aborted) throw cancelledError();
      if (budget.exhausted) throw responseLimitError();
      const next = await Promise.race([reader.read(), budgetWatch, abortWatch]);
      if (next.done) break;
      if (!next.value) continue;
      bytes += next.value.byteLength;
      budget.bytes += next.value.byteLength;
      if (budget.bytes > OSV_LIMITS.maxTotalBytes) {
        exceedByteBudget(budget);
        throw responseLimitError();
      }
      chunks.push(next.value);
    }
  } catch (error) {
    if (error instanceof HarnessError && (error.code === 'OSV_RESPONSE_LIMIT' || error.code === 'OSV_CANCELLED')) await cancelBody(reader);
    throw error;
  } finally {
    budget.listeners.delete(onBudget);
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
  const out = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {out.set(chunk, offset); offset += chunk.byteLength;}
  try {return new TextDecoder('utf-8', {fatal: true}).decode(out);}
  catch {throw new HarnessError('OSV_RESPONSE_INVALID', 'OSV returned invalid UTF-8.');}
}

async function closeUnreadBody(response: OsvTransportResponse): Promise<void> {
  if (!response.body) return;
  try {await response.body.cancel();} catch { /* Best-effort transport cleanup. */ }
}

async function call(transport: OsvTransport, url: string, init: {method: 'GET' | 'POST'; body?: string}, signal: AbortSignal, budget: OsvByteBudget): Promise<Record<string, unknown>> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (signal.aborted) throw new HarnessError('OSV_CANCELLED', 'Dependency check was cancelled.');
      const response = await Promise.race([
        transport(url, {method: init.method, headers: {Accept: 'application/json', 'Content-Type': 'application/json'}, body: init.body, signal}),
        new Promise<never>((_res, rej) => signal.addEventListener('abort', () => rej(new HarnessError('OSV_CANCELLED', 'Dependency check was cancelled.')), {once: true})),
      ]);
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number(response.headers.get('retry-after'));
        await closeUnreadBody(response);
        if (attempt === 0 && Number.isFinite(retryAfter) && retryAfter * 1000 <= OSV_LIMITS.maxRetryAfterMs) {
          await sleep(retryAfter * 1000, signal);
          continue;
        }
        if (attempt === 0) {lastError = new HarnessError('OSV_UNAVAILABLE', `OSV returned ${response.status}.`); continue;}
        throw new HarnessError('OSV_UNAVAILABLE', `OSV returned ${response.status}.`);
      }
      if (!response.status || response.status < 200 || response.status >= 300) {
        await closeUnreadBody(response);
        throw new HarnessError('OSV_UNAVAILABLE', `OSV returned ${response.status}.`);
      }
      const text = await responseText(response, signal, budget);
      try {return JSON.parse(text) as Record<string, unknown>;} catch {throw new HarnessError('OSV_RESPONSE_INVALID', 'OSV returned unreadable JSON.');}
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof HarnessError && error.code !== 'OSV_UNAVAILABLE') throw error;
      lastError = error;
      if (attempt === 0 && transient(error)) {await sleep(250, signal).catch(() => {throw signal.reason ?? error;}); continue;}
      throw error;
    }
  }
  throw lastError;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const optionalString = (value: unknown) => value === undefined || typeof value === 'string';
const optionalStringArray = (value: unknown) => value === undefined || (Array.isArray(value) && value.every(item => typeof item === 'string'));

/** Validate the provider detail fields this normalizer consumes. Unknown OSV
 * fields are allowed, but identity and nested range containers must be shaped
 * exactly enough that malformed advisory JSON cannot masquerade as clean. */
export function validOsvDetail(raw: unknown, expectedId: string): boolean {
  if (!isRecord(raw) || raw.id !== expectedId || typeof raw.modified !== 'string') return false;
  if (!optionalStringArray(raw.aliases) || !optionalString(raw.withdrawn)) return false;
  if (raw.database_specific !== undefined) {
    if (!isRecord(raw.database_specific) || !optionalString(raw.database_specific.severity)) return false;
  }
  if (raw.severity !== undefined) {
    if (!Array.isArray(raw.severity)) return false;
    for (const entry of raw.severity) if (!isRecord(entry) || !optionalString(entry.type) || !optionalString(entry.score)) return false;
  }
  if (raw.affected !== undefined) {
    if (!Array.isArray(raw.affected)) return false;
    for (const entry of raw.affected) {
      if (!isRecord(entry)) return false;
      if (entry.package !== undefined) {
        if (!isRecord(entry.package) || !optionalString(entry.package.ecosystem) || !optionalString(entry.package.name)) return false;
      }
      if (!optionalStringArray(entry.versions)) return false;
      if (entry.ranges !== undefined) {
        if (!Array.isArray(entry.ranges)) return false;
        for (const range of entry.ranges) {
          if (!isRecord(range) || !optionalString(range.type)) return false;
          if (range.events !== undefined) {
            if (!Array.isArray(range.events)) return false;
            for (const event of range.events) {
              if (!isRecord(event) || !optionalString(event.introduced) || !optionalString(event.fixed) || !optionalString(event.last_affected) || !optionalString(event.limit)) return false;
            }
          }
        }
      }
    }
  }
  return true;
}

function parseVulnRefs(raw: unknown): {vulns: OsvVulnRef[]; nextPageToken?: string} | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const entry = raw as Record<string, unknown>;
  const vulns: OsvVulnRef[] = [];
  if (entry.vulns !== undefined) {
    if (!Array.isArray(entry.vulns)) return null;
    for (const item of entry.vulns) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
      const {id, modified} = item as Record<string, unknown>;
      if (typeof id !== 'string' || id.length === 0 || id.length > OSV_LIMITS.maxVulnIdLength || typeof modified !== 'string') return null;
      vulns.push({id, modified});
    }
  }
  const token = entry.next_page_token;
  if (token !== undefined && typeof token !== 'string') return null;
  return {vulns, nextPageToken: token || undefined};
}

/** Bound concurrency fan-out over async jobs. */
async function pooled<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results = new Array<T>(jobs.length);
  let next = 0;
  await Promise.all(Array.from({length: Math.min(limit, jobs.length)}, async () => {
    while (next < jobs.length) {
      const index = next++;
      results[index] = await jobs[index]();
    }
  }));
  return results;
}

/**
 * Query OSV for eligible distinct tuples, then fetch each distinct advisory detail once.
 * Never interprets a malformed or omitted reply slot as empty; partial coverage is
 * reported through `status` and `coverage` notes.
 */
export async function queryOsv(
  occurrences: readonly DependencyOccurrence[],
  options: {signal?: AbortSignal; deadlineMs?: number; transport?: OsvTransport} = {},
): Promise<OsvScanResult> {
  const transport = options.transport ?? osvTransport;
  const signal = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(options.deadlineMs ?? OSV_LIMITS.scanDeadlineMs)]);
  const coverage: string[] = [];
  const budget: OsvByteBudget = {bytes: 0, exhausted: false, listeners: new Set()};
  const indeterminateQueries = new Set<number>();
  let followups = OSV_LIMITS.maxFollowups;

  // Distinct public tuples, first-occurrence index preserved.
  const queries: {tuple: OsvQuery; indexes: number[]}[] = [];
  const seen = new Map<string, number>();
  for (const [index, occ] of occurrences.entries()) {
    const ecosystem = ECOSYSTEM_MAP[occ.ecosystem];
    if (!ecosystem) continue;
    const key = `${occ.ecosystem}\0${occ.name}\0${occ.installedVersion}`;
    const existing = seen.get(key);
    if (existing !== undefined) queries[existing].indexes.push(index);
    else {
      seen.set(key, queries.length);
      queries.push({tuple: {package: {ecosystem, name: occ.name}, version: occ.installedVersion}, indexes: [index]});
    }
  }
  if (!queries.length) return {status: 'complete', outcomes: [], details: {}, coverage};

  // Initial batches preserve query order; each slot must answer or be indeterminate.
  const slotResults = new Map<number, OsvVulnRef[]>();
  const addRefs = (queryIndex: number, refs: readonly OsvVulnRef[]) => {
    const existing = slotResults.get(queryIndex) ?? [];
    slotResults.set(queryIndex, existing);
    const seen = new Set(existing.map(ref => ref.id));
    for (const ref of refs) if (!seen.has(ref.id)) {seen.add(ref.id); existing.push(ref);}
  };
  const pages: {queryIndex: number; token: string}[] = [];
  const batches = Math.ceil(queries.length / OSV_LIMITS.queriesPerBatch);
  for (let batch = 0; batch < batches; batch++) {
    const slice = queries.slice(batch * OSV_LIMITS.queriesPerBatch, (batch + 1) * OSV_LIMITS.queriesPerBatch);
    try {
      const body = JSON.stringify({queries: slice.map(q => q.tuple)});
      const reply = await call(transport, QUERY_BATCH, {method: 'POST', body}, signal, budget);
      const results = reply.results;
      if (!Array.isArray(results) || results.length !== slice.length) {
        for (let i = 0; i < slice.length; i++) {slotResults.set(batch * OSV_LIMITS.queriesPerBatch + i, []); indeterminateQueries.add(batch * OSV_LIMITS.queriesPerBatch + i);}
        coverage.push(`osv-batch-${batch}: cardinality-mismatch`);
        continue;
      }
      for (const [i, raw] of results.entries()) {
        const parsed = parseVulnRefs(raw);
        if (!parsed) {
          slotResults.set(batch * OSV_LIMITS.queriesPerBatch + i, []);
          indeterminateQueries.add(batch * OSV_LIMITS.queriesPerBatch + i);
          coverage.push(`osv-query-${batch * OSV_LIMITS.queriesPerBatch + i}: malformed-slot`);
          continue;
        }
        addRefs(batch * OSV_LIMITS.queriesPerBatch + i, parsed.vulns);
        if (parsed.nextPageToken) pages.push({queryIndex: batch * OSV_LIMITS.queriesPerBatch + i, token: parsed.nextPageToken});
      }
    } catch (error) {
      if (signal.aborted) throw new HarnessError('OSV_CANCELLED', 'Dependency check was cancelled.');
      for (let i = 0; i < slice.length; i++) {slotResults.set(batch * OSV_LIMITS.queriesPerBatch + i, []); indeterminateQueries.add(batch * OSV_LIMITS.queriesPerBatch + i);}
      coverage.push(`osv-batch-${batch}: ${error instanceof HarnessError ? error.code : 'request-failed'}`);
    }
  }

  // Finish per-query pagination before enumerating details: later-page refs
  // otherwise enter outcomes without any detail job. Page and detail requests
  // share the same bounded follow-up budget.
  const details: Record<string, unknown> = {};
  let truncated = false;
  const takeFollowup = () => {
    if (followups <= 0) return false;
    followups--;
    return true;
  };
  const pageJobs: (() => Promise<void>)[] = [];
  for (const page of pages) {
    pageJobs.push(async () => {
      let token: string | undefined = page.token;
      while (token) {
        if (!takeFollowup()) {truncated = true; indeterminateQueries.add(page.queryIndex); coverage.push(`osv-query-${page.queryIndex}: page-cap`); return;}
        const body = JSON.stringify({queries: [{...queries[page.queryIndex].tuple, page_token: token}]});
        try {
          const reply = await call(transport, QUERY_BATCH, {method: 'POST', body}, signal, budget);
          const results = Array.isArray(reply.results) ? reply.results : [];
          const parsed = results.length === 1 ? parseVulnRefs(results[0]) : null;
          if (!parsed) {indeterminateQueries.add(page.queryIndex); coverage.push(`osv-query-${page.queryIndex}: malformed-page`); return;}
          addRefs(page.queryIndex, parsed.vulns);
          token = parsed.nextPageToken;
        } catch (error) {
          if (signal.aborted) return;
          indeterminateQueries.add(page.queryIndex);
          coverage.push(`osv-query-${page.queryIndex}: page-${error instanceof HarnessError ? error.code : 'failed'}`);
          return;
        }
      }
    });
  }
  try {
    await pooled(pageJobs, OSV_LIMITS.maxConcurrent);
  } catch (error) {
    if (signal.aborted) throw new HarnessError('OSV_CANCELLED', 'Dependency check was cancelled.');
    throw error;
  }
  if (signal.aborted) throw new HarnessError('OSV_CANCELLED', 'Dependency check was cancelled.');

  const detailIds = new Set<string>();
  for (const refs of slotResults.values()) for (const ref of refs) detailIds.add(ref.id);
  const detailJobs: (() => Promise<void>)[] = [];
  for (const id of detailIds) {
    detailJobs.push(async () => {
      if (!takeFollowup()) {truncated = true; coverage.push(`osv-detail-${id}: detail-cap`); return;}
      try {
        const doc = await call(transport, VULN_DETAIL + encodeURIComponent(id), {method: 'GET'}, signal, budget);
        if (!validOsvDetail(doc, id)) throw new HarnessError('OSV_RESPONSE_INVALID', 'OSV advisory detail did not match the requested advisory schema.');
        details[id] = doc;
      } catch (error) {
        if (!signal.aborted) coverage.push(`osv-detail-${id}: ${error instanceof HarnessError ? error.code : 'failed'}`);
      }
    });
  }
  try {
    await pooled(detailJobs, OSV_LIMITS.maxConcurrent);
  } catch (error) {
    if (signal.aborted) throw new HarnessError('OSV_CANCELLED', 'Dependency check was cancelled.');
    throw error;
  }
  if (signal.aborted) throw new HarnessError('OSV_CANCELLED', 'Dependency check was cancelled.');

  // Re-emit per input occurrence index, in input order.
  const outcomes: OsvQueryOutcome[] = queries.flatMap((q, qi) =>
    q.indexes.map(index => ({index, vulns: slotResults.get(qi) ?? [], indeterminate: indeterminateQueries.has(qi)})),
  ).sort((a, b) => a.index - b.index);
  const anyDeterminate = outcomes.some(o => !o.indeterminate);
  const status = truncated || coverage.length ? (anyDeterminate ? 'partial' : 'unavailable') : 'complete';
  return {status, outcomes, details, coverage};
}
