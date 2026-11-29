// Adapter contracts from the published T03 gateway (PR #1440). Runtime gateway
// integration is a separate prerequisite; this file does not expose a host API.
import { createHash } from 'node:crypto';
import { DATABASE_LIMITS, databaseConnectionV1Schema, type DatabaseCell, type DatabaseColumn, type DatabaseConnectionV1, type DatabaseQueryResultV1, type DatabaseSchemaV1 } from '../contracts/database.ts';
import { HarnessError } from '../contracts/index.ts';
import { createSecretRedactor, type SecretRedactor } from '../core/secret-references.ts';
import { MysqlAdapter, type MysqlPreviewResult, type MysqlTablePreview } from './database-mysql.ts';

export interface AdapterQuery { sql: string; params?: unknown[]; limit: number; timeoutMs: number; signal?: AbortSignal }
export interface RawQueryResult { columns: DatabaseColumn[]; rows: Record<string, unknown>[] | unknown[][]; truncated?: boolean; truncatedReason?: 'limit' | 'bytes' | 'columns' }
export interface DatabaseAdapter {
  test(signal?: AbortSignal): Promise<{ serverVersion?: string }>;
  schema(signal?: AbortSignal): Promise<DatabaseSchemaV1>;
  query(request: AdapterQuery): Promise<RawQueryResult>;
  prepareWrite?(args: unknown): Promise<unknown>;
  executeWrite?(args: unknown): Promise<unknown>;
  close(): Promise<void>;
}

// This dependent stage integrates only the reviewed MySQL adapter. Other engine
// integrations and the authenticated route/attachment boundary remain separate.
interface ErrorScope { redactor: SecretRedactor; withhold: boolean }
interface Entry { key: string; adapter: MysqlAdapter; errors: ErrorScope }
interface Job { permits: 1 | 2; run(): Promise<void> }
interface Lane { active: number; queue: Job[]; acquisition: Promise<void>; entry?: Entry }
interface Budget { signal: AbortSignal; started: number; executedAt: string; remaining(): number; check(): void }
type ReadRequest = Omit<AdapterQuery, 'limit' | 'timeoutMs'> & { limit?: number; timeoutMs?: number };
export type DatabaseTablePreview = Omit<MysqlTablePreview, 'limit' | 'timeoutMs'> & { limit?: number; timeoutMs?: number };
const errorMessages: Record<string, string> = {
  CANCELLED: 'The database request was cancelled.', DATABASE_TIMEOUT: 'The database request timed out.',
  DATABASE_AUTH_FAILED: 'Database authentication failed. Check the saved credentials and permissions.',
  DATABASE_CONNECT_FAILED: 'The database connection failed. Check its address and availability.',
  DATABASE_TLS_FAILED: 'Database TLS negotiation failed. Check the connection TLS settings.',
  READ_ONLY_VIOLATION: 'This query tries to change data. Queries here are read-only; prepare a change for approval.',
  DATABASE_PREVIEW_UNSUPPORTED: 'This table cannot provide a verified preview. Run an explicit read-only query instead.',
  PRECONDITION_FAILED: 'The saved database connection changed. Retry after its previous adapter is retired.',
  INVALID_INPUT: 'The database request is invalid.', DATABASE_ERROR: 'The database request failed. Check the query and connection settings.',
};
const invalid = () => new HarnessError('INVALID_INPUT', errorMessages.INVALID_INPUT);
const malformed = () => new HarnessError('DATABASE_ERROR', 'The database returned an invalid result.');
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const fingerprint = (profile: DatabaseConnectionV1) => JSON.stringify(profile);
function bounded(value: number | undefined, fallback: number, maximum: number): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1 || result > maximum) throw invalid();
  return result;
}
function errorScope(values: readonly string[]): ErrorScope {
  return { redactor: createSecretRedactor(values), withhold: values.some(value => value.length > 0 && value.length < 8) };
}
function safeError(scope: ErrorScope, cause: unknown): HarnessError {
  const code = cause instanceof HarnessError && Object.hasOwn(errorMessages, cause.code) ? cause.code : 'DATABASE_ERROR';
  const message = cause instanceof Error && cause.message.length <= 4096 && !scope.withhold ? scope.redactor.redact(cause.message).text : errorMessages[code];
  return new HarnessError(code, message || errorMessages[code]);
}
function clipped(value: string): string {
  if (Buffer.byteLength(value) <= DATABASE_LIMITS.maxCellDisplayBytes) return value;
  let result = '', size = 0;
  for (const character of value) { const next = Buffer.byteLength(character); if (size + next > DATABASE_LIMITS.maxCellDisplayBytes) break; result += character; size += next; }
  return result;
}
export function normalizeCell(value: unknown): DatabaseCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw malformed(); return value; }
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) { if (!Number.isFinite(value.getTime())) throw malformed(); return value.toISOString(); }
  if (value instanceof Uint8Array) return { kind: 'bytes', length: value.byteLength, sha256: createHash('sha256').update(value).digest('hex'), previewHex: Buffer.from(value.subarray(0, 64)).toString('hex') };
  let text: string;
  if (typeof value === 'string') text = value;
  else { try { text = JSON.stringify(value); } catch { throw malformed(); } if (typeof text !== 'string') throw malformed(); }
  const preview = clipped(text);
  return preview === text ? text : { kind: 'truncated', preview, length: text.length };
}
function rowValues(row: Record<string, unknown> | unknown[], columns?: readonly DatabaseColumn[]): unknown[] {
  if (Array.isArray(row)) { if (columns && (row.length < columns.length || columns.some((_column, i) => !Object.hasOwn(row, i) || row[i] === undefined))) throw malformed(); return columns ? row.slice(0, columns.length) : row; }
  if (!row || typeof row !== 'object') throw malformed();
  if (!columns) return Object.values(row);
  if (new Set(columns.map(column => column.name)).size !== columns.length || columns.some(column => !Object.hasOwn(row, column.name))) throw malformed();
  return columns.map(column => row[column.name]);
}
export function normalizeRows(rows: Record<string, unknown>[] | unknown[][], columns?: readonly DatabaseColumn[]): DatabaseCell[][] {
  return rows.map(row => rowValues(row, columns).map(normalizeCell));
}
function mysqlSource(profile: DatabaseConnectionV1, request: MysqlTablePreview, raw: MysqlPreviewResult, columns: DatabaseColumn[], rows: DatabaseCell[][]): NonNullable<DatabaseQueryResultV1['source']> | undefined {
  const source = raw.sourceTable, schema = request.table.schema ?? profile.network!.database;
  if (!source || source.engine !== 'mysql' || profile.engine !== 'mysql' || schema !== profile.network!.database || source.schema !== schema || source.name !== request.table.name || !Array.isArray(source.primaryKey) || !source.primaryKey.length || source.primaryKey.length > columns.length || columns.length !== raw.columns.length) return;
  const names = new Set(columns.map(column => column.name)), keys = new Set(source.primaryKey);
  if (names.size !== columns.length || keys.size !== source.primaryKey.length || source.primaryKey.some(key => typeof key !== 'string' || !names.has(key)) || columns.some(column => column.primaryKey !== keys.has(column.name) || typeof column.nullable !== 'boolean' || keys.has(column.name) && column.nullable !== false || !/^(tinyint|smallint|mediumint|int|bigint|char|varchar)$/.test(column.type))) return;
  const positions = source.primaryKey.map(key => columns.findIndex(column => column.name === key)), seen = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    if (!Array.isArray(raw.rows[i]) || raw.rows[i].length !== raw.columns.length) return;
    let values: unknown[]; try { values = rowValues(raw.rows[i], raw.columns); } catch { return; }
    if (values.length !== columns.length) return;
    const key: (string | number)[] = [];
    for (let n = 0; n < columns.length; n++) {
      const value = rows[i][n], original = values[n], integer = /^(tinyint|smallint|mediumint|int|bigint)$/.test(columns[n].type);
      if (value === null) { if (columns[n].nullable !== true || keys.has(columns[n].name)) return; continue; }
      if (integer) {
        if (!(typeof value === 'number' && Number.isSafeInteger(value)) && !(typeof value === 'string' && /^-?(?:0|[1-9]\d*)$/.test(value) && value.length <= 21)) return;
        if (typeof original !== 'bigint' && original !== value || typeof original === 'bigint' && original.toString() !== value) return;
      } else if (typeof value !== 'string' || original !== value || Buffer.byteLength(value) > DATABASE_LIMITS.maxCellDisplayBytes) return;
    }
    for (const n of positions) { const value = rows[i][n] as string | number; key.push(/^(char|varchar)$/.test(columns[n].type) ? value : BigInt(value).toString()); }
    const encoded = JSON.stringify(key); if (seen.has(encoded)) return; seen.add(encoded);
  }
  return { table: { schema, name: request.table.name, primaryKey: [...source.primaryKey] } };
}
function normalizeResult(profile: DatabaseConnectionV1, raw: RawQueryResult, limit: number, sqlSha256: string, budget: Budget, preview?: MysqlTablePreview): DatabaseQueryResultV1 {
  if (!raw || !Array.isArray(raw.columns) || !Array.isArray(raw.rows)) throw malformed();
  if (raw.truncatedReason !== undefined && !['limit', 'bytes', 'columns'].includes(raw.truncatedReason)) throw malformed();
  let truncated = Boolean(raw.truncated), reason = truncated ? raw.truncatedReason : undefined;
  const truncate = (why: RawQueryResult['truncatedReason']) => { truncated = true; reason = why; };
  const columns: DatabaseColumn[] = [];
  for (const column of raw.columns.slice(0, DATABASE_LIMITS.maxColumns)) {
    if (!column || typeof column.name !== 'string' || typeof column.type !== 'string' || column.nullable !== undefined && typeof column.nullable !== 'boolean' || column.primaryKey !== undefined && typeof column.primaryKey !== 'boolean') throw malformed();
    columns.push({ name: column.name, type: column.type, ...(column.nullable === undefined ? {} : { nullable: column.nullable }), ...(column.primaryKey === undefined ? {} : { primaryKey: column.primaryKey }) });
  }
  if (columns.length < raw.columns.length) truncate('columns');
  const base = { version: 1 as const, engine: profile.engine, connectionLabel: profile.label, sqlSha256, elapsedMs: Math.max(0, Math.round(performance.now() - budget.started)), executedAt: budget.executedAt };
  const rows: DatabaseCell[][] = [], rowSizes: number[] = []; let total = 0, source: DatabaseQueryResultV1['source'];
  const frame = (cut = truncated, why = reason) => bytes({ ...base, columns, rows: [], rowCount: 0, truncated: cut, ...(why ? { truncatedReason: why } : {}), ...(source ? { source } : {}) });
  while (frame() > DATABASE_LIMITS.maxSerializedBytes && columns.length) { columns.pop(); truncate('bytes'); }
  if (frame() > DATABASE_LIMITS.maxSerializedBytes) throw malformed();
  let framing = frame();
  const size = (count: number, rowBytes: number, envelope = framing) => envelope + rowBytes + Math.max(0, count - 1) + String(count).length - 1;
  for (let i = 0; i < Math.min(limit, raw.rows.length); i++) {
    budget.check();
    const row = rowValues(raw.rows[i], columns).map(normalizeCell), rowSize = bytes(row);
    if (size(rows.length + 1, total + rowSize) > DATABASE_LIMITS.maxSerializedBytes) { truncate('bytes'); break; }
    rows.push(row); rowSizes.push(rowSize); total += rowSize;
  }
  if (rows.length === limit && raw.rows.length > limit) truncate('limit');
  // The exact status/count framing can grow when a limit is detected. Recheck
  // it without normalizing or retaining another row.
  framing = frame();
  while (size(rows.length, total) > DATABASE_LIMITS.maxSerializedBytes && rows.length) { total -= rowSizes.pop()!; rows.pop(); truncate('bytes'); framing = frame(); }
  if (preview) source = mysqlSource(profile, preview, raw as MysqlPreviewResult, columns, rows);
  if (source) {
    let count = rows.length, retained = total; framing = frame();
    while (size(count, retained, frame(count < rows.length || truncated, count < rows.length ? 'bytes' : reason)) > DATABASE_LIMITS.maxSerializedBytes && count > 0) { retained -= rowSizes[count - 1]; count--; }
    // A valid empty table can be attested. A single large retained row must not
    // disappear merely to attach provenance; omit the proof in that case.
    if (!count && rows.length) { source = undefined; framing = frame(); }
    else if (count < rows.length) { rows.length = count; total = retained; rowSizes.length = count; truncate('bytes'); framing = frame(); }
  }
  const result: DatabaseQueryResultV1 = { ...base, columns, rows, rowCount: rows.length, truncated, ...(reason ? { truncatedReason: reason } : {}), ...(source ? { source } : {}) };
  if (bytes(result) > DATABASE_LIMITS.maxSerializedBytes) throw malformed();
  return result;
}

export class DatabaseGateway {
  private readonly lanes = new Map<string, Lane>();
  private readonly secrets: readonly string[];
  private readonly baseErrors: ErrorScope;
  constructor(private readonly resolvePassword: (secretRefId: string) => Promise<string>, extraSecrets: Iterable<string> = []) {
    this.secrets = Object.freeze([...extraSecrets]); this.baseErrors = errorScope(this.secrets);
  }
  private profile(connection: DatabaseConnectionV1): DatabaseConnectionV1 {
    const parsed = databaseConnectionV1Schema.safeParse(connection); if (!parsed.success) throw invalid();
    if (parsed.data.engine !== 'mysql' || !parsed.data.network) throw new HarnessError('DATABASE_ERROR', 'This gateway stage supports only MySQL connections.');
    Object.freeze(parsed.data.network); return Object.freeze(parsed.data);
  }
  private lane(id: string): Lane {
    let lane = this.lanes.get(id); if (!lane) { lane = { active: 0, queue: [], acquisition: Promise.resolve() }; this.lanes.set(id, lane); } return lane;
  }
  private pump(id: string, lane: Lane): void {
    while (lane.queue.length && lane.active + lane.queue[0].permits <= DATABASE_LIMITS.maxConcurrentPerConnection) {
      const job = lane.queue.shift()!; lane.active += job.permits;
      void job.run().finally(() => { lane.active -= job.permits; this.pump(id, lane); });
    }
    if (!lane.active && !lane.queue.length && !lane.entry && this.lanes.get(id) === lane) this.lanes.delete(id);
  }
  private async adapterFor(lane: Lane, profile: DatabaseConnectionV1, budget: Budget): Promise<Entry> {
    const key = fingerprint(profile);
    const existing = () => { if (lane.entry && lane.entry.key !== key) throw new HarnessError('PRECONDITION_FAILED', errorMessages.PRECONDITION_FAILED); return lane.entry; };
    budget.check(); const ready = existing(); if (ready) return ready;
    const acquisition = lane.acquisition.then(async () => {
      budget.check(); const cached = existing(); if (cached) return cached;
      let password: string;
      try { password = await this.resolvePassword(profile.network!.secretRefId); } catch { throw new HarnessError('DATABASE_AUTH_FAILED', errorMessages.DATABASE_AUTH_FAILED); }
      budget.check();
      if (typeof password !== 'string' || Buffer.byteLength(password) > 8192) throw new HarnessError('DATABASE_AUTH_FAILED', errorMessages.DATABASE_AUTH_FAILED);
      const errors = errorScope([...this.secrets, password, `mysql://${profile.network!.user}:${password}@${profile.network!.host}`]);
      let adapter: MysqlAdapter; try { adapter = new MysqlAdapter({ ...profile.network! }, password); } catch (cause) { throw safeError(errors, cause); }
      const entry = { key, adapter, errors }; lane.entry = entry; return entry;
    });
    // A cancelled cold owner never installs late credentials. A healthy follower
    // retries its own acquisition after that owner's promise settles.
    lane.acquisition = acquisition.then(() => undefined, () => undefined);
    return acquisition;
  }
  private run<T>(profile: DatabaseConnectionV1, timeoutMs: number, signal: AbortSignal | undefined, work: (entry: Entry, budget: Budget) => Promise<T>): Promise<T> {
    if (signal?.aborted) return Promise.reject(new HarnessError('CANCELLED', errorMessages.CANCELLED));
    const lane = this.lane(profile.id), started = performance.now(), controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
      let terminal: HarnessError | undefined, running = false, entry: Entry | undefined;
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
      const stop = (reason: HarnessError) => {
        if (terminal) return; terminal = reason; controller.abort(); reject(reason);
        if (!running) { const index = lane.queue.indexOf(job); if (index >= 0) lane.queue.splice(index, 1); cleanup(); this.pump(profile.id, lane); }
      };
      const abort = () => stop(new HarnessError('CANCELLED', errorMessages.CANCELLED));
      const timer = setTimeout(() => stop(new HarnessError('DATABASE_TIMEOUT', errorMessages.DATABASE_TIMEOUT)), timeoutMs);
      const budget: Budget = { signal: controller.signal, started, executedAt: new Date().toISOString(), remaining: () => Math.max(1, Math.ceil(timeoutMs - (performance.now() - started))), check: () => { if (!terminal && performance.now() - started >= timeoutMs) stop(new HarnessError('DATABASE_TIMEOUT', errorMessages.DATABASE_TIMEOUT)); if (terminal) throw terminal; } };
      const job: Job = { permits: 1, run: async () => {
        running = true;
        try { budget.check(); entry = await this.adapterFor(lane, profile, budget); budget.check(); const value = await work(entry, budget); budget.check(); resolve(value); }
        catch (cause) { reject(terminal ?? safeError(entry?.errors ?? this.baseErrors, cause)); }
        finally { cleanup(); }
      } };
      lane.queue.push(job); signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort(); else this.pump(profile.id, lane);
    });
  }
  async test(connection: DatabaseConnectionV1, signal?: AbortSignal): Promise<{ serverVersion?: string }> {
    const profile = this.profile(connection); return this.run(profile, DATABASE_LIMITS.connectTimeoutMs, signal, (entry, budget) => entry.adapter.test(budget.signal));
  }
  async schema(connection: DatabaseConnectionV1, signal?: AbortSignal): Promise<DatabaseSchemaV1> {
    const profile = this.profile(connection); return this.run(profile, DATABASE_LIMITS.defaultTimeoutMs, signal, (entry, budget) => entry.adapter.schema(budget.signal));
  }
  async query(connection: DatabaseConnectionV1, request: ReadRequest): Promise<DatabaseQueryResultV1> {
    const profile = this.profile(connection), limit = bounded(request.limit, DATABASE_LIMITS.defaultRows, DATABASE_LIMITS.maxRows), timeoutMs = bounded(request.timeoutMs, DATABASE_LIMITS.defaultTimeoutMs, DATABASE_LIMITS.maxTimeoutMs);
    if (typeof request.sql !== 'string' || !request.sql.trim() || request.sql.length > DATABASE_LIMITS.maxSqlChars || request.params !== undefined && !Array.isArray(request.params)) throw invalid();
    let parameterBytes = 2;
    if (request.params && (request.params.length > 200 || request.params.some(value => {
      if (value !== null && typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))) return true;
      if (typeof value === 'string' && Buffer.byteLength(value) > DATABASE_LIMITS.maxCellFullBytes) return true;
      parameterBytes += bytes(value) + 1; return parameterBytes > DATABASE_LIMITS.maxSerializedBytes;
    }))) throw invalid();
    const sql = request.sql, params = request.params ? [...request.params] : undefined;
    return this.run(profile, timeoutMs, request.signal, async (entry, budget) => normalizeResult(profile, await entry.adapter.query({ sql, params, limit, timeoutMs: budget.remaining(), signal: budget.signal }), limit, createHash('sha256').update(sql).digest('hex'), budget));
  }
  async preview(connection: DatabaseConnectionV1, request: DatabaseTablePreview): Promise<DatabaseQueryResultV1> {
    const profile = this.profile(connection), limit = bounded(request.limit, DATABASE_LIMITS.defaultRows, DATABASE_LIMITS.maxRows), timeoutMs = bounded(request.timeoutMs, DATABASE_LIMITS.defaultTimeoutMs, DATABASE_LIMITS.maxTimeoutMs);
    if (!request.table || typeof request.table.name !== 'string' || !request.table.name.length || request.table.name.length > 64 || request.table.name.includes('\0') || request.table.schema !== undefined && request.table.schema !== profile.network!.database) throw invalid();
    const table = { schema: request.table.schema ?? profile.network!.database, name: request.table.name };
    return this.run(profile, timeoutMs, request.signal, async (entry, budget) => {
      const preview = { table, limit, timeoutMs: budget.remaining(), signal: budget.signal }, raw = await entry.adapter.preview(preview);
      if (!/^[a-f0-9]{64}$/.test(raw.sqlSha256)) throw malformed();
      return normalizeResult(profile, raw, limit, raw.sqlSha256, budget, preview);
    });
  }
  async close(connectionId?: string): Promise<void> {
    const ids = connectionId === undefined ? [...this.lanes.keys()] : [connectionId];
    await Promise.all(ids.map(id => {
      const lane = this.lanes.get(id); if (!lane) return undefined;
      return new Promise<void>((resolve, reject) => {
        lane.queue.push({ permits: 2, run: async () => {
          const entry = lane.entry; lane.entry = undefined;
          try { await entry?.adapter.close(); resolve(); }
          catch (cause) { reject(safeError(entry?.errors ?? this.baseErrors, cause)); }
        } });
        this.pump(id, lane);
      });
    }));
  }
}
